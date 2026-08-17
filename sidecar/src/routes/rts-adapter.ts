import { timingSafeEqual } from "node:crypto";
import { Hono } from "hono";
import type { Pool, RowDataPacket } from "mysql2/promise";
import { z } from "zod";
import { pool } from "../db.ts";
import { RtsDomain, type RtsCommandEnvelope } from "../rts/domain.ts";
import { SoulAgentCommanderPolicy, runCommanderTurn, type CommanderPolicy } from "../rts/commander.ts";
import {
  LifecycleError,
  RTS_RECONNECT_GRACE_MS,
  RtsLifecycleService,
  type ParticipantOrigin,
} from "../rts/lifecycle.ts";
import { prepareSimulation, type RtsIntent, type SimulationState } from "../rts/simulation.ts";
import { MysqlRtsStore, type RtsStore } from "../rts/store.ts";
import { DeterministicRuleBot } from "../rts/rule-bot.ts";
import { MysqlAiPlanStore, SoulStrategyPreferenceSource } from "../rts/soul-commander.ts";

const Uuid = z.string().uuid();
const Actor = z.string().min(1).max(128).regex(/^[A-Za-z0-9:_-]+$/);
const Origin = z.object({
  actor_id: Actor, map: z.number().int().nonnegative(),
  x: z.number().finite(), y: z.number().finite(), z: z.number().finite(),
  orientation: z.number().finite(), scale: z.number().finite().positive().max(10),
}).strict();
const Solo = z.object({
  command_id: Uuid, actor_id: Actor,
  arena_id: z.number().int().min(1).max(3),
  difficulty: z.enum(["easy", "normal", "hard"]),
  seed: z.number().int().nonnegative().max(0xffff_ffff).optional(),
  soul_id: z.number().int().positive().optional(),
  origin: Origin,
}).strict();
const Challenge = Solo.extend({ opponent_id: Actor }).strict();
const ChallengeResolution = z.object({
  command_id: Uuid, actor_id: Actor, match_id: Uuid, epoch: z.number().int().positive(),
  expected_version: z.number().int().nonnegative(), origins: z.array(Origin).min(1).max(2),
}).strict();
const Identity = z.object({ actor_id: Actor, match_id: Uuid }).strict();
const Connection = Identity.extend({
  epoch: z.number().int().positive(),
  state: z.enum(["connected", "disconnected"]),
}).strict();
const Intent = z.discriminatedUnion("type", [
  z.object({ type: z.literal("assign_workers"), worker_ids: z.array(z.string()).min(1).max(50), resource_node_id: z.string().min(1).max(128) }).strict(),
  z.object({ type: z.literal("move"), entity_ids: z.array(z.string()).min(1).max(50), x: z.number().finite(), y: z.number().finite() }).strict(),
  z.object({ type: z.literal("attack"), entity_ids: z.array(z.string()).min(1).max(50), target_id: z.string().min(1).max(128) }).strict(),
  z.object({ type: z.literal("stop"), entity_ids: z.array(z.string()).min(1).max(50) }).strict(),
  z.object({ type: z.literal("build"), worker_id: z.string().min(1).max(128), building_type: z.enum(["town_hall", "barracks", "lumber_mill", "tower", "shrine"]), x: z.number().finite(), y: z.number().finite() }).strict(),
  z.object({ type: z.literal("train"), building_id: z.string().min(1).max(128), unit_type: z.enum(["worker", "grunt", "archer", "catapult"]) }).strict(),
  z.object({ type: z.literal("upgrade"), building_id: z.string().min(1).max(128), upgrade_type: z.enum(["attack", "armor", "gathering", "capacity", "tower"]) }).strict(),
  z.object({ type: z.literal("cancel"), queue_id: z.string().min(1).max(128) }).strict(),
  z.object({ type: z.literal("set_group"), entity_ids: z.array(z.string()).min(1).max(50), group: z.number().int().min(1).max(10) }).strict(),
  z.object({ type: z.literal("surrender") }).strict(),
]);
const Command = z.object({
  command_id: Uuid, actor_id: Actor, match_id: Uuid,
  epoch: z.number().int().positive(), expected_version: z.number().int().nonnegative(),
  intent: Intent,
}).strict();

type AdapterVariables = { requestId: string };

