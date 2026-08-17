// RTS skirmish routes. Sidecar = source of truth (DB state, costs, queues).
// Lua = world spawner / commander (creature + gobject mgmt, FSM ticks).
//
// Match flow:
//   POST /rts/match/challenge       -> creates pending match
//   POST /rts/match/accept          -> arena info; Lua tps players + spawns
//   POST /rts/match/seed            -> Lua reports spawned guids
//   POST /rts/cmd                   -> dispatches all in-match commands
//   POST /rts/tick                  -> cron: training queue + build progress + victory
//   GET  /rts/state                 -> full match state for status displays
//   GET  /rts/blueprints            -> read costs/HP for Lua-side previews
//   POST /rts/event                 -> Lua reports spawn/death/damage

import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import { pool } from "../db.ts";
import {
  ARENAS, BUILDINGS, UNITS,
  STARTER_RESOURCES, STARTER_FOOD_CAP, STARTER_WORKERS,
  type BuildingKind, type UnitKind,
} from "../rts/blueprints.ts";

export const rtsRoute = new Hono();

// ---------- helpers ----------

interface MatchRow extends RowDataPacket {
  id: number;
  player_a_guid: number;
  player_b_guid: number;
  arena_id: number;
  status: "pending" | "active" | "done" | "aborted";
  winner_guid: number | null;
}

interface PlayerStateRow extends RowDataPacket {
  match_id: number; player_guid: number;
  gold: number; wood: number; stone: number; food: number; food_cap: number;
}

interface BuildingRow extends RowDataPacket {
  id: number; match_id: number; owner_guid: number; kind: BuildingKind;
  gobj_guid: number | null; hp: number; hp_max: number;
  map: number; x: number; y: number; z: number; o: number;
  build_progress: number; completion_at: string | null;
  destroyed_at: string | null;
}

interface UnitRow extends RowDataPacket {
  id: number; match_id: number; owner_guid: number; kind: UnitKind;
  creature_guid: number | null; hp: number; hp_max: number;
  state: string;
  resource_kind: "wood" | "stone" | null; carrying_qty: number;
  build_kind: string | null; build_target_id: number | null;
  target_unit_id: number | null; target_building_id: number | null;
  target_x: number | null; target_y: number | null; target_z: number | null;
}

async function findActiveMatchFor(playerGuid: number): Promise<MatchRow | null> {
  const [rows] = await pool().execute<MatchRow[]>(
    `SELECT * FROM rts_match
     WHERE status IN ('pending','active') AND (player_a_guid = ? OR player_b_guid = ?)
     ORDER BY id DESC LIMIT 1`,
    [playerGuid, playerGuid],
  );
  return rows[0] ?? null;
}

async function getPlayerState(matchId: number, guid: number): Promise<PlayerStateRow | null> {
  const [rows] = await pool().execute<PlayerStateRow[]>(
    `SELECT * FROM rts_player_state WHERE match_id = ? AND player_guid = ?`,
    [matchId, guid],
  );
  return rows[0] ?? null;
}

function canAfford(s: PlayerStateRow, cost: { gold: number; wood: number; stone: number }): boolean {
  return s.gold >= cost.gold && s.wood >= cost.wood && s.stone >= cost.stone;
}

// ---------- blueprints ----------

rtsRoute.get("/blueprints", async (c) => {
  return c.json({ buildings: BUILDINGS, units: UNITS, arenas: ARENAS });
});

// ---------- match lifecycle ----------

const ChallengeSchema = z.object({
  challenger_guid: z.number().int().positive(),
  opponent_guid: z.number().int().positive(),
});
rtsRoute.post("/match/challenge", zValidator("json", ChallengeSchema), async (c) => {
  const { challenger_guid, opponent_guid } = c.req.valid("json");
  if (challenger_guid === opponent_guid) {
    return c.json({ error: "you can't challenge yourself" }, 400);
  }
  // Either side already in a match?
  const aActive = await findActiveMatchFor(challenger_guid);
  if (aActive) return c.json({ error: "you already have an active match", match_id: aActive.id }, 409);
  const bActive = await findActiveMatchFor(opponent_guid);
  if (bActive) return c.json({ error: "opponent is already in a match" }, 409);

  const [res] = await pool().execute<ResultSetHeader>(
    `INSERT INTO rts_match (player_a_guid, player_b_guid, arena_id, status)
     VALUES (?, ?, 1, 'pending')`,
    [challenger_guid, opponent_guid],
  );
  return c.json({ ok: true, match_id: res.insertId });
});

