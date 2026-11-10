// Economy routes:
//   GET  /economy/properties         — list active for-sale properties
//   POST /economy/property/buy       — player buys a deed (gold transferred via mail/balance)
//   POST /economy/property/hire      — hire a soul to staff a property
//   POST /economy/commission         — commission a custom item from an LLM crafter
//   POST /economy/tick               — daily yield rollup (owner mailbox)

import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import { completeStructured } from "../llm.ts";
import { env } from "../env.ts";
import { pool } from "../db.ts";
import { resolveCoreDialect } from "../core-dialect.ts";

interface PropertyRow extends RowDataPacket {
  id: number;
  kind: string;
  name: string;
  zone: string;
  description: string;
  map: number;
  x: number; y: number; z: number;
  owner_kind: "soul" | "player" | "realm";
  owner_id: number | null;
  for_sale: number;
  price_copper: number;
  base_yield_copper: number;
}

export const economyRoute = new Hono();

// Properties owned by a specific player (used by placement to find the
// nearest owned plot to the player's current position).
economyRoute.get("/owned", async (c) => {
  const guid = Number(c.req.query("player_guid") ?? 0);
  if (!guid) return c.json({ error: "player_guid required" }, 400);
  const [rows] = await pool().execute<PropertyRow[]>(
    `SELECT id, kind, name, zone, description, map, x, y, z,
            owner_kind, owner_id, for_sale, price_copper, base_yield_copper
     FROM property WHERE owner_kind = 'player' AND owner_id = ?`,
    [guid],
  );
  return c.json({ properties: rows });
});

economyRoute.get("/properties", async (c) => {
  const zone = c.req.query("zone");
  const params: Array<string | number> = [];
  let where = "for_sale = TRUE";
  if (zone) { where += " AND zone = ?"; params.push(zone); }
  const [rows] = await pool().execute<PropertyRow[]>(
    `SELECT id, kind, name, zone, description, map, x, y, z,
            owner_kind, owner_id, for_sale, price_copper, base_yield_copper
     FROM property WHERE ${where} ORDER BY price_copper LIMIT 50`,
    params,
  );
  return c.json({ properties: rows });
});

const BuySchema = z.object({
  property_id: z.number().int().positive(),
  player_guid: z.number().int().positive(),
  player_name: z.string().min(1).max(32),
});
economyRoute.post("/property/buy", zValidator("json", BuySchema), async (c) => {
  const req = c.req.valid("json");
  const db = pool();
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const [rows] = await conn.execute<PropertyRow[]>(
      `SELECT id, kind, name, zone, description, owner_kind, for_sale, price_copper
       FROM property WHERE id = ? FOR UPDATE`,
      [req.property_id],
    );
    const p = rows[0];
    if (!p) { await conn.rollback(); return c.json({ error: "not found" }, 404); }
    if (!p.for_sale) { await conn.rollback(); return c.json({ error: "not for sale" }, 400); }

    // Transfer ownership. We trust the caller (Eluna) deducted gold already.
    await conn.execute(
      `UPDATE property
       SET owner_kind = 'player', owner_id = ?, for_sale = FALSE
       WHERE id = ?`,
      [req.player_guid, req.property_id],
    );
    await conn.commit();
    return c.json({
      ok: true,
      property: { id: p.id, name: p.name, kind: p.kind, zone: p.zone, price_copper: p.price_copper },
    });
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally { conn.release(); }
});

const HireSchema = z.object({
  property_id: z.number().int().positive(),
  soul_id: z.number().int().positive(),
  wage_copper_day: z.number().int().min(10).default(100),
  role: z.string().max(64).default("staff"),
});
economyRoute.post("/property/hire", zValidator("json", HireSchema), async (c) => {
  const req = c.req.valid("json");
  await pool().execute(
    `INSERT INTO soul_employment (property_id, soul_id, role, wage_copper_day)
     VALUES (?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE property_id = VALUES(property_id),
                              role = VALUES(role),
                              wage_copper_day = VALUES(wage_copper_day)`,
    [req.property_id, req.soul_id, req.role, req.wage_copper_day],
  );
  return c.json({ ok: true });
});

