import { timingSafeEqual } from "node:crypto";
import { Hono } from "hono";
import type { Pool, RowDataPacket } from "mysql2/promise";
import { z } from "zod";
import { pool } from "../db.ts";
import { LifecycleError, RtsLifecycleService } from "../rts/lifecycle.ts";

const Uuid = z.string().uuid();
const ServerId = z.string().min(1).max(128).regex(/^[A-Za-z0-9:_-]+$/);
const AbortBody = z.object({
  epoch: z.number().int().positive(),
  reason: z.string().min(1).max(128).default("operator_abort"),
}).strict();
const DrainBody = z.object({ draining: z.boolean() }).strict();

interface ListRow extends RowDataPacket {
  id: string;
  mode: string;
  status: string;
  state_version: number;
  epoch: number;
  arena_id: number;
  difficulty: string;
  lease_owner: string | null;
  lease_expires_at: Date | null;
  heartbeat_at: Date | null;
  cleanup_state: string;
  created_at: Date;
  started_at: Date | null;
  finished_at: Date | null;
  participant_count: number;
  live_entity_count: number;
}

interface MatchOwnerRow extends RowDataPacket {
  lease_owner: string | null;
  epoch: number;
}

interface MetricRow extends RowDataPacket {
  metric_name: string;
  value_double: number;
  unit: string;
}

function percentile(values: number[], quantile: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * quantile) - 1)] ?? null;
}