const AcceptSchema = z.object({
  match_id: z.number().int().positive(),
  accepter_guid: z.number().int().positive(),
});
rtsRoute.post("/match/accept", zValidator("json", AcceptSchema), async (c) => {
  const { match_id, accepter_guid } = c.req.valid("json");
  const db = pool();
  const [matches] = await db.execute<MatchRow[]>(
    `SELECT * FROM rts_match WHERE id = ?`, [match_id],
  );
  const m = matches[0];
  if (!m) return c.json({ error: "match not found" }, 404);
  if (m.status !== "pending") return c.json({ error: "match not pending" }, 400);
  if (m.player_b_guid !== accepter_guid && m.player_a_guid !== accepter_guid) {
    return c.json({ error: "you're not in this match" }, 403);
  }
  await db.execute(
    `UPDATE rts_match SET status = 'active', started_at = NOW() WHERE id = ?`,
    [match_id],
  );
  // Seed player state for both sides.
  for (const guid of [m.player_a_guid, m.player_b_guid]) {
    await db.execute(
      `INSERT INTO rts_player_state (match_id, player_guid, gold, wood, stone, food, food_cap)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE gold=VALUES(gold), wood=VALUES(wood),
         stone=VALUES(stone), food=VALUES(food), food_cap=VALUES(food_cap)`,
      [match_id, guid, STARTER_RESOURCES.gold, STARTER_RESOURCES.wood,
       STARTER_RESOURCES.stone, STARTER_WORKERS, STARTER_FOOD_CAP],
    );
  }
  const arena = ARENAS[m.arena_id];
  return c.json({
    ok: true,
    match_id,
    arena,
    starter_workers: STARTER_WORKERS,
    blueprints: { buildings: BUILDINGS, units: UNITS },
  });
});

