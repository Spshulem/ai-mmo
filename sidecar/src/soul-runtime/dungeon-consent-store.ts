import type { Pool, PoolConnection, RowDataPacket } from "mysql2/promise";
import { recordSoulActivity } from "../activity.ts";
import { SoulLifeDecisionSchema, SoulLifeEventSchema, lifeDigest, type SoulLifeEvent } from "./continuous-life.ts";
import { DungeonObservationSchema } from "./dungeon-observation.ts";
import { validateDungeonConsentSet, type DungeonConsent } from "./dungeon-consent.ts";

// Internal claim only: no route, native permission or dispatcher is installed.
// An issued database lease is not a packet submission or gameplay receipt.
export interface DungeonRunClaim { boot_id: string; fresh_event_ids: readonly string[] }
export interface DungeonRunLease {
  run_constraint: string;
  execution_available: false;
  bindings: {
    lease_id: string; soul_id: number; activity_id: string; activity_version: number;
    character_guid: number; actor_generation: number; native_generation: number;
    expires_at_ms: number;
  }[];
}
export class DungeonClaimError extends Error {
  constructor() { super("dungeon_run_unavailable"); }
}
export interface DungeonDispatchCommit {
  dispatch_id: string;
  boot_id: string;
  run: DungeonRunLease;
  native_execution_observed: false;
}
const deny = (): never => { throw new DungeonClaimError(); };
const decode = (raw: unknown): any => typeof raw === "string" ? JSON.parse(raw) : raw;
function eventFrom(row: RowDataPacket): SoulLifeEvent {
  return SoulLifeEventSchema.parse({ event_id: row.event_id, soul_id: Number(row.actor_soul_id),
    source: { kind: row.source_kind, identity: row.source_identity, boot_id: row.source_boot_id },
    dedupe_key: row.dedupe_key, kind: row.event_kind, actor_soul_id: Number(row.actor_soul_id),
    actor_generation: Number(row.actor_generation), occurred_at_ms: Number(row.occurred_at_ms),
    observed_at_ms: Number(row.observed_at_ms), audience: row.audience, authority: row.authority,
    payload_version: Number(row.payload_version), payload: decode(row.payload_json) });
}

async function lockedSet(connection: PoolConnection, input: DungeonRunClaim, cohort: ReadonlySet<number>, forDispatch = false) {
  if (cohort.size !== 100 || [...cohort].some(id => !Number.isSafeInteger(id) || id <= 0) ||
      input.fresh_event_ids.length !== 5 || new Set(input.fresh_event_ids).size !== 5) deny();
  const [runtime] = await connection.execute<RowDataPacket[]>("SELECT boot_id FROM soul_native_runtime WHERE singleton=1 FOR SHARE");
  if (runtime[0]?.boot_id !== input.boot_id) deny();
  const fresh: SoulLifeEvent[] = [];
  for (const id of input.fresh_event_ids) {
    const [rows] = await connection.execute<RowDataPacket[]>("SELECT * FROM soul_life_event WHERE event_id=?", [id]);
    if (!rows[0]) deny();
    fresh.push(eventFrom(rows[0]!));
  }
  fresh.sort((a, b) => a.soul_id - b.soul_id);
  if (new Set(fresh.map(e => e.soul_id)).size !== 5 || fresh.some(e => !cohort.has(e.soul_id))) deny();
  // Same order as cancellation/appraisal. Acquire ALL life locks before plan
  // or lease locks so concurrent reversed rosters cannot partially claim.
  const activities: string[] = [];
  for (const event of fresh) {
    const [rows] = await connection.execute<RowDataPacket[]>(
      "SELECT active_activity_id FROM soul_life_state WHERE soul_id=? FOR UPDATE", [event.soul_id]);
    if (!rows[0]?.active_activity_id) deny();
    activities.push(String(rows[0]!.active_activity_id));
  }
  const approvals: DungeonConsent[] = [], plans: RowDataPacket[] = [];
  for (let i = 0; i < 5; i++) {
    const event = fresh[i]!, observation = DungeonObservationSchema.parse(event.payload.dungeon_observation);
    if (forDispatch) {
      // Freshness alone cannot bless a known older body/readiness sample.
      // Locking reads see events committed after this transaction's first
      // snapshot, including same-actor-epoch native lifetime changes.
      const [contradictions] = await connection.execute<RowDataPacket[]>(`SELECT event_id FROM soul_life_event
        WHERE source_kind='native' AND source_identity='worldserver.quest' AND source_boot_id=?
          AND event_kind='quest.snapshot' AND actor_soul_id=? AND audience='self' AND authority='observed'
          AND occurred_at_ms>=? AND observed_at_ms>=?
          AND (actor_generation<>? OR NOT(JSON_EXTRACT(payload_json,'$.dungeon_observation') <=> CAST(? AS JSON)))
        LIMIT 1 FOR UPDATE`, [input.boot_id, event.soul_id, event.occurred_at_ms, event.observed_at_ms,
        event.actor_generation, JSON.stringify(observation)]);
      if (contradictions.length) deny();
    }
    const [rows] = await connection.execute<RowDataPacket[]>(`SELECT e.*,a.activity_id,a.version,a.state plan_state,
      a.scope_json,a.parent_decision_id,UNIX_TIMESTAMP(a.expires_at)*1000 expiry_ms,
      d.model,d.result_json,UNIX_TIMESTAMP(d.committed_at)*1000 committed_ms,p.character_guid
      FROM soul_activity_plan a JOIN soul_life_decision d ON d.decision_id=a.parent_decision_id AND d.state='committed'
      JOIN soul_life_event e ON e.event_id=d.trigger_event_id JOIN soul_playerbot p ON p.soul_id=a.soul_id
      JOIN acore_characters.characters c ON c.guid=p.character_guid AND c.online=1
      WHERE a.activity_id=? AND a.soul_id=? AND a.adapter='dungeon'
        AND a.state IN ('approved','active') AND a.expires_at>NOW(3) FOR UPDATE`, [activities[i], event.soul_id]);
    const row = rows[0];
    if (!row || Number(row.character_guid) !== observation.character_guid) deny();
    const decision = SoulLifeDecisionSchema.parse(decode(row!.result_json));
    if (!decision.activity || decision.activity.activity_id !== row!.activity_id ||
        decision.decision_id !== row!.parent_decision_id ||
        lifeDigest(decision.activity.scope) !== lifeDigest(decode(row!.scope_json))) deny();
    const [other] = await connection.execute<RowDataPacket[]>(`SELECT lease_id FROM soul_activity_execution_lease
      WHERE soul_id=? AND activity_id<>? AND state IN ('issued','acknowledged') AND expires_at>NOW(3) FOR UPDATE`,
    [event.soul_id, activities[i]]);
    if (other.length) deny();
    approvals.push({ soulId: event.soul_id, activityId: String(row!.activity_id), activityVersion: Number(row!.version),
      event: eventFrom(row!), decision, model: String(row!.model), state: "approved",
      committedAtMs: Number(row!.committed_ms),
      expiresAtMs: Math.min(Number(row!.expiry_ms), Number(row!.committed_ms) + decision.activity!.expires_after_ms) });
    plans.push(row!);
  }
  return { fresh, approvals, plans, bound: validateDungeonConsentSet({ approvals, fresh, cohort,
    bootId: input.boot_id, nowMs: Date.now() }) };
}

