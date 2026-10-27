import { createHash, randomUUID } from "node:crypto";
import type { Pool, PoolConnection, RowDataPacket } from "mysql2/promise";
import { z } from "zod";

const uuid = z.string().uuid();
const actor = z.number().int().positive().safe();
export const ActionInputSchema = z.object({
  intent_id: uuid, soul_id: actor, actor_generation: z.number().int().nonnegative().safe(),
  command: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("group.follow"), leader_soul_id: actor }).strict(),
    z.object({ kind: z.literal("group.invite"), target_soul_id: actor }).strict(),
    z.object({ kind: z.literal("goal.travel"), destination_id: z.number().int().positive().safe() }).strict(),
  ]),
  deadline_ms: z.number().int().positive().safe(),
}).strict();
export type ActionInput = z.infer<typeof ActionInputSchema>;
export type ActionState = "queued" | "dispatched" | "applied" | "rejected" | "indeterminate" | "expired" | "cancelled";
export const ReceiptSchema = z.object({
  receipt_id: uuid, action_id: uuid, worker_id: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
  fence: z.number().int().positive(), actor_generation: z.number().int().nonnegative().safe(),
  status: z.enum(["applied", "rejected", "indeterminate"]),
  evidence_id: z.string().regex(/^[a-zA-Z0-9_.:-]{1,128}$/),
}).strict();
type Receipt = z.infer<typeof ReceiptSchema>;
interface ActionRow extends RowDataPacket {
  action_id: string; payload_hash: string; payload_json: ActionInput | string;
  state: ActionState; fence: number; worker_id: string | null;
}
export class WorkConflict extends Error {}
export function payloadHash(value: unknown): string {
  const canonical = (v: unknown): unknown => Array.isArray(v) ? v.map(canonical)
    : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)).map(([k, val]) => [k, canonical(val)])) : v;
  return createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");
}
export function receiptTransition(current: { state: ActionState; fence: number; worker_id: string | null; actor_generation: number }, receipt: Receipt): ActionState {
  if (current.fence !== receipt.fence || current.worker_id !== receipt.worker_id || current.actor_generation !== receipt.actor_generation) throw new WorkConflict("stale receipt authority");
  if (current.state !== "dispatched" && current.state !== "indeterminate") throw new WorkConflict("action is not awaiting a receipt");
  return receipt.status;
}