// Solo dev mode — single-player match against a stationary dummy TH.
// player_b_guid=0 is the sentinel "training dummy" team. Status goes
// straight to active; no challenge/accept needed.
rtsRoute.post("/match/solo", zValidator("json", z.object({
  player_guid: z.number().int().positive(),
  arena_id: z.number().int().positive().optional(),
  difficulty: z.enum(["easy", "normal", "hard"]).optional(),
})), async (c) => {
  const { player_guid } = c.req.valid("json");
  const arenaId = c.req.valid("json").arena_id ?? 1;
  const difficulty = c.req.valid("json").difficulty ?? "normal";
  aiDifficulty.set(player_guid, difficulty);  // remembered per player guid
  if (!ARENAS[arenaId]) return c.json({ error: "unknown arena" }, 400);
  await pool().execute(
    `UPDATE rts_match
     SET status = 'aborted', ended_at = NOW()
     WHERE status IN ('pending','active')
       AND (player_a_guid = ? OR player_b_guid = ?)`,
    [player_guid, player_guid],
  );
  const [res] = await pool().execute<ResultSetHeader>(
    `INSERT INTO rts_match (player_a_guid, player_b_guid, arena_id, status, started_at)
     VALUES (?, 0, ?, 'active', NOW())`,
    [player_guid, arenaId],
  );
  const matchId = res.insertId;
  await pool().execute(
    `INSERT INTO rts_player_state (match_id, player_guid, gold, wood, stone, food, food_cap)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [matchId, player_guid, STARTER_RESOURCES.gold, STARTER_RESOURCES.wood,
     STARTER_RESOURCES.stone, STARTER_WORKERS, STARTER_FOOD_CAP],
  );
  return c.json({
    ok: true,
    match_id: matchId,
    arena: ARENAS[arenaId],
    starter_workers: STARTER_WORKERS,
    blueprints: { buildings: BUILDINGS, units: UNITS },
    solo: true,
  });
});

rtsRoute.post("/match/decline", zValidator("json", z.object({
  match_id: z.number().int().positive(),
  decliner_guid: z.number().int().positive(),
})), async (c) => {
  const { match_id } = c.req.valid("json");
  await pool().execute(
    `UPDATE rts_match SET status = 'aborted', ended_at = NOW() WHERE id = ? AND status = 'pending'`,
    [match_id],
  );
  return c.json({ ok: true });
});

rtsRoute.post("/match/surrender", zValidator("json", z.object({
  match_id: z.number().int().positive().optional(),
  player_guid: z.number().int().positive(),
})), async (c) => {
  const { player_guid } = c.req.valid("json");
  // Always look up by player_guid — Lua state may be stale across restarts.
  const m = await findActiveMatchFor(player_guid);
  if (!m) {
    // Also clear any stale pending matches so the player can start fresh
    await pool().execute(
      `UPDATE rts_match SET status='aborted', ended_at=NOW()
       WHERE status='pending' AND (player_a_guid=? OR player_b_guid=?)`,
      [player_guid, player_guid],
    );
    return c.json({ ok: true, cleared: true, note: "no active match; cleared any pending" });
  }
  const winner = m.player_a_guid === player_guid ? m.player_b_guid : m.player_a_guid;
  await pool().execute(
    `UPDATE rts_match SET status = 'done', winner_guid = ?, ended_at = NOW() WHERE id = ?`,
    [winner, m.id],
  );
  return c.json({ ok: true, winner_guid: winner, match_id: m.id });
});

rtsRoute.get("/match/active", async (c) => {
  const guid = Number(c.req.query("player_guid") ?? 0);
  if (!guid) return c.json({ error: "player_guid required" }, 400);
  const m = await findActiveMatchFor(guid);
  if (!m) return c.json({ active: null });
  return c.json({ active: m });
});

// ---------- seed ----------

const SeedSchema = z.object({
  match_id: z.number().int().positive(),
  buildings: z.array(z.object({
    owner_guid: z.number().int(),
    kind: z.enum(["town_hall","barracks","lumber_mill","tower"]),
    gobj_guid: z.number().int(),
    map: z.number().int(),
    x: z.number(), y: z.number(), z: z.number(), o: z.number(),
  })),
  units: z.array(z.object({
    owner_guid: z.number().int(),
    kind: z.enum(["worker","grunt","archer","catapult"]),
    creature_guid: z.number().int(),
  })),
  nodes: z.array(z.object({
    kind: z.enum(["wood","stone"]),
    gobj_guid: z.number().int(),
    map: z.number().int(),
    x: z.number(), y: z.number(), z: z.number(),
  })),
});
rtsRoute.post("/match/seed", zValidator("json", SeedSchema), async (c) => {
  const req = c.req.valid("json");
  const db = pool();
  const ids: { buildings: number[]; units: number[]; nodes: number[] } = {
    buildings: [], units: [], nodes: [],
  };
  for (const b of req.buildings) {
    const bp = BUILDINGS[b.kind];
    const [r] = await db.execute<ResultSetHeader>(
      `INSERT INTO rts_building (match_id, owner_guid, kind, gobj_guid, hp, hp_max,
                                 map, x, y, z, o, build_progress, completion_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 100, NULL)`,
      [req.match_id, b.owner_guid, b.kind, b.gobj_guid, bp.hp_max, bp.hp_max,
       b.map, b.x, b.y, b.z, b.o],
    );
    ids.buildings.push(r.insertId);
  }
  for (const u of req.units) {
    const bp = UNITS[u.kind];
    const [r] = await db.execute<ResultSetHeader>(
      `INSERT INTO rts_unit (match_id, owner_guid, kind, creature_guid, hp, hp_max, state)
       VALUES (?, ?, ?, ?, ?, ?, 'idle')`,
      [req.match_id, u.owner_guid, u.kind, u.creature_guid, bp.hp_max, bp.hp_max],
    );
    ids.units.push(r.insertId);
  }
  for (const n of req.nodes) {
    const [r] = await db.execute<ResultSetHeader>(
      `INSERT INTO rts_resource_node (match_id, kind, gobj_guid, map, x, y, z, remaining)
       VALUES (?, ?, ?, ?, ?, ?, ?, 9999)`,
      [req.match_id, n.kind, n.gobj_guid, n.map, n.x, n.y, n.z],
    );
    ids.nodes.push(r.insertId);
  }
  return c.json({ ok: true, ids });
});

// ---------- state read ----------

rtsRoute.get("/state", async (c) => {
  const matchId = Number(c.req.query("match_id") ?? 0);
  if (!matchId) return c.json({ error: "match_id required" }, 400);
  const db = pool();
  const [matches] = await db.execute<MatchRow[]>(`SELECT * FROM rts_match WHERE id = ?`, [matchId]);
  const m = matches[0];
  if (!m) return c.json({ error: "not found" }, 404);
  const [states] = await db.execute<PlayerStateRow[]>(
    `SELECT * FROM rts_player_state WHERE match_id = ?`, [matchId],
  );
  const [units] = await db.execute<UnitRow[]>(
    `SELECT * FROM rts_unit WHERE match_id = ? AND state <> 'dead'`, [matchId],
  );
  const [buildings] = await db.execute<BuildingRow[]>(
    `SELECT * FROM rts_building WHERE match_id = ? AND destroyed_at IS NULL`, [matchId],
  );
  const [queue] = await db.execute<RowDataPacket[]>(
    `SELECT id, building_id, unit_kind, ready_at FROM rts_train_queue
     WHERE match_id = ? AND fired = FALSE`, [matchId],
  );
  const [nodes] = await db.execute<RowDataPacket[]>(
    `SELECT id, kind, gobj_guid, x, y, z, remaining FROM rts_resource_node
     WHERE match_id = ?`, [matchId],
  );
  return c.json({ match: m, states, units, buildings, queue, nodes });
});

// ---------- core: cmd dispatch ----------
//
// Single endpoint for in-match commands. Handles:
//   build / train / order / gather / set-state / cancel-build
//   spend resources, queue up tasks, return what changed for Lua to apply.

const CmdSchema = z.object({
  match_id: z.number().int().positive(),
  owner_guid: z.number().int().positive(),
  cmd: z.enum([
    "train", "build", "build_complete", "order_attack", "order_gather",
    "order_rally", "order_idle", "upgrade",
  ]),
  // train
  building_id: z.number().int().positive().optional(),
  unit_kind: z.enum(["worker","grunt","archer","catapult"]).optional(),
  // build
  build_kind: z.enum(["town_hall","barracks","lumber_mill","tower","shrine"]).optional(),
  worker_unit_id: z.number().int().positive().optional(),
  build_x: z.number().optional(),
  build_y: z.number().optional(),
  build_z: z.number().optional(),
  build_o: z.number().optional(),
  // build_complete (Lua callback when timer fires)
  pending_building_id: z.number().int().positive().optional(),
  // order_attack / order_rally
  target_kind: z.enum(["unit","building","point"]).optional(),
  target_id: z.number().int().optional(),
  target_x: z.number().optional(),
  target_y: z.number().optional(),
  target_z: z.number().optional(),
  // order_gather
  resource_kind: z.enum(["wood","stone"]).optional(),
});

rtsRoute.post("/cmd", zValidator("json", CmdSchema), async (c) => {
  const req = c.req.valid("json");
  const db = pool();
  const [matches] = await db.execute<MatchRow[]>(
    `SELECT * FROM rts_match WHERE id = ? AND status = 'active'`, [req.match_id],
  );
  const m = matches[0];
  if (!m) return c.json({ error: "no active match" }, 404);
  if (m.player_a_guid !== req.owner_guid && m.player_b_guid !== req.owner_guid) {
    return c.json({ error: "not your match" }, 403);
  }
  const ps = await getPlayerState(req.match_id, req.owner_guid);
  if (!ps) return c.json({ error: "no player state" }, 500);

  switch (req.cmd) {
    case "train": {
      if (!req.building_id || !req.unit_kind) return c.json({ error: "building_id + unit_kind required" }, 400);
      const [bRows] = await db.execute<BuildingRow[]>(
        `SELECT * FROM rts_building WHERE id = ? AND match_id = ? AND owner_guid = ?
         AND destroyed_at IS NULL AND build_progress = 100`,
        [req.building_id, req.match_id, req.owner_guid],
      );
      const b = bRows[0];
      if (!b) return c.json({ error: "your building is not ready" }, 400);
      // Validate: TH trains workers; barracks trains grunt/archer/catapult
      if (b.kind === "town_hall" && req.unit_kind !== "worker") {
        return c.json({ error: "town hall only trains workers" }, 400);
      }
      if (b.kind === "barracks" && req.unit_kind === "worker") {
        return c.json({ error: "barracks doesn't train workers" }, 400);
      }
      if (b.kind === "lumber_mill" || b.kind === "tower") {
        return c.json({ error: `${b.kind} doesn't train units` }, 400);
      }
      const bp = UNITS[req.unit_kind];
      if (!canAfford(ps, bp.cost)) return c.json({ error: "not enough resources", need: bp.cost }, 400);
      if (ps.food + bp.food > ps.food_cap) return c.json({ error: "not enough food" }, 400);
      await db.execute(
        `UPDATE rts_player_state SET gold = gold - ?, wood = wood - ?, stone = stone - ?
         WHERE match_id = ? AND player_guid = ?`,
        [bp.cost.gold, bp.cost.wood, bp.cost.stone, req.match_id, req.owner_guid],
      );
      const [qres] = await db.execute<ResultSetHeader>(
        `INSERT INTO rts_train_queue (match_id, building_id, unit_kind, ready_at)
         VALUES (?, ?, ?, DATE_ADD(NOW(), INTERVAL ? SECOND))`,
        [req.match_id, req.building_id, req.unit_kind, bp.train_s],
      );
      return c.json({
        ok: true, queue_id: qres.insertId, ready_in_s: bp.train_s, kind: req.unit_kind,
        building: { id: b.id, kind: b.kind, x: b.x, y: b.y, z: b.z },
      });
    }
    case "build": {
      if (!req.build_kind || !req.worker_unit_id ||
          req.build_x == null || req.build_y == null || req.build_z == null) {
        return c.json({ error: "build_kind + worker_unit_id + build_x/y/z required" }, 400);
      }
      const bp = BUILDINGS[req.build_kind];
      if (!canAfford(ps, bp.cost)) return c.json({ error: "not enough resources", need: bp.cost }, 400);
      // Worker exists & is ours
      const [wRows] = await db.execute<UnitRow[]>(
        `SELECT * FROM rts_unit WHERE id = ? AND match_id = ? AND owner_guid = ?
         AND kind = 'worker' AND state <> 'dead'`,
        [req.worker_unit_id, req.match_id, req.owner_guid],
      );
      if (!wRows[0]) return c.json({ error: "worker not available" }, 400);
      await db.execute(
        `UPDATE rts_player_state SET gold = gold - ?, wood = wood - ?, stone = stone - ?
         WHERE match_id = ? AND player_guid = ?`,
        [bp.cost.gold, bp.cost.wood, bp.cost.stone, req.match_id, req.owner_guid],
      );
      // Insert foundation building (build_progress=0, hp = 1)
      const [bRes] = await db.execute<ResultSetHeader>(
        `INSERT INTO rts_building (match_id, owner_guid, kind, hp, hp_max,
                                   map, x, y, z, o, build_progress, completion_at)
         VALUES (?, ?, ?, 1, ?, 0, ?, ?, ?, ?, 0,
                 DATE_ADD(NOW(), INTERVAL ? SECOND))`,
        [req.match_id, req.owner_guid, req.build_kind, bp.hp_max,
         req.build_x, req.build_y, req.build_z, req.build_o ?? 0, bp.build_s],
      );
      const buildingId = bRes.insertId;
      // Set worker into 'build' state targeting the new building
      await db.execute(
        `UPDATE rts_unit SET state = 'build', build_kind = ?, build_target_id = ?,
                              target_x = ?, target_y = ?, target_z = ?
         WHERE id = ?`,
        [req.build_kind, buildingId, req.build_x, req.build_y, req.build_z, req.worker_unit_id],
      );
      return c.json({
        ok: true,
        building_id: buildingId,
        gobj_entry: bp.gobj_entry,
        build_s: bp.build_s,
        hp_max: bp.hp_max,
      });
    }
    case "build_complete": {
      if (!req.pending_building_id) return c.json({ error: "pending_building_id required" }, 400);
      await db.execute(
        `UPDATE rts_building SET build_progress = 100, hp = hp_max
         WHERE id = ? AND owner_guid = ?`,
        [req.pending_building_id, req.owner_guid],
      );
      // Free the worker
      await db.execute(
        `UPDATE rts_unit SET state = 'idle', build_kind = NULL, build_target_id = NULL
         WHERE build_target_id = ?`,
        [req.pending_building_id],
      );
      return c.json({ ok: true });
    }
    case "order_attack": {
      if (!req.target_kind || req.target_id == null) {
        return c.json({ error: "target_kind + target_id required" }, 400);
      }
      const targetCol = req.target_kind === "unit" ? "target_unit_id" : "target_building_id";
      await db.execute(
        `UPDATE rts_unit
         SET state = 'attack', target_unit_id = NULL, target_building_id = NULL,
             ${targetCol} = ?
         WHERE match_id = ? AND owner_guid = ? AND kind <> 'worker' AND state <> 'dead'`,
        [req.target_id, req.match_id, req.owner_guid],
      );
      return c.json({ ok: true });
    }
    case "upgrade": {
      if (!req.building_id) return c.json({ error: "building_id required" }, 400);
      const [bRows] = await db.execute<BuildingRow[]>(
        `SELECT * FROM rts_building WHERE id = ? AND match_id = ? AND owner_guid = ?
         AND destroyed_at IS NULL AND build_progress = 100`,
        [req.building_id, req.match_id, req.owner_guid],
      );
      const b = bRows[0];
      if (!b) return c.json({ error: "building not found / not ready" }, 400);
      const lvl = (b as BuildingRow & { level?: number }).level ?? 1;
      if (lvl >= 3) return c.json({ error: "already max level" }, 400);
      const bp = BUILDINGS[b.kind];
      // Upgrade cost = base cost * current level
      const cost = {
        gold: bp.cost.gold * lvl,
        wood: bp.cost.wood * lvl,
        stone: bp.cost.stone * lvl,
      };
      // Town hall has 0 base cost — give it a flat upgrade price
      if (b.kind === "town_hall") {
        cost.gold = 300 * lvl; cost.wood = 150 * lvl; cost.stone = 100 * lvl;
      }
      if (!canAfford(ps, cost)) return c.json({ error: "not enough resources", need: cost }, 400);
      await db.execute(
        `UPDATE rts_player_state SET gold = gold - ?, wood = wood - ?, stone = stone - ?
         WHERE match_id = ? AND player_guid = ?`,
        [cost.gold, cost.wood, cost.stone, req.match_id, req.owner_guid],
      );
      const newLevel = lvl + 1;
      // HP scales 1.0 / 1.5 / 2.0
      const newMax = Math.floor(bp.hp_max * (1 + 0.5 * (newLevel - 1)));
      await db.execute(
        `UPDATE rts_building SET level = ?, hp_max = ?, hp = ? WHERE id = ?`,
        [newLevel, newMax, newMax, req.building_id],
      );
      return c.json({
        ok: true, building_id: req.building_id, level: newLevel,
        hp_max: newMax, kind: b.kind,
      });
    }
    case "order_rally": {
      if (req.target_x == null || req.target_y == null || req.target_z == null) {
        return c.json({ error: "target_x/y/z required" }, 400);
      }
      await db.execute(
        `UPDATE rts_unit
         SET state = 'move', target_unit_id = NULL, target_building_id = NULL,
             target_x = ?, target_y = ?, target_z = ?
         WHERE match_id = ? AND owner_guid = ? AND kind <> 'worker' AND state <> 'dead'`,
        [req.target_x, req.target_y, req.target_z, req.match_id, req.owner_guid],
      );
      return c.json({ ok: true });
    }
    case "order_gather": {
      if (!req.resource_kind) return c.json({ error: "resource_kind required" }, 400);
      // All idle workers go gather
      await db.execute(
        `UPDATE rts_unit
         SET state = 'gather', resource_kind = ?, carrying_qty = 0,
             target_unit_id = NULL, target_building_id = NULL,
             target_x = NULL, target_y = NULL, target_z = NULL
         WHERE match_id = ? AND owner_guid = ? AND kind = 'worker'
           AND state IN ('idle','gather','return')`,
        [req.resource_kind, req.match_id, req.owner_guid],
      );
      return c.json({ ok: true });
    }
    case "order_idle": {
      await db.execute(
        `UPDATE rts_unit
         SET state = 'idle', resource_kind = NULL, carrying_qty = 0,
             target_unit_id = NULL, target_building_id = NULL,
             target_x = NULL, target_y = NULL, target_z = NULL
         WHERE match_id = ? AND owner_guid = ? AND state <> 'dead'`,
        [req.match_id, req.owner_guid],
      );
      return c.json({ ok: true });
    }
  }
  return c.json({ error: "unknown cmd" }, 400);
});