/** Atomic immutable five-lease preparation. No API caller can supply approvals
 * or freshness timestamps: both come from persisted native/decision records. */
async function dungeonTransaction(db: Pool, input: DungeonRunClaim, cohort: ReadonlySet<number>,
  dispatchConstraint?: string): Promise<{ run: DungeonRunLease; dispatchId?: string }> {
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const locked = await lockedSet(connection, input, cohort, dispatchConstraint !== undefined), prior: RowDataPacket[] = [];
    for (const approval of locked.approvals) {
      const [rows] = await connection.execute<RowDataPacket[]>(`SELECT *,UNIX_TIMESTAMP(expires_at)*1000 expiry_ms
        FROM soul_activity_execution_lease WHERE activity_id=? AND activity_version=? FOR UPDATE`,
      [approval.activityId, approval.activityVersion]);
      if (rows[0]) prior.push(rows[0]);
    }
    if (prior.length) {
      if (prior.length !== 5 || locked.plans.some(row => row.plan_state !== "active")) deny();
      const runs: DungeonRunLease[] = [];
      for (let i = 0; i < 5; i++) {
        const row = prior[i]!, approval = locked.approvals[i]!, fresh = DungeonObservationSchema.parse(locked.fresh[i]!.payload.dungeon_observation);
        if (row.state !== "issued" || row.adapter !== "dungeon" || row.boot_id !== input.boot_id ||
            row.decision_id !== approval.decision.decision_id || Number(row.soul_id) !== approval.soulId ||
            Number(row.character_guid) !== fresh.character_guid || Number(row.actor_generation) !== fresh.actor_generation ||
            Number(row.target_id) !== 6 || Number(row.expiry_ms) <= Date.now() || Number(row.expiry_ms) > approval.expiresAtMs) deny();
        const [markers] = await connection.execute<RowDataPacket[]>(`SELECT detail_json FROM soul_activity_event
          WHERE event_type='dungeon.run.claimed' AND correlation_id=? AND soul_id=? FOR UPDATE`, [row.lease_id, row.soul_id]);
        if (markers.length !== 1) deny();
        const run = decode(decode(markers[0]!.detail_json).run_json) as DungeonRunLease;
        if (!run || run.execution_available !== false || run.run_constraint !== locked.bound.runConstraint ||
            !Array.isArray(run.bindings) || run.bindings.length !== 5) deny();
        const binding = run.bindings[i]!;
        if (!binding || binding.lease_id !== row.lease_id || binding.soul_id !== approval.soulId ||
            binding.activity_id !== approval.activityId || binding.activity_version !== approval.activityVersion ||
            binding.character_guid !== fresh.character_guid || binding.actor_generation !== fresh.actor_generation ||
            binding.native_generation !== fresh.native_generation || binding.expires_at_ms !== Number(row.expiry_ms)) deny();
        runs.push(run);
      }
      if (runs.some(run => lifeDigest(run) !== lifeDigest(runs[0]))) deny();
      const run = runs[0]!;
      if (dispatchConstraint !== undefined) {
        if (dispatchConstraint !== run.run_constraint) deny();
        const dispatchId = crypto.randomUUID();
        for (const binding of run.bindings) {
          const [updated] = await connection.execute<any>(`UPDATE soul_activity_execution_lease SET state='acknowledged'
            WHERE lease_id=? AND state='issued' AND expires_at>NOW(3)`, [binding.lease_id]);
          if (updated.affectedRows !== 1) deny();
          if (!await recordSoulActivity(connection, { eventType: "dungeon.run.dispatch_committed", source: "coordination",
            soulId: binding.soul_id, correlationId: binding.lease_id,
            summary: "One exact five-participant dispatch committed; native execution is not observed.",
            detail: { dispatch_id: dispatchId, boot_id: input.boot_id, run_json: JSON.stringify(run), native_outcome_observed: false } })) deny();
        }
        await connection.commit(); return { run, dispatchId };
      }
      await connection.commit(); return { run }; // Never extend expiry or replay acknowledged dispatch.
    }
    // A dispatch cannot invent missing claims or create partial permission.
    if (dispatchConstraint !== undefined) deny();
    if (locked.plans.some(row => row.plan_state !== "approved")) deny();
    const run: DungeonRunLease = { run_constraint: locked.bound.runConstraint, execution_available: false, bindings: [] };
    for (let i = 0; i < 5; i++) {
      const a = locked.approvals[i]!, o = DungeonObservationSchema.parse(locked.fresh[i]!.payload.dungeon_observation), id = crypto.randomUUID();
      await connection.execute(`INSERT INTO soul_activity_execution_lease(lease_id,activity_id,activity_version,decision_id,
        soul_id,adapter,target_id,boot_id,character_guid,actor_generation,state,expires_at)
        VALUES(?,?,?,?,?,'dungeon',6,?,?,?,'issued',FROM_UNIXTIME(?/1000))`,
      [id, a.activityId, a.activityVersion, a.decision.decision_id, a.soulId, input.boot_id,
        o.character_guid, o.actor_generation, locked.bound.expiresAtMs]);
      const [updated] = await connection.execute<any>("UPDATE soul_activity_plan SET state='active' WHERE activity_id=? AND version=? AND state='approved'",
        [a.activityId, a.activityVersion]);
      if (updated.affectedRows !== 1) deny();
      run.bindings.push({ lease_id: id, soul_id: a.soulId, activity_id: a.activityId, activity_version: a.activityVersion,
        character_guid: o.character_guid, actor_generation: o.actor_generation, native_generation: o.native_generation,
        expires_at_ms: locked.bound.expiresAtMs });
    }
    for (const binding of run.bindings) {
      if (!await recordSoulActivity(connection, { eventType: "dungeon.run.claimed", source: "coordination",
        soulId: binding.soul_id, correlationId: binding.lease_id,
        summary: "Five independent consents bound; native dispatch and outcomes remain unobserved.",
        detail: { run_json: JSON.stringify(run), native_outcome_observed: false } })) deny();
    }
    await connection.commit(); return { run };
  } catch (error) { await connection.rollback(); throw error; }
  finally { connection.release(); }
}

export async function claimDungeonRun(db: Pool, input: DungeonRunClaim, cohort: ReadonlySet<number>): Promise<DungeonRunLease> {
  return (await dungeonTransaction(db, input, cohort)).run;
}

/** Irreversible all-five database commit, NOT a native execution permit.
 * Rechecks persisted Luna consent, cancellation, mappings, fresh generations,
 * original scope/expiry and all five issued leases under the claim's locks.
 * Lost HTTP acknowledgment must not replay this commit or native packets.
 * No public route/dispatcher consumes this until native gates are installed. */
export async function commitDungeonDispatch(db: Pool, input: DungeonRunClaim & { run_constraint: string },
  cohort: ReadonlySet<number>): Promise<DungeonDispatchCommit> {
  // Reject an omitted constraint rather than accidentally performing a claim.
  if (typeof input.run_constraint !== "string" || !input.run_constraint) deny();
  const result = await dungeonTransaction(db, input, cohort, input.run_constraint);
  if (!result.dispatchId) deny();
  return { dispatch_id: result.dispatchId!, boot_id: input.boot_id, run: result.run, native_execution_observed: false };
}