function sameToken(actual: string, expected: string): boolean {
  const a = Buffer.from(actual);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function percent(value: unknown): string {
  return encodeURIComponent(String(value ?? "")).replace(/[!'()*]/g, (char) =>
    `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
}

function pairs(values: Record<string, unknown>): string {
  return Object.keys(values).sort().map((key) => `${percent(key)}=${percent(values[key])}`).join(";");
}

function entityList(state: SimulationState, category: "unit" | "building" | "resource_node"): string {
  return Object.values(state.entities)
    .filter((entity) => entity.category === category && entity.state !== "dead")
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((entity) => [
      entity.id, entity.blueprintId, entity.health, entity.maxHealth,
      entity.group ?? "", entity.position.x, entity.position.y, entity.teamId ?? "",
    ].map(percent).join("~"))
    .join(",");
}

function queueList(state: SimulationState, actorId: string, nowMs: number): string {
  const team = state.participants[actorId]?.teamId;
  return Object.values(state.queues)
    .filter((queue) => queue.teamId === team && queue.status === "pending")
    .sort((a, b) => a.completesAtMs - b.completesAtMs || a.id.localeCompare(b.id))
    .map((queue) => [queue.id, queue.kind, queue.blueprintId, Math.max(0, Math.ceil((queue.completesAtMs - nowMs) / 1_000))]
      .map(percent).join("~"))
    .join(",");
}

export function addonSnapshotPayload(state: SimulationState, actorId: string, nowMs = Date.now()): string {
  const participant = state.participants[actorId];
  if (!participant) throw new Error("actor is not a match participant");
  const team = state.teams[participant.teamId];
  const timer = state.timeoutAtMs === null ? 20 * 60 : Math.max(0, Math.ceil((state.timeoutAtMs - nowMs) / 1_000));
  return pairs({
    arena: state.arenaId,
    buildings: entityList(state, "building"),
    commander: participant.commanderType,
    food_cap: team.foodCap,
    food_used: team.foodUsed,
    gold: team.resources.gold,
    nodes: entityList(state, "resource_node"),
    objective: state.status === "active" ? "Destroy the enemy primary town hall" : `Match ${state.status}`,
    queues: queueList(state, actorId, nowMs),
    state_version: state.stateVersion,
    stone: team.resources.stone,
    team: participant.teamId,
    timer,
    units: entityList(state, "unit"),
    wood: team.resources.wood,
  });
}

function origin(value: z.infer<typeof Origin>): ParticipantOrigin {
  return {
    actorId: value.actor_id, map: value.map, x: value.x, y: value.y, z: value.z,
    orientation: value.orientation, scale: value.scale,
  };
}

function seedFromUuid(id: string): number {
  return Number.parseInt(id.replaceAll("-", "").slice(0, 8), 16) >>> 0;
}

async function recordAdapterMetric(
  database: () => Pool,
  metricName: "command_ack_ms" | "adapter_tick_ms",
  valueMs: number,
  matchId: string,
  epoch: number,
  labels: Record<string, string>,
): Promise<void> {
  try {
    await database().execute(
      `INSERT INTO rts_v2_metric_sample
        (metric_name, match_id, epoch, value_double, unit, labels_json)
       VALUES (?, ?, ?, ?, 'ms', ?)`,
      [metricName, matchId, epoch, valueMs, JSON.stringify(labels)],
    );
  } catch {
    // Telemetry must never turn an otherwise valid gameplay command into a
    // failure. Operators can detect missing samples from the metrics count.
    console.warn(`[rts] unable to persist ${metricName}`);
  }
}

async function prepare(store: RtsStore, matchId: string): Promise<SimulationState> {
  return store.transact(matchId, null, ({ state }) => {
    const events = prepareSimulation(state, Date.now());
    if (events.length > 0) state.stateVersion += 1;
    return { value: state, state: events.length > 0 ? state : undefined, events };
  });
}

interface SoulIdentityRow extends RowDataPacket {
  id: number;
  name: string;
  persona_json: string | unknown;
  primary_goal: string | null;
}

export interface RtsAdapterDependencies {
  database?: () => Pool;
  store?: RtsStore;
  token?: string;
  serverId?: string;
}

export function createRtsAdapterRoute(dependencies: RtsAdapterDependencies = {}): Hono<{ Variables: AdapterVariables }> {
  const database = dependencies.database ?? pool;
  const store = dependencies.store ?? new MysqlRtsStore(database);
  const domain = new RtsDomain({ store });
  const ruleBot = new DeterministicRuleBot();
  const lifecycle = new RtsLifecycleService(database);
  const token = dependencies.token ?? process.env.RTS_RUNTIME_TOKEN ?? "";
  const serverId = dependencies.serverId ?? process.env.RTS_SERVER_ID ?? "realm-01";
  const route = new Hono<{ Variables: AdapterVariables }>();
  const commanderPolicies = new Map<string, CommanderPolicy>();

  const soulPolicy = async (actorId: string): Promise<CommanderPolicy> => {
    const cached = commanderPolicies.get(actorId);
    if (cached) return cached;
    const soulId = Number(actorId.match(/^soul:(\d+)$/)?.[1] ?? 0);
    if (!soulId) return ruleBot;
    const [rows] = await database().execute<SoulIdentityRow[]>(
      "SELECT id, name, persona_json, primary_goal FROM soul WHERE id = ? LIMIT 1",
      [soulId],
    );
    const soul = rows[0];
    if (!soul) return ruleBot;
    const persona = typeof soul.persona_json === "string"
      ? soul.persona_json
      : JSON.stringify(soul.persona_json);
    const source = new SoulStrategyPreferenceSource({
      identity: {
        soulId: Number(soul.id), name: soul.name, persona,
        goal: soul.primary_goal ?? undefined,
      },
      store: new MysqlAiPlanStore(database),
    });
    const policy = new SoulAgentCommanderPolicy(source, ruleBot, ruleBot);
    commanderPolicies.set(actorId, policy);
    return policy;
  };

  const assignSoulCommander = async (
    matchId: string,
    requestedSoulId: number | undefined,
    seed: number,
  ): Promise<void> => {
    const query = requestedSoulId
      ? "SELECT id, name, persona_json, primary_goal FROM soul WHERE id = ? AND is_playerbot = 1 LIMIT 1"
      : `SELECT id, name, persona_json, primary_goal FROM soul WHERE is_playerbot = 1
         ORDER BY MOD(id + ?, 2147483647), id LIMIT 1`;
    const [rows] = await database().execute<SoulIdentityRow[]>(query, [requestedSoulId ?? seed]);
    const soul = rows[0];
    if (!soul) return;
    await store.transact(matchId, null, ({ state }) => {
      const existing = Object.values(state.participants)
        .find((participant) => participant.teamId === "team_b");
      if (!existing || existing.commanderType === "soul_agent") return { value: undefined };
      delete state.participants[existing.actorId];
      const actorId = `soul:${soul.id}`;
      state.participants[actorId] = {
        ...existing, actorId, commanderType: "soul_agent", soulId: Number(soul.id),
      };
      state.stateVersion += 1;
      state.nextEventSequence += 1;
      const event = {
        sequence: state.nextEventSequence,
        type: "soul_commander_assigned",
        atMs: Date.now(),
        actorId,
        entityId: null,
        payload: { soul_id: Number(soul.id), team_id: "team_b" },
      };
      return { value: undefined, state, events: [event] };
    });
  };

  route.use("*", async (c, next) => {
    const requestId = c.req.header("x-request-id") ?? crypto.randomUUID();
    c.set("requestId", requestId);
    c.header("x-request-id", requestId);
    const supplied = c.req.header("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
    if (!token || !sameToken(supplied, token)) {
      return c.json({ request_id: requestId, error: "unauthorized", message: "valid runtime token required" }, 401);
    }
    await next();
  });

  route.post("/solo", async (c) => {
    const body = Solo.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ request_id: c.get("requestId"), error: "invalid_target", message: "invalid solo request" }, 400);
    const value = body.data;
    const matchSeed = value.seed ?? seedFromUuid(value.command_id);
    await domain.createMatch({
      matchId: value.command_id, actorId: value.actor_id, mode: "solo",
      arenaId: value.arena_id, difficulty: value.difficulty,
      seed: matchSeed,
    });
    await assignSoulCommander(value.command_id, value.soul_id, matchSeed);
    await lifecycle.provision({
      matchId: value.command_id, epoch: 1, arenaId: value.arena_id,
      arenaRevision: "arena-v1", serverId, origins: [origin(value.origin)],
    });
    const state = await prepare(store, value.command_id);
    return c.json({
      request_id: c.get("requestId"), match_id: state.matchId, epoch: state.epoch,
      state_version: state.stateVersion, status: state.status,
      message_type: "WELCOME", payload: addonSnapshotPayload(state, value.actor_id),
    }, 201);
  });

  route.post("/challenge", async (c) => {
    const body = Challenge.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ request_id: c.get("requestId"), error: "invalid_target", message: "invalid challenge request" }, 400);
    const value = body.data;
    await domain.createMatch({
      matchId: value.command_id, actorId: value.actor_id, opponentId: value.opponent_id,
      mode: "pvp", arenaId: value.arena_id, difficulty: value.difficulty,
      seed: value.seed ?? seedFromUuid(value.command_id),
    });
    const state = await store.transact(value.command_id, null, ({ state }) => {
      if (state.timeoutAtMs === null) {
        state.timeoutAtMs = Date.now() + 90_000;
        state.stateVersion += 1;
        state.nextEventSequence += 1;
        const event = {
          sequence: state.nextEventSequence, type: "challenge_created", atMs: Date.now(),
          actorId: value.actor_id, entityId: null,
          payload: { opponent_id: value.opponent_id, expires_at_ms: state.timeoutAtMs },
        };
        return { value: state, state, events: [event] };
      }
      return { value: state };
    });
    return c.json({
      request_id: c.get("requestId"), match_id: state.matchId, epoch: state.epoch,
      state_version: state.stateVersion, status: state.status,
    }, 201);
  });

  route.post("/pending", async (c) => {
    const body = z.object({ actor_id: Actor }).strict().safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ request_id: c.get("requestId"), error: "invalid_target", message: "invalid pending request" }, 400);
    const [rows] = await database().execute<Array<import("mysql2/promise").RowDataPacket & {
      id: string; epoch: number; state_version: number; timeout_ms: number | null; state_json: string | SimulationState;
    }>>(
      `SELECT m.id, m.epoch, m.state_version,
         CAST(UNIX_TIMESTAMP(m.timeout_at) * 1000 AS UNSIGNED) AS timeout_ms,
         s.state_json
       FROM rts_v2_match m
       JOIN rts_v2_participant p ON p.match_id = m.id
       JOIN rts_v2_snapshot s ON s.match_id = m.id AND s.epoch = m.epoch AND s.state_version = m.state_version
       WHERE p.actor_id = ? AND p.team_id = 'team_b' AND m.status = 'pending'
       ORDER BY m.created_at DESC LIMIT 1`,
      [body.data.actor_id],
    );
    const row = rows[0];
    if (!row) return c.json({ request_id: c.get("requestId"), pending: null });
    if (row.timeout_ms !== null && Number(row.timeout_ms) <= Date.now()) {
      await lifecycle.finish({
        matchId: row.id, epoch: Number(row.epoch), serverId: "challenge-expiry",
        terminalStatus: "expired", reason: "challenge_expired",
      });
      return c.json({ request_id: c.get("requestId"), pending: null });
    }
    const state = typeof row.state_json === "string" ? JSON.parse(row.state_json) as SimulationState : row.state_json;
    const challenger = Object.values(state.participants).find((participant) => participant.teamId === "team_a");
    return c.json({
      request_id: c.get("requestId"), pending: {
        match_id: row.id, epoch: Number(row.epoch), state_version: Number(row.state_version),
        challenger_id: challenger?.actorId ?? null, expires_at_ms: row.timeout_ms === null ? null : Number(row.timeout_ms),
      },
    });
  });

  route.post("/challenge/accept", async (c) => {
    const body = ChallengeResolution.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ request_id: c.get("requestId"), error: "invalid_target", message: "invalid challenge acceptance" }, 400);
    const value = body.data;
    const accepted = await domain.acceptChallenge(value.match_id, value.command_id, value.actor_id, value.epoch, value.expected_version);
    if (accepted.status !== "accepted") return c.json({ request_id: c.get("requestId"), ...accepted }, 409);
    const stateBeforeLease = await domain.snapshot(value.match_id);
    if (!stateBeforeLease) return c.json({ request_id: c.get("requestId"), error: "match_not_found" }, 404);
    await lifecycle.provision({
      matchId: value.match_id, epoch: value.epoch, arenaId: stateBeforeLease.arenaId,
      arenaRevision: stateBeforeLease.arenaRevision, serverId,
      origins: value.origins.map(origin),
    });
    const state = await domain.snapshot(value.match_id);
    if (!state) return c.json({ request_id: c.get("requestId"), error: "match_not_found" }, 404);
    return c.json({
      request_id: c.get("requestId"), match_id: state.matchId, epoch: state.epoch,
      state_version: state.stateVersion, status: state.status,
      message_type: "WELCOME", payload: addonSnapshotPayload(state, value.actor_id),
    });
  });

  route.post("/challenge/decline", async (c) => {
    const body = ChallengeResolution.omit({ origins: true }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ request_id: c.get("requestId"), error: "invalid_target", message: "invalid challenge decline" }, 400);
    const value = body.data;
    const result = await domain.declineChallenge(value.match_id, value.command_id, value.actor_id, value.epoch, value.expected_version);
    return c.json({ request_id: c.get("requestId"), ...result }, result.status === "accepted" ? 200 : 409);
  });

  route.post("/activate", async (c) => {
    const body = Identity.extend({ epoch: z.number().int().positive() }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ request_id: c.get("requestId"), error: "invalid_target", message: "invalid activation" }, 400);
    try {
      await lifecycle.activate(body.data.match_id, body.data.epoch, serverId);
      const state = await domain.snapshot(body.data.match_id);
      if (!state) return c.json({ request_id: c.get("requestId"), error: "match_not_found" }, 404);
      return c.json({
        request_id: c.get("requestId"), match_id: state.matchId, epoch: state.epoch,
        state_version: state.stateVersion, status: state.status,
        message_type: "SNAPSHOT", payload: addonSnapshotPayload(state, body.data.actor_id),
        actor_result: state.participants[body.data.actor_id]?.result ?? null,
        finish_reason: state.finishReason,
      });
    } catch (error) {
      if (error instanceof LifecycleError) return c.json({ request_id: c.get("requestId"), error: error.code, message: error.message }, 409);
      throw error;
    }
  });

  route.post("/command", async (c) => {
    const body = Command.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ request_id: c.get("requestId"), error: "invalid_target", message: "invalid command" }, 400);
    const startedAt = performance.now();
    const value = body.data;
    const envelope: RtsCommandEnvelope = {
      command_id: value.command_id, actor_id: value.actor_id, epoch: value.epoch,
      expected_version: value.expected_version, intent: value.intent as RtsIntent,
    };
    const result = await domain.executeCommand(value.match_id, envelope);
    const state = await domain.snapshot(value.match_id);
    const payload = result.status === "accepted"
      ? pairs({ status: "accepted", message: "Command accepted", state_version: result.committed_version })
      : pairs({ status: "rejected", reason: result.message, error: result.error, state_version: result.committed_version });
    await recordAdapterMetric(
      database,
      "command_ack_ms",
      Math.max(0, performance.now() - startedAt),
      value.match_id,
      value.epoch,
      { status: result.status, intent: value.intent.type },
    );
    return c.json({
      request_id: c.get("requestId"), ...result, message_type: "COMMAND_ACK", payload,
      snapshot_payload: state ? addonSnapshotPayload(state, value.actor_id) : null,
    }, result.status === "accepted" ? 200 : result.error === "stale_version" ? 409 : 400);
  });

  route.post("/snapshot", async (c) => {
    const body = Identity.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ request_id: c.get("requestId"), error: "invalid_target", message: "invalid snapshot request" }, 400);
    const state = await domain.snapshot(body.data.match_id);
    if (!state) return c.json({ request_id: c.get("requestId"), error: "match_not_found" }, 404);
    return c.json({
      request_id: c.get("requestId"), match_id: state.matchId, epoch: state.epoch,
      state_version: state.stateVersion, status: state.status,
      message_type: "SNAPSHOT", payload: addonSnapshotPayload(state, body.data.actor_id),
      actor_result: state.participants[body.data.actor_id]?.result ?? null,
      finish_reason: state.finishReason,
    });
  });

  route.post("/tick", async (c) => {
    const body = Identity.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ request_id: c.get("requestId"), error: "invalid_target", message: "invalid tick request" }, 400);
    const startedAt = performance.now();
    let state = await domain.snapshot(body.data.match_id);
    if (!state) return c.json({ request_id: c.get("requestId"), error: "match_not_found" }, 404);
    if (state.status === "active") {
      const automated = Object.values(state.participants)
        .filter((participant) => participant.commanderType !== "human")
        .sort((a, b) => a.actorId.localeCompare(b.actorId));
      for (const participant of automated) {
        // Soul-agent preference planning is asynchronous and cached by its
        // policy source; the rule bot is the immediate tactical fallback and
        // remains the safe default for unconfigured soul participants.
        const policy = participant.commanderType === "soul_agent"
          ? await soulPolicy(participant.actorId)
          : ruleBot;
        await runCommanderTurn(domain, policy, state.matchId, participant.actorId);
      }
      state = await domain.snapshot(body.data.match_id) ?? state;
    }
    await recordAdapterMetric(
      database,
      "adapter_tick_ms",
      Math.max(0, performance.now() - startedAt),
      state.matchId,
      state.epoch,
      { status: state.status },
    );
    return c.json({
      request_id: c.get("requestId"), match_id: state.matchId, epoch: state.epoch,
      state_version: state.stateVersion, status: state.status,
      message_type: state.status === "completed" ? "MATCH_END" : "DELTA",
      payload: state.status === "completed"
        ? pairs({ result: state.participants[body.data.actor_id]?.result ?? "completed", reason: state.finishReason ?? "match_complete" })
        : addonSnapshotPayload(state, body.data.actor_id),
      snapshot_payload: addonSnapshotPayload(state, body.data.actor_id),
      actor_result: state.participants[body.data.actor_id]?.result ?? null,
      finish_reason: state.finishReason,
    });
  });

  route.post("/finish", async (c) => {
    const body = Identity.extend({
      epoch: z.number().int().positive(),
      reason: z.string().min(1).max(128),
      terminal_status: z.enum(["completed", "expired", "aborted"]).default("completed"),
    }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ request_id: c.get("requestId"), error: "invalid_target", message: "invalid finish request" }, 400);
    try {
      const result = await lifecycle.finish({
        matchId: body.data.match_id, epoch: body.data.epoch, serverId,
        terminalStatus: body.data.terminal_status, reason: body.data.reason,
      });
      const restorePayload = result.restore.map((item) => [
        item.actorId, item.map, item.x, item.y, item.z, item.orientation, item.scale,
      ].map(percent).join("~")).join(",");
      return c.json({ request_id: c.get("requestId"), ...result, restore_payload: restorePayload });
    } catch (error) {
      if (error instanceof LifecycleError) return c.json({ request_id: c.get("requestId"), error: error.code, message: error.message }, 409);
      throw error;
    }
  });

  route.post("/active", async (c) => {
    const body = z.object({ actor_id: Actor }).strict().safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ request_id: c.get("requestId"), error: "invalid_target", message: "invalid active-match request" }, 400);
    await lifecycle.recoverExpiredLeases(serverId);
    const [rows] = await database().execute<Array<import("mysql2/promise").RowDataPacket & {
      id: string; epoch: number; arena_id: number; arena_revision: string; status: SimulationState["status"];
      connection_state: string; left_at_ms: number | null;
    }>>(
      `SELECT m.id, m.epoch, m.arena_id, m.arena_revision, m.status,
         p.connection_state,
         CAST(UNIX_TIMESTAMP(p.left_at) * 1000 AS UNSIGNED) AS left_at_ms
       FROM rts_v2_match m JOIN rts_v2_participant p ON p.match_id = m.id
       WHERE p.actor_id = ? AND m.status IN ('provisioning','active','recovering','finishing')
       ORDER BY m.created_at DESC LIMIT 1`,
      [body.data.actor_id],
    );
    const row = rows[0];
    if (!row) return c.json({ request_id: c.get("requestId"), active: null });
    const leftAtMs = row.left_at_ms === null ? null : Number(row.left_at_ms);
    if (row.connection_state === "disconnected" && leftAtMs !== null &&
        leftAtMs + RTS_RECONNECT_GRACE_MS <= Date.now()) {
      await lifecycle.finish({
        matchId: row.id, epoch: Number(row.epoch), serverId,
        terminalStatus: "aborted", reason: "reconnect_timeout",
      });
      return c.json({
        request_id: c.get("requestId"), active: null,
        reconnect_expired: true, match_id: row.id, epoch: Number(row.epoch),
      });
    }
    if (row.status === "recovering") {
      const [origins] = await database().execute<Array<import("mysql2/promise").RowDataPacket & {
        actor_id: string; original_map: number; original_x: number; original_y: number;
        original_z: number; original_o: number; original_scale: number;
      }>>(
        `SELECT actor_id, original_map, original_x, original_y, original_z, original_o, original_scale
         FROM rts_v2_participant WHERE match_id = ? AND original_map IS NOT NULL`,
        [row.id],
      );
      await lifecycle.provision({
        matchId: row.id, epoch: Number(row.epoch), arenaId: Number(row.arena_id),
        arenaRevision: row.arena_revision, serverId,
        origins: origins.map((item) => ({
          actorId: item.actor_id, map: Number(item.original_map), x: Number(item.original_x),
          y: Number(item.original_y), z: Number(item.original_z),
          orientation: Number(item.original_o), scale: Number(item.original_scale),
        })),
      });
      await lifecycle.activate(row.id, Number(row.epoch), serverId);
    }
    await lifecycle.markConnection(row.id, Number(row.epoch), body.data.actor_id, "connected");
    const state = await domain.snapshot(row.id);
    if (!state) return c.json({ request_id: c.get("requestId"), active: null });
    return c.json({
      request_id: c.get("requestId"), active: true,
      match_id: state.matchId, epoch: state.epoch, state_version: state.stateVersion,
      status: state.status, message_type: "SNAPSHOT",
      payload: addonSnapshotPayload(state, body.data.actor_id),
      actor_result: state.participants[body.data.actor_id]?.result ?? null,
      finish_reason: state.finishReason,
    });
  });

  route.post("/connection", async (c) => {
    const body = Connection.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ request_id: c.get("requestId"), error: "invalid_target", message: "invalid connection update" }, 400);
    try {
      const result = await lifecycle.markConnection(
        body.data.match_id,
        body.data.epoch,
        body.data.actor_id,
        body.data.state,
      );
      return c.json({ request_id: c.get("requestId"), ...result });
    } catch (error) {
      if (error instanceof LifecycleError) {
        return c.json({ request_id: c.get("requestId"), error: error.code, message: error.message }, 409);
      }
      throw error;
    }
  });

  route.post("/restore", async (c) => {
    const body = z.object({ actor_id: Actor }).strict().safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ request_id: c.get("requestId"), error: "invalid_target", message: "invalid restore request" }, 400);
    const [rows] = await database().execute<Array<import("mysql2/promise").RowDataPacket & {
      match_id: string; actor_id: string; original_map: number; original_x: number; original_y: number;
      original_z: number; original_o: number; original_scale: number;
    }>>(
      `SELECT p.match_id, p.actor_id, p.original_map, p.original_x, p.original_y,
         p.original_z, p.original_o, p.original_scale
       FROM rts_v2_participant p JOIN rts_v2_match m ON m.id = p.match_id
       WHERE p.actor_id = ? AND p.connection_state = 'restore_pending'
         AND m.status IN ('completed','expired','aborted') AND p.original_map IS NOT NULL
       ORDER BY m.finished_at DESC LIMIT 1`,
      [body.data.actor_id],
    );
    const row = rows[0];
    if (!row) return c.json({ request_id: c.get("requestId"), restore: null });
    return c.json({
      request_id: c.get("requestId"), match_id: row.match_id,
      restore_payload: [row.actor_id, row.original_map, row.original_x, row.original_y,
        row.original_z, row.original_o, row.original_scale].map(percent).join("~"),
    });
  });

  route.post("/restore/ack", async (c) => {
    const body = z.object({ actor_id: Actor, match_id: Uuid }).strict().safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ request_id: c.get("requestId"), error: "invalid_target", message: "invalid restore acknowledgement" }, 400);
    const [result] = await database().execute<import("mysql2/promise").ResultSetHeader>(
      `UPDATE rts_v2_participant SET connection_state = 'restored'
       WHERE match_id = ? AND actor_id = ? AND connection_state = 'restore_pending'`,
      [body.data.match_id, body.data.actor_id],
    );
    return c.json({ request_id: c.get("requestId"), acknowledged: result.affectedRows === 1 });
  });

  return route;
}

export const rtsAdapterRoute = createRtsAdapterRoute();