// ---------- worker chop ----------
// Lua calls this when a worker reaches a node to bump carrying_qty.
const ChopSchema = z.object({
  unit_id: z.number().int().positive(),
});
rtsRoute.post("/worker/chop", zValidator("json", ChopSchema), async (c) => {
  const { unit_id } = c.req.valid("json");
  const db = pool();
  const [rows] = await db.execute<UnitRow[]>(
    `SELECT * FROM rts_unit WHERE id = ? AND state IN ('gather','return') AND kind = 'worker'`,
    [unit_id],
  );
  const u = rows[0];
  if (!u || !u.resource_kind) return c.json({ ok: false, reason: "not gathering" });
  const cap = 10;
  const add = 5;
  const newQty = Math.min(cap, u.carrying_qty + add);
  await db.execute(
    `UPDATE rts_unit SET carrying_qty = ?,
      state = ?
     WHERE id = ?`,
    [newQty, newQty >= cap ? "return" : u.state, unit_id],
  );
  return c.json({ ok: true, carrying: newQty, full: newQty >= cap });
});

// ---------- worker resource deposit ----------
// Lua calls this when a worker reaches the TH carrying resources.

const DepositSchema = z.object({
  unit_id: z.number().int().positive(),
  qty: z.number().int().min(1).max(50),
});
rtsRoute.post("/worker/deposit", zValidator("json", DepositSchema), async (c) => {
  const { unit_id, qty } = c.req.valid("json");
  const db = pool();
  const [rows] = await db.execute<UnitRow[]>(
    `SELECT * FROM rts_unit WHERE id = ?`, [unit_id],
  );
  const u = rows[0];
  if (!u) return c.json({ error: "unit not found" }, 404);
  if (!u.resource_kind) return c.json({ error: "worker not gathering" }, 400);
  const col = u.resource_kind === "wood" ? "wood" : "stone";
  await db.execute(
    `UPDATE rts_player_state SET ${col} = ${col} + ?
     WHERE match_id = ? AND player_guid = ?`,
    [qty, u.match_id, u.owner_guid],
  );
  await db.execute(
    `UPDATE rts_unit SET carrying_qty = 0, state = 'gather' WHERE id = ?`, [unit_id],
  );
  return c.json({ ok: true });
});