// Daily yield tick. For each property:
//   yield = base_yield_copper * (1 + 0.5 * staff_count)  capped at 3x
//   wages_paid = sum(employee.wage_copper_day)
//   net_owner_copper = yield - wages_paid
// Logs to property_yield_log; mailing happens via Eluna (read this log).
economyRoute.post("/tick", async (c) => {
  const db = pool();
  const [props] = await db.execute<PropertyRow[]>(
    `SELECT id, kind, name, base_yield_copper, owner_kind, owner_id FROM property
     WHERE owner_kind = 'player'`,
  );
  let updated = 0;
  for (const p of props) {
    const [staffRows] = await db.execute<Array<RowDataPacket & { c: number; w: number }>>(
      `SELECT COUNT(*) AS c, COALESCE(SUM(wage_copper_day), 0) AS w
       FROM soul_employment WHERE property_id = ?`,
      [p.id],
    );
    const staffCount = (staffRows[0]?.c ?? 0) as number;
    const wages = (staffRows[0]?.w ?? 0) as number;
    const multiplier = Math.min(1 + 0.5 * staffCount, 3);
    const grossYield = Math.floor(p.base_yield_copper * multiplier);
    const net = Math.max(0, grossYield - wages);
    await db.execute(
      `INSERT INTO property_yield_log (property_id, gold_earned, items_produced, paid_out)
       VALUES (?, ?, NULL, FALSE)`,
      [p.id, net],
    );
    updated++;
  }
  return c.json({ ok: true, properties_processed: updated });
});

// Pending yields awaiting delivery to player owners. Eluna polls this on
// player login (and a periodic cron) and mails the gold via SendMail.
economyRoute.get("/yield/pending", async (c) => {
  const ownerGuid = c.req.query("owner_guid");
  const params: Array<string | number> = [];
  let where = "y.paid_out = FALSE AND p.owner_kind = 'player'";
  if (ownerGuid) { where += " AND p.owner_id = ?"; params.push(Number(ownerGuid)); }
  const [rows] = await pool().execute<Array<RowDataPacket & {
    log_id: number;
    owner_id: number;
    property_name: string;
    gold_earned: number;
    day_ts: string;
  }>>(
    `SELECT y.id AS log_id, p.owner_id AS owner_id, p.name AS property_name,
            y.gold_earned, y.day_ts
     FROM property_yield_log y
     JOIN property p ON p.id = y.property_id
     WHERE ${where}
     ORDER BY y.day_ts ASC LIMIT 200`,
    params,
  );
  return c.json({ yields: rows });
});

const AckSchema = z.object({
  log_ids: z.array(z.number().int().positive()).min(1).max(200),
});
economyRoute.post("/yield/ack", zValidator("json", AckSchema), async (c) => {
  const { log_ids } = c.req.valid("json");
  const placeholders = log_ids.map(() => "?").join(",");
  await pool().execute(
    `UPDATE property_yield_log SET paid_out = TRUE WHERE id IN (${placeholders})`,
    log_ids,
  );
  return c.json({ ok: true, count: log_ids.length });
});

// Commission an item: LLM generates name + lore + stat hints; we just record
// the commission. Materialization (creating item_template + item_instance)
// happens in a separate "deliver" step we'll wire later via Eluna mail.
const CommissionSchema = z.object({
  player_guid: z.number().int().positive(),
  request_text: z.string().min(5).max(300),
  cost_copper: z.number().int().positive(),
});
const CommissionLLMSchema = z.object({
  name: z.string(),
  lore: z.string(),
  stat_hint: z.string().describe("e.g. '+5 strength, +3 stamina, weapon damage 15-22'"),
  quality: z.enum(["poor", "common", "uncommon", "rare", "epic"]),
});
economyRoute.post("/commission", zValidator("json", CommissionSchema), async (c) => {
  const req = c.req.valid("json");
  const { parsed, tokensIn, tokensOut } = await completeStructured({
    model: env.MODEL_DM,
    system: `You design custom items for a ${resolveCoreDialect().gameLabel} RP server. Period-appropriate fantasy. Quality reflects price tier.`,
    user: `Player wants: "${req.request_text}". Cost paid: ${req.cost_copper}c. Generate a fitting name, 1-2 sentence lore, stat hint, quality tier.`,
    schema: CommissionLLMSchema,
    schemaName: "item_commission",
    maxTokens: 300,
  });
  const [res] = await pool().execute<ResultSetHeader>(
    `INSERT INTO item_commission (player_guid, request_text, cost_copper, status,
                                   generated_name, generated_lore, generated_stats, ready_at)
     VALUES (?, ?, ?, 'crafting', ?, ?, ?, DATE_ADD(NOW(), INTERVAL 1 HOUR))`,
    [req.player_guid, req.request_text, req.cost_copper, parsed.name, parsed.lore, JSON.stringify(parsed)],
  );
  return c.json({
    ok: true,
    commission_id: res.insertId,
    name: parsed.name,
    lore: parsed.lore,
    stat_hint: parsed.stat_hint,
    quality: parsed.quality,
    ready_in_minutes: 60,
    tokens_in: tokensIn,
    tokens_out: tokensOut,
  });
});

// ---------- placement: catalog + buy + place + pickup ----------

interface CatalogRow extends RowDataPacket {
  id: number;
  gobj_entry: number;
  display_name: string;
  category: string;
  price_copper: number;
}