export class ActionStore {
  constructor(private db: Pool, private clock = Date.now) {}
  private async transaction<T>(fn: (connection: PoolConnection) => Promise<T>): Promise<T> {
    const conn = await this.db.getConnection();
    try { await conn.beginTransaction(); const result = await fn(conn); await conn.commit(); return result; }
    catch (error) { await conn.rollback(); throw error; }
    finally { conn.release(); }
  }
  private async emit(conn: PoolConnection, actionId: string, kind: string, detail: unknown) {
    await conn.execute("INSERT INTO soul_work_outbox (action_id, kind, payload_json) VALUES (?, ?, CAST(? AS JSON))", [actionId, kind, JSON.stringify(detail)]);
  }
  async enqueue(raw: unknown, certifiedCapabilities: ReadonlySet<string>) {
    const input = ActionInputSchema.parse(raw), now = this.clock();
    if (!certifiedCapabilities.has(input.command.kind)) throw new WorkConflict("uncertified capability");
    const hash = payloadHash(input);
    return this.transaction(async conn => {
      const candidate = randomUUID();
      await conn.execute(`INSERT INTO soul_action (action_id,intent_id,soul_id,kind,payload_hash,payload_json,deadline_ms)
        VALUES (?,?,?,?,?,CAST(? AS JSON),?) ON DUPLICATE KEY UPDATE intent_id=intent_id`,
      [candidate, input.intent_id, input.soul_id, input.command.kind, hash, JSON.stringify(input), input.deadline_ms]);
      const [rows] = await conn.execute<ActionRow[]>("SELECT * FROM soul_action WHERE intent_id=? FOR UPDATE", [input.intent_id]);
      const row = rows[0];
      if (!row || row.payload_hash !== hash) throw new WorkConflict("intent reused with different terms");
      if (row.action_id === candidate) {
        // Validate only a new intent. An exact retry must return its durable
        // outcome even after its original deadline; invalid inserts roll back.
        if (input.deadline_ms <= now || input.deadline_ms > now + 3_600_000) throw new WorkConflict("invalid action deadline");
        await this.emit(conn, row.action_id, "action.queued", { soul_id: input.soul_id, kind: input.command.kind });
      }
      return { action_id: row.action_id, state: row.state };
    });
  }
  async lease(worker: string, limit = 16) {
    z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/).parse(worker);
    z.number().int().min(1).max(16).parse(limit);
    const now = this.clock();
    return this.transaction(async conn => {
      // A lost delivery is uncertain, never automatically redispatched.
      const [stale] = await conn.execute<ActionRow[]>("SELECT * FROM soul_action WHERE (state='dispatched' AND lease_until_ms<=?) OR (state='queued' AND deadline_ms<=?) ORDER BY action_id LIMIT 100 FOR UPDATE SKIP LOCKED", [now, now]);
      for (const row of stale) {
        const state = row.state === "queued" ? "expired" : "indeterminate";
        await conn.execute("UPDATE soul_action SET state=? WHERE action_id=?", [state, row.action_id]);
        await this.emit(conn, row.action_id, `action.${state}`, { state });
      }
      const [rows] = await conn.execute<ActionRow[]>(`SELECT * FROM soul_action WHERE state='queued' AND deadline_ms>? ORDER BY deadline_ms,action_id LIMIT ${limit} FOR UPDATE SKIP LOCKED`, [now]);
      for (const row of rows) {
        const input = ActionInputSchema.parse(typeof row.payload_json === "string" ? JSON.parse(row.payload_json) : row.payload_json);
        await conn.execute("UPDATE soul_action SET state='dispatched',worker_id=?,fence=fence+1,lease_until_ms=? WHERE action_id=?", [worker, Math.min(now + 30_000, input.deadline_ms), row.action_id]);
        await this.emit(conn, row.action_id, "action.dispatched", { fence: row.fence + 1 });
      }
      return rows.map(row => ({ action_id: row.action_id, fence: row.fence + 1,
        input: ActionInputSchema.parse(typeof row.payload_json === "string" ? JSON.parse(row.payload_json) : row.payload_json) }));
    });
  }
  async receipt(raw: unknown) {
    const receipt = ReceiptSchema.parse(raw), hash = payloadHash(receipt);
    return this.transaction(async conn => {
      const [rows] = await conn.execute<ActionRow[]>("SELECT * FROM soul_action WHERE action_id=? FOR UPDATE", [receipt.action_id]);
      const row = rows[0];
      if (!row) throw new WorkConflict("unknown action");
      const [prior] = await conn.execute<Array<RowDataPacket & { payload_hash: string }>>("SELECT payload_hash FROM soul_action_receipt WHERE receipt_id=?", [receipt.receipt_id]);
      if (prior[0]) {
        if (prior[0].payload_hash !== hash) throw new WorkConflict("receipt reused with different terms");
        return { state: row.state, duplicate: true };
      }
      const input = ActionInputSchema.parse(typeof row.payload_json === "string" ? JSON.parse(row.payload_json) : row.payload_json);
      const state = receiptTransition({ ...row, actor_generation: input.actor_generation }, receipt);
      await conn.execute("INSERT INTO soul_action_receipt (receipt_id,action_id,payload_hash,payload_json) VALUES (?,?,?,CAST(? AS JSON))", [receipt.receipt_id, receipt.action_id, hash, JSON.stringify(receipt)]);
      await conn.execute("UPDATE soul_action SET state=? WHERE action_id=?", [state, receipt.action_id]);
      await this.emit(conn, receipt.action_id, "action.receipt", { state, evidence_id: receipt.evidence_id });
      return { state, duplicate: false };
    });
  }
}