// ---------- tower targeting ----------
// Lua tower tick calls this periodically; sidecar returns enemy units
// in range so Lua can drive the damage RPC.

const TowerScanSchema = z.object({
  building_id: z.number().int().positive(),
});
rtsRoute.post("/tower/scan", zValidator("json", TowerScanSchema), async (c) => {
  const { building_id } = c.req.valid("json");
  const db = pool();
  const [bRows] = await db.execute<BuildingRow[]>(
    `SELECT * FROM rts_building WHERE id = ? AND kind = 'tower' AND destroyed_at IS NULL`,
    [building_id],
  );
  const b = bRows[0];
  if (!b) return c.json({ targets: [] });
  const range = BUILDINGS.tower.attack_range_y ?? 30;
  // Find enemy units in range
  const [units] = await db.execute<UnitRow[]>(
    `SELECT * FROM rts_unit WHERE match_id = ? AND owner_guid <> ? AND state <> 'dead'`,
    [b.match_id, b.owner_guid],
  );
  // No coords on units (creatures live in world). Lua passes coords on scan.
  // For v1 we just return any enemy unit ids; Lua filters by world distance.
  return c.json({
    targets: units.map((u) => ({ unit_id: u.id, creature_guid: u.creature_guid })),
    range, dmg: BUILDINGS.tower.attack_dmg ?? 35,
  });
});