function safeEqual(actual: string, expected: string): boolean {
  const a = Buffer.from(actual);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function opsToken(): string {
  return process.env.RTS_OPS_TOKEN ?? "";
}

function iso(value: Date | null): string | null {
  return value ? value.toISOString() : null;
}

export interface RtsOpsDependencies {
  database?: () => Pool;
  lifecycle?: RtsLifecycleService;
}

type OpsVariables = { requestId: string };

export function createRtsOpsRoute(dependencies: RtsOpsDependencies = {}): Hono<{ Variables: OpsVariables }> {
  const database = dependencies.database ?? pool;
  const lifecycle = dependencies.lifecycle ?? new RtsLifecycleService(database);
  const route = new Hono<{ Variables: OpsVariables }>();

  route.use("*", async (c, next) => {
    const requestId = c.req.header("x-request-id") ?? crypto.randomUUID();
    c.set("requestId", requestId);
    c.header("x-request-id", requestId);
    const expected = opsToken();
    const supplied = c.req.header("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
    if (!expected || !safeEqual(supplied, expected)) {
      return c.json({ request_id: requestId, error: "unauthorized", message: "valid operator token required" }, 401);
    }
    await next();
  });

  route.get("/matches", async (c) => {
    const status = c.req.query("status");
    const allowed = new Set(["pending", "provisioning", "active", "finishing", "completed", "expired", "aborted", "recovering"]);
    if (status && !allowed.has(status)) {
      return c.json({ request_id: c.get("requestId"), error: "invalid_target", message: "unknown match status" }, 400);
    }
    const params: string[] = [];
    const where = status ? "WHERE m.status = ?" : "";
    if (status) params.push(status);
    const [rows] = await database().execute<ListRow[]>(
      `SELECT m.id, m.mode, m.status, m.state_version, m.epoch, m.arena_id,
         m.difficulty, m.lease_owner, m.lease_expires_at, m.heartbeat_at,
         m.cleanup_state, m.created_at, m.started_at, m.finished_at,
         COUNT(DISTINCT p.actor_id) AS participant_count,
         COUNT(DISTINCT CASE WHEN e.entity_state IN ('constructing','active') THEN e.id END) AS live_entity_count
       FROM rts_v2_match m
       LEFT JOIN rts_v2_participant p ON p.match_id = m.id
       LEFT JOIN rts_v2_entity e ON e.match_id = m.id AND e.epoch = m.epoch
       ${where}
       GROUP BY m.id ORDER BY m.created_at DESC LIMIT 100`,
      params,
    );
    return c.json({
      request_id: c.get("requestId"),
      matches: rows.map((row) => ({
        ...row,
        state_version: Number(row.state_version), epoch: Number(row.epoch),
        participant_count: Number(row.participant_count), live_entity_count: Number(row.live_entity_count ?? 0),
        lease_expires_at: iso(row.lease_expires_at), heartbeat_at: iso(row.heartbeat_at),
        created_at: iso(row.created_at), started_at: iso(row.started_at), finished_at: iso(row.finished_at),
      })),
    });
  });

  route.get("/matches/:id", async (c) => {
    const matchId = Uuid.safeParse(c.req.param("id"));
    if (!matchId.success) return c.json({ request_id: c.get("requestId"), error: "invalid_target", message: "invalid match ID" }, 400);
    const [matches] = await database().execute<Array<RowDataPacket>>(
      "SELECT * FROM rts_v2_match WHERE id = ?",
      [matchId.data],
    );
    if (!matches[0]) return c.json({ request_id: c.get("requestId"), error: "match_not_found", message: "match was not found" }, 404);
    const [participants] = await database().execute<Array<RowDataPacket>>(
      `SELECT actor_id, team_id, commander_type, soul_id, connection_state,
         last_sequence, original_map, original_x, original_y, original_z,
         original_o, original_scale, result
       FROM rts_v2_participant WHERE match_id = ? ORDER BY team_id, actor_id`,
      [matchId.data],
    );
    const [entities] = await database().execute<Array<RowDataPacket>>(
      `SELECT category, blueprint_id, entity_state, COUNT(*) AS count
       FROM rts_v2_entity WHERE match_id = ? GROUP BY category, blueprint_id, entity_state`,
      [matchId.data],
    );
    const [recentEvents] = await database().execute<Array<RowDataPacket>>(
      `SELECT sequence, event_type, actor_id, entity_id, occurred_at_ms, payload_json
       FROM rts_v2_event WHERE match_id = ? ORDER BY epoch DESC, sequence DESC LIMIT 50`,
      [matchId.data],
    );
    return c.json({
      request_id: c.get("requestId"), match: matches[0], participants,
      entity_summary: entities, recent_events: recentEvents,
    });
  });

  route.post("/matches/:id/abort", async (c) => {
    const matchId = Uuid.safeParse(c.req.param("id"));
    const body = AbortBody.safeParse(await c.req.json().catch(() => null));
    if (!matchId.success || !body.success) {
      return c.json({ request_id: c.get("requestId"), error: "invalid_target", message: "invalid abort request" }, 400);
    }
    const [rows] = await database().execute<MatchOwnerRow[]>(
      "SELECT lease_owner, epoch FROM rts_v2_match WHERE id = ?",
      [matchId.data],
    );
    if (!rows[0]) return c.json({ request_id: c.get("requestId"), error: "match_not_found", message: "match was not found" }, 404);
    if (Number(rows[0].epoch) !== body.data.epoch) {
      return c.json({ request_id: c.get("requestId"), error: "wrong_epoch", message: "stale match epoch" }, 409);
    }
    try {
      const result = await lifecycle.finish({
        matchId: matchId.data, epoch: body.data.epoch,
        serverId: rows[0].lease_owner ?? "operator",
        terminalStatus: "aborted", reason: body.data.reason,
      });
      return c.json({ request_id: c.get("requestId"), ...result });
    } catch (error) {
      if (error instanceof LifecycleError) {
        return c.json({ request_id: c.get("requestId"), error: error.code, message: error.message }, error.code === "match_not_found" ? 404 : 409);
      }
      throw error;
    }
  });

  route.post("/reconcile", async (c) => {
    const body = z.object({ server_id: ServerId }).strict().safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ request_id: c.get("requestId"), error: "invalid_target", message: "valid server_id required" }, 400);
    const recovered = await lifecycle.recoverExpiredLeases(body.data.server_id);
    return c.json({ request_id: c.get("requestId"), recovered });
  });

  route.post("/runtime/:serverId/drain", async (c) => {
    const serverId = ServerId.safeParse(c.req.param("serverId"));
    const body = DrainBody.safeParse(await c.req.json().catch(() => null));
    if (!serverId.success || !body.success) {
      return c.json({ request_id: c.get("requestId"), error: "invalid_target", message: "invalid drain request" }, 400);
    }
    await database().execute(
      `INSERT INTO rts_v2_runtime_server (server_id, draining)
       VALUES (?, ?) ON DUPLICATE KEY UPDATE draining = VALUES(draining)`,
      [serverId.data, body.data.draining],
    );
    return c.json({ request_id: c.get("requestId"), server_id: serverId.data, draining: body.data.draining });
  });

  route.get("/orphans", async (c) => {
    const [rows] = await database().execute<Array<RowDataPacket>>(
      `SELECT e.id AS entity_id, e.native_guid, e.match_id, e.epoch,
         m.epoch AS current_epoch, m.status, m.cleanup_state, m.lease_owner,
         m.lease_expires_at
       FROM rts_v2_entity e JOIN rts_v2_match m ON m.id = e.match_id
       WHERE e.native_guid IS NOT NULL AND
         (e.epoch <> m.epoch OR m.status IN ('completed','expired','aborted') OR
          (m.status IN ('provisioning','active','finishing','recovering') AND
           (m.lease_expires_at IS NULL OR m.lease_expires_at <= CURRENT_TIMESTAMP(3))))
       ORDER BY e.match_id, e.id LIMIT 1000`,
    );
    return c.json({ request_id: c.get("requestId"), orphan_count: rows.length, orphans: rows });
  });

  route.get("/metrics", async (c) => {
    const minutes = Number(c.req.query("minutes") ?? "60");
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1_440) {
      return c.json({ request_id: c.get("requestId"), error: "invalid_target", message: "minutes must be 1-1440" }, 400);
    }
    const cutoff = new Date(Date.now() - minutes * 60_000);
    const [samples] = await database().execute<MetricRow[]>(
      `SELECT metric_name, value_double, unit FROM rts_v2_metric_sample
       WHERE observed_at >= ? ORDER BY observed_at ASC LIMIT 100000`,
      [cutoff],
    );
    const [states] = await database().execute<Array<RowDataPacket & { status: string; count: number }>>(
      "SELECT status, COUNT(*) AS count FROM rts_v2_match GROUP BY status",
    );
    const [queue] = await database().execute<Array<RowDataPacket & { depth: number }>>(
      "SELECT COUNT(*) AS depth FROM rts_v2_runtime_command WHERE acknowledged_at IS NULL",
    );
    const [orphans] = await database().execute<Array<RowDataPacket & { count: number }>>(
      `SELECT COUNT(*) AS count FROM rts_v2_entity e JOIN rts_v2_match m ON m.id=e.match_id
       WHERE e.native_guid IS NOT NULL AND (e.epoch<>m.epoch OR m.status IN ('completed','expired','aborted') OR
         (m.status IN ('provisioning','active','finishing','recovering') AND
          (m.lease_expires_at IS NULL OR m.lease_expires_at<=CURRENT_TIMESTAMP(3))))`,
    );
    const grouped = new Map<string, { unit: string; values: number[] }>();
    for (const sample of samples) {
      const entry = grouped.get(sample.metric_name) ?? { unit: sample.unit, values: [] };
      entry.values.push(Number(sample.value_double));
      grouped.set(sample.metric_name, entry);
    }
    const metrics = Object.fromEntries([...grouped.entries()].map(([name, entry]) => [name, {
      unit: entry.unit,
      count: entry.values.length,
      max: entry.values.length ? Math.max(...entry.values) : null,
      p50: percentile(entry.values, 0.5),
      p95: percentile(entry.values, 0.95),
      p99: percentile(entry.values, 0.99),
    }]));
    const tickP99 = metrics["world_tick_dispatch_ms"]?.p99 ?? metrics["adapter_tick_ms"]?.p99 ?? null;
    const ackP95 = metrics["command_ack_ms"]?.p95 ?? null;
    const orphanCount = Number(orphans[0]?.count ?? 0);
    return c.json({
      request_id: c.get("requestId"), window_minutes: minutes,
      thresholds: { world_tick_dispatch_p99_ms: 10, command_ack_p95_ms: 250 },
      metrics,
      match_states: Object.fromEntries(states.map((row) => [row.status, Number(row.count)])),
      runtime_command_queue_depth: Number(queue[0]?.depth ?? 0),
      orphan_count: orphanCount,
      alerts: {
        world_tick_budget_exceeded: tickP99 !== null && tickP99 > 10,
        command_ack_budget_exceeded: ackP95 !== null && ackP95 > 250,
        orphan_growth: orphanCount > 0,
      },
    });
  });

  return route;
}

export const rtsOpsRoute = createRtsOpsRoute();