// Browse catalog. ?category=bed limits to one bucket.
economyRoute.get("/catalog", async (c) => {
  const category = c.req.query("category");
  const params: Array<string | number> = [];
  let where = "active = TRUE";
  if (category) { where += " AND category = ?"; params.push(category); }
  const [rows] = await pool().execute<CatalogRow[]>(
    `SELECT id, gobj_entry, display_name, category, price_copper
     FROM economy_catalog WHERE ${where}
     ORDER BY category, display_name LIMIT 200`,
    params,
  );
  return c.json({ items: rows });
});

const DeedBuySchema = z.object({
  player_guid: z.number().int().positive(),
  catalog_id: z.number().int().positive(),
  qty: z.number().int().min(1).max(20).default(1),
});
economyRoute.post("/deed/buy", zValidator("json", DeedBuySchema), async (c) => {
  const req = c.req.valid("json");
  const db = pool();
  const [items] = await db.execute<CatalogRow[]>(
    `SELECT id, gobj_entry, display_name, category, price_copper
     FROM economy_catalog WHERE id = ? AND active = TRUE`,
    [req.catalog_id],
  );
  const item = items[0];
  if (!item) return c.json({ error: "catalog item not found" }, 404);
  // We trust caller (Eluna) to deduct coin first.
  await db.execute(
    `INSERT INTO player_deed (player_guid, catalog_id, qty)
     VALUES (?, ?, ?)
     ON DUPLICATE KEY UPDATE qty = qty + VALUES(qty)`,
    [req.player_guid, req.catalog_id, req.qty],
  );
  return c.json({
    ok: true,
    item: { name: item.display_name, category: item.category },
    total_cost: item.price_copper * req.qty,
  });
});

// List a player's unplaced deeds.
economyRoute.get("/deeds", async (c) => {
  const playerGuid = Number(c.req.query("player_guid") ?? 0);
  if (!playerGuid) return c.json({ error: "player_guid required" }, 400);
  const [rows] = await pool().execute<Array<RowDataPacket & {
    catalog_id: number;
    qty: number;
    display_name: string;
    category: string;
    gobj_entry: number;
  }>>(
    `SELECT d.catalog_id, d.qty, c.display_name, c.category, c.gobj_entry
     FROM player_deed d
     JOIN economy_catalog c ON c.id = d.catalog_id
     WHERE d.player_guid = ? AND d.qty > 0
     ORDER BY c.category, c.display_name`,
    [playerGuid],
  );
  return c.json({ deeds: rows });
});