// ---------- damage ----------
// Lua reports damage events. Server is authoritative; we apply HP and
// detect deaths/destruction.

const DamageSchema = z.object({
  attacker_unit_id: z.number().int().optional(),
  attacker_building_id: z.number().int().optional(),
  target_kind: z.enum(["unit","building"]),
  target_id: z.number().int().positive(),
  damage: z.number().int().min(1).max(2000),
});
rtsRoute.post("/damage", zValidator("json", DamageSchema), async (c) => {
  const req = c.req.valid("json");
  const db = pool();
  if (req.target_kind === "unit") {
    const [rows] = await db.execute<UnitRow[]>(
      `SELECT * FROM rts_unit WHERE id = ?`, [req.target_id],
    );
    const u = rows[0];
    if (!u || u.state === "dead") return c.json({ ok: true, dead: true });
    const newHp = Math.max(0, u.hp - req.damage);
    await db.execute(
      `UPDATE rts_unit SET hp = ?, state = ? WHERE id = ?`,
      [newHp, newHp === 0 ? "dead" : u.state, u.id],
    );
    return c.json({ ok: true, hp: newHp, dead: newHp === 0, creature_guid: u.creature_guid });
  } else {
    const [rows] = await db.execute<BuildingRow[]>(
      `SELECT * FROM rts_building WHERE id = ?`, [req.target_id],
    );
    const b = rows[0];
    if (!b || b.destroyed_at) return c.json({ ok: true, destroyed: true });
    const newHp = Math.max(0, b.hp - req.damage);
    if (newHp === 0) {
      await db.execute(
        `UPDATE rts_building SET hp = 0, destroyed_at = NOW() WHERE id = ?`, [b.id],
      );
      // Town hall destroyed -> match end
      if (b.kind === "town_hall") {
        const [matches] = await db.execute<MatchRow[]>(
          `SELECT * FROM rts_match WHERE id = ? AND status = 'active'`, [b.match_id],
        );
        const m = matches[0];
        if (m) {
          const winner = m.player_a_guid === b.owner_guid ? m.player_b_guid : m.player_a_guid;
          await db.execute(
            `UPDATE rts_match SET status = 'done', winner_guid = ?, ended_at = NOW()
             WHERE id = ?`, [winner, m.id],
          );
          return c.json({
            ok: true, hp: 0, destroyed: true, gobj_guid: b.gobj_guid,
            match_ended: true, winner_guid: winner,
          });
        }
      }
      return c.json({ ok: true, hp: 0, destroyed: true, gobj_guid: b.gobj_guid });
    } else {
      await db.execute(`UPDATE rts_building SET hp = ? WHERE id = ?`, [newHp, b.id]);
      return c.json({ ok: true, hp: newHp, destroyed: false });
    }
  }
});

