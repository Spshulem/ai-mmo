import { timingSafeEqual } from "node:crypto";
import { Hono } from "hono";
import type { Pool, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { z } from "zod";
import { pool } from "../db.ts";
import {
  LifecycleError,
  RTS_RECONNECT_GRACE_MS,
  RtsLifecycleService,
  type FinishMatchInput,
  type ParticipantOrigin,
} from "../rts/lifecycle.ts";
import {
  planReconciliation,
  type ExpectedNativeEntity,
  type RecoverableMatch,
  type ReportedNativeEntity,
} from "../rts/reconcile.ts";

const ServerId = z.string().min(1).max(128).regex(/^[A-Za-z0-9:_-]+$/);
const Uuid = z.string().uuid();
const MatchIdentity = z.object({ match_id: Uuid, epoch: z.number().int().positive() }).strict();
const Origin = z.object({
  actor_id: z.string().min(1).max(128),
  map: z.number().int().nonnegative(),
  x: z.number().finite(), y: z.number().finite(), z: z.number().finite(),
  orientation: z.number().finite(), scale: z.number().finite().positive().max(10),
}).strict();
const LeaseRequest = z.discriminatedUnion("operation", [
  MatchIdentity.extend({
    operation: z.literal("provision"),
    arena_id: z.number().int().min(1).max(3),
    arena_revision: z.string().min(1).max(32),
    origins: z.array(Origin).min(1).max(2),
    ttl_ms: z.number().int().min(5_000).max(60_000).optional(),
  }).strict(),
  MatchIdentity.extend({ operation: z.literal("activate") }).strict(),
  MatchIdentity.extend({
    operation: z.literal("heartbeat"),
    ttl_ms: z.number().int().min(5_000).max(60_000).optional(),
  }).strict(),
  MatchIdentity.extend({
    operation: z.literal("begin_finish"),
    reason: z.string().min(1).max(128),
  }).strict(),
  MatchIdentity.extend({
    operation: z.literal("finish"),
    terminal_status: z.enum(["completed", "expired", "aborted"]),
    reason: z.string().min(1).max(128),
    winner_team_id: z.enum(["team_a", "team_b"]).nullable().optional(),
  }).strict(),
]);

const RuntimeEventType = z.enum([
  "entity_spawned", "entity_despawned", "participant_teleported",
  "participant_restored", "command_applied", "command_rejected",
  "heartbeat", "runtime_error",
]);
const RuntimeEvent = MatchIdentity.extend({
  event_id: Uuid,
  sequence: z.number().int().positive(),
  type: RuntimeEventType,
  entity_id: z.string().min(1).max(128).nullable().optional(),
  native_guid: z.string().regex(/^\d+$/).max(20).nullable().optional(),
  observed_at_ms: z.number().int().nonnegative(),
  payload: z.record(z.string(), z.unknown()).default({}),
}).strict();
const EventBatch = z.object({
  events: z.array(RuntimeEvent).min(1).max(100),
  acknowledge_through: z.number().int().nonnegative().optional(),
}).strict();
const ReportedEntity = z.object({
  native_guid: z.string().regex(/^\d+$/).max(20),
  match_id: Uuid,
  epoch: z.number().int().positive(),
  entity_id: z.string().min(1).max(128),
}).strict();
const ReconcileRequest = z.object({ entities: z.array(ReportedEntity).max(1_000) }).strict();

function percent(value: unknown): string {
  return encodeURIComponent(String(value ?? "")).replace(/[!'()*]/g, (char) =>
    `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
}

export function runtimeActionPayload(actions: ReturnType<typeof planReconciliation>["actions"]): string {
  return actions.map((action) => {
    const fields = [
      action.type,
      action.matchId,
      action.epoch,
      "entityId" in action ? action.entityId : "",
      "nativeGuid" in action ? action.nativeGuid : "",
      "blueprintId" in action ? action.blueprintId : "",
      "teamId" in action ? action.teamId : "",
      "reason" in action ? action.reason : "",
    ];
    return fields.map(percent).join("~");
  }).join(",");
}

interface MatchRow extends RowDataPacket {
  id: string;
  epoch: number;
  status: RecoverableMatch["status"];
  cleanup_state: string;
}

interface EntityRow extends RowDataPacket {
  id: string;
  match_id: string;
  epoch: number;
  native_guid: string | number | null;
  blueprint_id: string;
  team_id: string | null;
  entity_state: ExpectedNativeEntity["state"];
}

interface ReconnectTimeoutRow extends RowDataPacket {
  id: string;
  epoch: number;
}

interface CommandRow extends RowDataPacket {
  sequence: number;
  command_id: string;
  match_id: string;
  epoch: number;
  action_type: string;
  payload_json: string | unknown;
}

function parseJson(value: string | unknown): unknown {
  return typeof value === "string" ? JSON.parse(value) : value;
}

function safeTokenEqual(actual: string, expected: string): boolean {
  const left = Buffer.from(actual);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}

function runtimeToken(): string {
  return process.env.RTS_RUNTIME_TOKEN ?? "";
}

function lifecycleStatus(error: LifecycleError): 404 | 409 | 503 {
  if (error.code === "match_not_found") return 404;
  if (error.code === "arena_unavailable") return 503;
  return 409;
}

function origin(input: z.infer<typeof Origin>): ParticipantOrigin {
  return {
    actorId: input.actor_id, map: input.map, x: input.x, y: input.y, z: input.z,
    orientation: input.orientation, scale: input.scale,
  };
}

export interface RtsRuntimeDependencies {
  database?: () => Pool;
  lifecycle?: RtsLifecycleService;
}

type RuntimeVariables = { requestId: string };

export function createRtsRuntimeRoute(dependencies: RtsRuntimeDependencies = {}): Hono<{ Variables: RuntimeVariables }> {
  const database = dependencies.database ?? pool;
  const lifecycle = dependencies.lifecycle ?? new RtsLifecycleService(database);
  const route = new Hono<{ Variables: RuntimeVariables }>();

  route.use("/:serverId/*", async (c, next) => {
    const requestId = c.req.header("x-request-id") ?? crypto.randomUUID();
    c.set("requestId", requestId);
    c.header("x-request-id", requestId);
    const parsedServer = ServerId.safeParse(c.req.param("serverId"));
    if (!parsedServer.success) return c.json({ request_id: requestId, error: "unauthorized", message: "invalid runtime identity" }, 401);
    const expected = runtimeToken();
    const supplied = c.req.header("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
    if (!expected || !safeTokenEqual(supplied, expected)) {
      return c.json({ request_id: requestId, error: "unauthorized", message: "valid runtime token required" }, 401);
    }
    await next();
  });

  route.post("/:serverId/lease", async (c) => {
    const body = LeaseRequest.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ request_id: c.get("requestId"), error: "invalid_target", message: "invalid runtime lease request" }, 400);
    const serverId = c.req.param("serverId");
    try {
      let result;
      if (body.data.operation === "provision") {
        result = await lifecycle.provision({
          matchId: body.data.match_id, epoch: body.data.epoch,
          arenaId: body.data.arena_id, arenaRevision: body.data.arena_revision,
          serverId, origins: body.data.origins.map(origin), leaseTtlMs: body.data.ttl_ms,
        });
      } else if (body.data.operation === "activate") {
        result = await lifecycle.activate(body.data.match_id, body.data.epoch, serverId);
      } else if (body.data.operation === "heartbeat") {
        result = await lifecycle.heartbeat(body.data.match_id, body.data.epoch, serverId, body.data.ttl_ms);
      } else if (body.data.operation === "begin_finish") {
        result = await lifecycle.beginFinish(body.data.match_id, body.data.epoch, serverId, body.data.reason);
      } else {
        const input: FinishMatchInput = {
          matchId: body.data.match_id, epoch: body.data.epoch, serverId,
          terminalStatus: body.data.terminal_status, reason: body.data.reason,
          winnerTeamId: body.data.winner_team_id,
        };
        result = await lifecycle.finish(input);
      }
      await database().execute(
        `INSERT INTO rts_v2_runtime_server (server_id, last_heartbeat_at)
         VALUES (?, ?) ON DUPLICATE KEY UPDATE last_heartbeat_at = VALUES(last_heartbeat_at)`,
        [serverId, new Date()],
      );
      return c.json({ request_id: c.get("requestId"), ...result });
    } catch (error) {
      if (error instanceof LifecycleError) {
        return c.json({ request_id: c.get("requestId"), error: error.code, message: error.message }, lifecycleStatus(error));
      }
      throw error;
    }
  });

  route.post("/:serverId/events:batch", async (c) => {
    const body = EventBatch.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ request_id: c.get("requestId"), error: "invalid_target", message: "invalid runtime event batch" }, 400);
    const serverId = c.req.param("serverId");
    const connection = await database().getConnection();
    let accepted = 0;
    let duplicates = 0;
    try {
      await connection.beginTransaction();
      for (const event of body.data.events) {
        const [result] = await connection.execute<ResultSetHeader>(
          `INSERT IGNORE INTO rts_v2_runtime_event
            (server_id, event_id, match_id, epoch, runtime_sequence, event_type,
             entity_id, native_guid, payload_json, observed_at_ms)
           SELECT ?, ?, id, ?, ?, ?, ?, ?, ?, ? FROM rts_v2_match
           WHERE id = ? AND epoch = ?`,
          [serverId, event.event_id, event.epoch, event.sequence, event.type,
            event.entity_id ?? null, event.native_guid ?? null, JSON.stringify(event.payload),
            event.observed_at_ms, event.match_id, event.epoch],
        );
        if (result.affectedRows === 1) accepted += 1;
        else duplicates += 1;
        if (result.affectedRows === 1 && event.type === "entity_spawned" && event.entity_id && event.native_guid) {
          await connection.execute(
            `UPDATE rts_v2_entity SET native_guid = ?, spawn_revision = spawn_revision + 1
             WHERE id = ? AND match_id = ? AND epoch = ? AND native_guid IS NULL`,
            [event.native_guid, event.entity_id, event.match_id, event.epoch],
          );
        }
        if (result.affectedRows === 1 && event.type === "entity_despawned" && event.entity_id) {
          await connection.execute(
            `UPDATE rts_v2_entity SET native_guid = NULL
             WHERE id = ? AND match_id = ? AND epoch = ? AND native_guid = ?`,
            [event.entity_id, event.match_id, event.epoch, event.native_guid ?? "0"],
          );
        }
        if (result.affectedRows === 1 && event.type === "heartbeat") {
          const metrics: Array<[string, unknown, string]> = [
            ["world_tick_dispatch_ms", event.payload.world_tick_dispatch_ms, "ms"],
            ["http_inflight", event.payload.http_inflight, "count"],
          ];
          for (const [name, rawValue, unit] of metrics) {
            const value = Number(rawValue);
            if (!Number.isFinite(value) || value < 0) continue;
            await connection.execute(
              `INSERT INTO rts_v2_metric_sample
                (metric_name, match_id, epoch, value_double, unit, labels_json, observed_at)
               VALUES (?, ?, ?, ?, ?, ?, ?)`,
              [name, event.match_id, event.epoch, value, unit,
                JSON.stringify({ server_id: serverId }), new Date(event.observed_at_ms)],
            );
          }
        }
      }
      if (body.data.acknowledge_through !== undefined) {
        await connection.execute(
          `UPDATE rts_v2_runtime_command SET acknowledged_at = COALESCE(acknowledged_at, ?)
           WHERE server_id = ? AND sequence <= ?`,
          [new Date(), serverId, body.data.acknowledge_through],
        );
      }
      await connection.execute(
        `INSERT INTO rts_v2_runtime_server (server_id, last_heartbeat_at)
         VALUES (?, ?) ON DUPLICATE KEY UPDATE last_heartbeat_at = VALUES(last_heartbeat_at)`,
        [serverId, new Date()],
      );
      await connection.commit();
      return c.json({ request_id: c.get("requestId"), accepted, duplicates });
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  });

  route.post("/:serverId/reconcile", async (c) => {
    const body = ReconcileRequest.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ request_id: c.get("requestId"), error: "invalid_target", message: "invalid reconcile report" }, 400);
    const serverId = c.req.param("serverId");
    const now = new Date();
    const recovered = await lifecycle.recoverExpiredLeases(serverId);
    const reconnectCutoff = new Date(now.getTime() - RTS_RECONNECT_GRACE_MS);
    const [timeoutRows] = await database().execute<ReconnectTimeoutRow[]>(
      `SELECT DISTINCT m.id, m.epoch, m.created_at
       FROM rts_v2_match m
       JOIN rts_v2_participant p ON p.match_id = m.id
       WHERE m.status IN ('provisioning','active','finishing','recovering')
         AND p.connection_state = 'disconnected' AND p.left_at IS NOT NULL AND p.left_at <= ?
         AND (m.lease_owner IS NULL OR m.lease_owner = ? OR m.lease_expires_at <= ?)
       ORDER BY m.created_at ASC`,
      [reconnectCutoff, serverId, now],
    );
    const reconnectTimeouts: Array<{ matchId: string; epoch: number }> = [];
    for (const row of timeoutRows) {
      try {
        await lifecycle.finish({
          matchId: row.id, epoch: Number(row.epoch), serverId,
          terminalStatus: "aborted", reason: "reconnect_timeout",
        });
        reconnectTimeouts.push({ matchId: row.id, epoch: Number(row.epoch) });
      } catch (error) {
        if (!(error instanceof LifecycleError)) throw error;
      }
    }
    const [matchRows] = await database().execute<MatchRow[]>(
      `SELECT id, epoch, status, cleanup_state FROM rts_v2_match
       WHERE status IN ('pending','provisioning','active','finishing','recovering','completed','expired','aborted')
         AND (finished_at IS NULL OR finished_at >= DATE_SUB(?, INTERVAL 10 MINUTE))
         AND (status IN ('completed','expired','aborted') OR lease_owner = ? OR
              lease_owner IS NULL OR lease_expires_at <= ?)`,
      [now, serverId, now],
    );
    const [entityRows] = await database().execute<EntityRow[]>(
      `SELECT id, match_id, epoch, native_guid, blueprint_id, team_id, entity_state
       FROM rts_v2_entity WHERE entity_state IN ('constructing','active','dead','depleted')`,
    );
    const matches: RecoverableMatch[] = matchRows.map((row) => ({
      matchId: row.id, epoch: Number(row.epoch), status: row.status, cleanupState: row.cleanup_state,
    }));
    const scopedMatches = new Set(matches.map((match) => `${match.matchId}:${match.epoch}`));
    const expected: ExpectedNativeEntity[] = entityRows.filter((row) =>
      scopedMatches.has(`${row.match_id}:${Number(row.epoch)}`)).map((row) => ({
      entityId: row.id, matchId: row.match_id, epoch: Number(row.epoch),
      nativeGuid: row.native_guid === null ? null : String(row.native_guid),
      blueprintId: row.blueprint_id, teamId: row.team_id, state: row.entity_state,
    }));
    const reported: ReportedNativeEntity[] = body.data.entities.map((entity) => ({
      nativeGuid: entity.native_guid, matchId: entity.match_id, epoch: entity.epoch, entityId: entity.entity_id,
    }));
    const plan = planReconciliation(matches, expected, reported);
    const connection = await database().getConnection();
    try {
      await connection.beginTransaction();
      for (const action of plan.actions) {
        if (action.type === "bind_entity") {
          await connection.execute(
            `UPDATE rts_v2_entity SET native_guid = ?
             WHERE id = ? AND match_id = ? AND epoch = ? AND native_guid IS NULL`,
            [action.nativeGuid, action.entityId, action.matchId, action.epoch],
          );
        } else if (action.type === "spawn_entity") {
          // A missing report means any previously persisted GUID belonged to
          // the pre-restart native object. Clear it before the replacement's
          // entity_spawned event binds the new GUID.
          await connection.execute(
            `UPDATE rts_v2_entity SET native_guid = NULL
             WHERE id = ? AND match_id = ? AND epoch = ?`,
            [action.entityId, action.matchId, action.epoch],
          );
        }
      }
      await connection.execute(
        `INSERT INTO rts_v2_runtime_server (server_id, last_reconcile_at, last_heartbeat_at)
         VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE
           last_reconcile_at = VALUES(last_reconcile_at), last_heartbeat_at = VALUES(last_heartbeat_at)`,
        [serverId, now, now],
      );
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
    return c.json({
      request_id: c.get("requestId"), recovered, reconnect_timeouts: reconnectTimeouts, ...plan,
      action_payload: runtimeActionPayload(plan.actions),
    });
  });

  route.get("/:serverId/commands", async (c) => {
    const serverId = c.req.param("serverId");
    const after = Number(c.req.query("after_sequence") ?? "0");
    if (!Number.isSafeInteger(after) || after < 0) {
      return c.json({ request_id: c.get("requestId"), error: "invalid_target", message: "after_sequence must be non-negative" }, 400);
    }
    const [rows] = await database().execute<CommandRow[]>(
      `SELECT sequence, command_id, match_id, epoch, action_type, payload_json
       FROM rts_v2_runtime_command
       WHERE server_id = ? AND sequence > ? AND acknowledged_at IS NULL AND available_at <= ?
       ORDER BY sequence ASC LIMIT 100`,
      [serverId, after, new Date()],
    );
    if (rows.length > 0) {
      await database().execute(
        `UPDATE rts_v2_runtime_command SET delivered_at = COALESCE(delivered_at, ?)
         WHERE server_id = ? AND sequence > ? AND sequence <= ?`,
        [new Date(), serverId, after, rows[rows.length - 1].sequence],
      );
    }
    return c.json({
      request_id: c.get("requestId"),
      commands: rows.map((row) => ({
        sequence: Number(row.sequence), command_id: row.command_id, match_id: row.match_id,
        epoch: Number(row.epoch), action: row.action_type, payload: parseJson(row.payload_json),
      })),
    });
  });

  return route;
}

export const rtsRuntimeRoute = createRtsRuntimeRoute();