// Place a deed in the world. Caller (Eluna) provides position + map + facing,
// AND verifies they're within radius of an owned property. Sidecar:
//   1. validates player owns the named property
//   2. decrements deed qty
//   3. inserts placed_object row (gobj_db_guid filled by caller after spawn)
const PlaceSchema = z.object({
  player_guid: z.number().int().positive(),
  catalog_id: z.number().int().positive(),
  property_id: z.number().int().positive(),
  map: z.number().int(),
  x: z.number(),
  y: z.number(),
  z: z.number(),
  o: z.number(),
});
economyRoute.post("/object/place", zValidator("json", PlaceSchema), async (c) => {
  const req = c.req.valid("json");
  const db = pool();
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    // Verify ownership of the property
    const [propRows] = await conn.execute<PropertyRow[]>(
      `SELECT id, name, owner_kind, owner_id, x, y, z FROM property
       WHERE id = ? AND owner_kind = 'player' AND owner_id = ?`,
      [req.property_id, req.player_guid],
    );
    const prop = propRows[0];
    if (!prop) {
      await conn.rollback();
      return c.json({ error: "you don't own that property" }, 403);
    }
    // Verify catalog row + decrement deed
    const [catRows] = await conn.execute<CatalogRow[]>(
      `SELECT id, gobj_entry, display_name FROM economy_catalog WHERE id = ?`,
      [req.catalog_id],
    );
    const cat = catRows[0];
    if (!cat) { await conn.rollback(); return c.json({ error: "catalog item missing" }, 404); }
    const [deedRows] = await conn.execute<Array<RowDataPacket & { qty: number }>>(
      `SELECT qty FROM player_deed WHERE player_guid = ? AND catalog_id = ?`,
      [req.player_guid, req.catalog_id],
    );
    const qty = deedRows[0]?.qty ?? 0;
    if (qty < 1) { await conn.rollback(); return c.json({ error: "no deed in inventory" }, 400); }
    await conn.execute(
      `UPDATE player_deed SET qty = qty - 1 WHERE player_guid = ? AND catalog_id = ?`,
      [req.player_guid, req.catalog_id],
    );
    const [placeRes] = await conn.execute<ResultSetHeader>(
      `INSERT INTO placed_object (player_guid, property_id, catalog_id,
                                   gobj_entry, map, x, y, z, o)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [req.player_guid, req.property_id, req.catalog_id, cat.gobj_entry,
       req.map, req.x, req.y, req.z, req.o],
    );
    await conn.commit();
    return c.json({
      ok: true,
      placement_id: placeRes.insertId,
      gobj_entry: cat.gobj_entry,
      name: cat.display_name,
    });
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally { conn.release(); }
});

// Eluna calls this after it actually spawns the gameobject so we can record
// the world DB guid and despawn it later.
const RecordGuidSchema = z.object({
  placement_id: z.number().int().positive(),
  gobj_db_guid: z.number().int().nonnegative(),
});
economyRoute.post("/object/record-guid", zValidator("json", RecordGuidSchema), async (c) => {
  const req = c.req.valid("json");
  await pool().execute(
    `UPDATE placed_object SET gobj_db_guid = ? WHERE id = ?`,
    [req.gobj_db_guid, req.placement_id],
  );
  return c.json({ ok: true });
});

// Update placed_object position/orientation (used by rotate + move).
const UpdatePosSchema = z.object({
  player_guid: z.number().int().positive(),
  placement_id: z.number().int().positive(),
  map: z.number().int().optional(),
  x: z.number().optional(),
  y: z.number().optional(),
  z: z.number().optional(),
  o: z.number().optional(),
  property_id: z.number().int().positive().optional(),
});
economyRoute.post("/object/update-pos", zValidator("json", UpdatePosSchema), async (c) => {
  const req = c.req.valid("json");
  const db = pool();
  const [rows] = await db.execute<Array<RowDataPacket & {
    id: number; player_guid: number;
  }>>(
    `SELECT id, player_guid FROM placed_object
     WHERE id = ? AND picked_up_at IS NULL`,
    [req.placement_id],
  );
  const po = rows[0];
  if (!po) return c.json({ error: "not found" }, 404);
  if (po.player_guid !== req.player_guid) return c.json({ error: "not yours" }, 403);

  const sets: string[] = [];
  const vals: Array<number> = [];
  for (const k of ["map", "x", "y", "z", "o", "property_id"] as const) {
    if (req[k] !== undefined) { sets.push(`${k} = ?`); vals.push(req[k] as number); }
  }
  if (sets.length === 0) return c.json({ ok: true });
  vals.push(req.placement_id);
  await db.execute(
    `UPDATE placed_object SET ${sets.join(", ")} WHERE id = ?`,
    vals,
  );
  return c.json({ ok: true });
});

// List my placed objects, optionally near a position.
economyRoute.get("/objects", async (c) => {
  const playerGuid = Number(c.req.query("player_guid") ?? 0);
  if (!playerGuid) return c.json({ error: "player_guid required" }, 400);
  const [rows] = await pool().execute<Array<RowDataPacket & {
    id: number; gobj_entry: number; gobj_db_guid: number | null;
    display_name: string; category: string;
    map: number; x: number; y: number; z: number; o: number;
  }>>(
    `SELECT po.id, po.gobj_entry, po.gobj_db_guid, c.display_name, c.category,
            po.map, po.x, po.y, po.z, po.o
     FROM placed_object po
     JOIN economy_catalog c ON c.id = po.catalog_id
     WHERE po.player_guid = ? AND po.picked_up_at IS NULL
     ORDER BY po.placed_at DESC LIMIT 100`,
    [playerGuid],
  );
  return c.json({ objects: rows });
});

// Pick up a placed object — caller (Eluna) despawns the gameobject.
const PickupSchema = z.object({
  player_guid: z.number().int().positive(),
  placement_id: z.number().int().positive(),
});
economyRoute.post("/object/pickup", zValidator("json", PickupSchema), async (c) => {
  const req = c.req.valid("json");
  const db = pool();
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const [rows] = await conn.execute<Array<RowDataPacket & {
      id: number; player_guid: number; catalog_id: number; gobj_db_guid: number | null;
    }>>(
      `SELECT id, player_guid, catalog_id, gobj_db_guid
       FROM placed_object WHERE id = ? AND picked_up_at IS NULL FOR UPDATE`,
      [req.placement_id],
    );
    const po = rows[0];
    if (!po) { await conn.rollback(); return c.json({ error: "not found" }, 404); }
    if (po.player_guid !== req.player_guid) {
      await conn.rollback();
      return c.json({ error: "not yours" }, 403);
    }
    await conn.execute(
      `UPDATE placed_object SET picked_up_at = NOW() WHERE id = ?`, [po.id],
    );
    await conn.execute(
      `INSERT INTO player_deed (player_guid, catalog_id, qty)
       VALUES (?, ?, 1)
       ON DUPLICATE KEY UPDATE qty = qty + 1`,
      [po.player_guid, po.catalog_id],
    );
    await conn.commit();
    return c.json({ ok: true, gobj_db_guid: po.gobj_db_guid });
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally { conn.release(); }
});