// Heal a unit (used by shrine aura).
const HealSchema = z.object({
  target_id: z.number().int().positive(),
  amount: z.number().int().min(1).max(500),
});
rtsRoute.post("/heal", zValidator("json", HealSchema), async (c) => {
  const { target_id, amount } = c.req.valid("json");
  const db = pool();
  const [rows] = await db.execute<UnitRow[]>(
    `SELECT id, hp, hp_max FROM rts_unit WHERE id = ? AND state <> 'dead'`,
    [target_id],
  );
  const u = rows[0];
  if (!u) return c.json({ ok: false });
  const newHp = Math.min(u.hp_max, u.hp + amount);
  await db.execute(`UPDATE rts_unit SET hp = ? WHERE id = ?`, [newHp, target_id]);
  return c.json({ ok: true, hp: newHp });
});

// ---------- unit spawn callback ----------
// Lua spawns the creature and reports back so we can record creature_guid.

const UnitSpawnedSchema = z.object({
  match_id: z.number().int().positive(),
  owner_guid: z.number().int().nonnegative(),    // 0 = AI sentinel
  kind: z.enum(["worker","grunt","archer","catapult"]),
  creature_guid: z.number().int(),
  queue_id: z.number().int().optional(),
  auto_attack_building_id: z.number().int().optional(),  // for AI auto-aggression
});
rtsRoute.post("/unit/spawned", zValidator("json", UnitSpawnedSchema), async (c) => {
  const req = c.req.valid("json");
  const bp = UNITS[req.kind];
  const db = pool();
  const initialState = req.auto_attack_building_id ? "attack" : "idle";
  const [r] = await db.execute<ResultSetHeader>(
    `INSERT INTO rts_unit (match_id, owner_guid, kind, creature_guid, hp, hp_max, state, target_building_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [req.match_id, req.owner_guid, req.kind, req.creature_guid,
     bp.hp_max, bp.hp_max, initialState, req.auto_attack_building_id ?? null],
  );
  // AI player_state row may not exist; ignore if so.
  if (req.owner_guid > 0) {
    await db.execute(
      `UPDATE rts_player_state SET food = food + ?
       WHERE match_id = ? AND player_guid = ?`,
      [bp.food, req.match_id, req.owner_guid],
    );
  }
  if (req.queue_id) {
    await db.execute(
      `UPDATE rts_train_queue SET fired = TRUE WHERE id = ?`, [req.queue_id],
    );
  }
  return c.json({ ok: true, unit_id: r.insertId });
});

// ---------- AI opponent state ----------
// In-memory cooldowns for the AI side (player_b_guid = 0). Lost on
// sidecar restart — that's fine, just resets the spawn cadence.
const aiCooldown = new Map<number, number>();
const aiDifficulty = new Map<number, "easy" | "normal" | "hard">();   // player_guid -> diff
const AI_INTERVAL_BY_DIFF = { easy: 80_000, normal: 45_000, hard: 25_000 } as const;
const AI_UNIT_KIND_ROTATION: UnitKind[] = ["grunt", "grunt", "archer", "grunt", "catapult"];
const aiCycleIdx = new Map<number, number>();

// ---------- tick ----------
// Cron: pulls trainings ready to fire so Lua can spawn them, refunds food,
// and (for solo matches) ticks the AI opponent.

rtsRoute.post("/tick", async (c) => {
  const db = pool();
  const [ready] = await db.execute<RowDataPacket[]>(
    `SELECT q.id, q.match_id, q.building_id, q.unit_kind,
            b.owner_guid, b.x, b.y, b.z, NULL AS ai_target_building_id
     FROM rts_train_queue q
     JOIN rts_building b ON b.id = q.building_id
     JOIN rts_match m ON m.id = q.match_id
     WHERE q.fired = FALSE AND q.ready_at <= NOW() AND m.status = 'active'
     LIMIT 50`,
  );
  // Reclaim food from dead units
  await db.execute(
    `UPDATE rts_player_state ps
     JOIN (SELECT match_id, owner_guid,
                  SUM(CASE kind WHEN 'worker' THEN 1 WHEN 'grunt' THEN 2
                                WHEN 'archer' THEN 2 WHEN 'catapult' THEN 4
                                ELSE 0 END) AS used
           FROM rts_unit WHERE state <> 'dead'
           GROUP BY match_id, owner_guid) live
       ON live.match_id = ps.match_id AND live.owner_guid = ps.player_guid
     SET ps.food = COALESCE(live.used, 0)`,
  );

  // AI tick — for solo matches, spawn an attacking unit every cooldown
  const [solo] = await db.execute<MatchRow[]>(
    `SELECT * FROM rts_match WHERE status = 'active' AND player_b_guid = 0`,
  );
  const now = Date.now();
  const aiSynthetic: Array<RowDataPacket & {
    id: number | null; match_id: number; building_id: number;
    unit_kind: UnitKind; owner_guid: number;
    x: number; y: number; z: number;
    ai_target_building_id: number | null;
  }> = [];
  for (const m of solo) {
    const last = aiCooldown.get(m.id) ?? 0;
    const diff = aiDifficulty.get(m.player_a_guid) ?? "normal";
    const interval = AI_INTERVAL_BY_DIFF[diff];
    if (now - last < interval) continue;
    const [aiTh] = await db.execute<BuildingRow[]>(
      `SELECT * FROM rts_building WHERE match_id = ? AND owner_guid = 0
             AND kind = 'town_hall' AND destroyed_at IS NULL LIMIT 1`,
      [m.id],
    );
    const ai = aiTh[0]; if (!ai) continue;
    const [playerTh] = await db.execute<BuildingRow[]>(
      `SELECT * FROM rts_building WHERE match_id = ? AND owner_guid <> 0
             AND kind = 'town_hall' AND destroyed_at IS NULL LIMIT 1`,
      [m.id],
    );
    const pth = playerTh[0]; if (!pth) continue;
    const idx = aiCycleIdx.get(m.id) ?? 0;
    const kind = AI_UNIT_KIND_ROTATION[idx % AI_UNIT_KIND_ROTATION.length] ?? "grunt";
    aiCycleIdx.set(m.id, idx + 1);
    aiSynthetic.push({
      id: null, match_id: m.id, building_id: ai.id,
      unit_kind: kind, owner_guid: 0,
      x: ai.x, y: ai.y, z: ai.z,
      ai_target_building_id: pth.id,
    } as any);
    aiCooldown.set(m.id, now);
  }

  return c.json({ ok: true, trainings_ready: [...ready, ...aiSynthetic] });
});
