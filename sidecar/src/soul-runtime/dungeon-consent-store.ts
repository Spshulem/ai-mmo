import type { Pool, PoolConnection, RowDataPacket } from "mysql2/promise";
import { recordSoulActivity } from "../activity.ts";
import { SoulLifeDecisionSchema, SoulLifeEventSchema, lifeDigest, type SoulLifeEvent } from "./continuous-life.ts";
import { DungeonObservationSchema } from "./dungeon-observation.ts";
import { validateDungeonConsentSet, type DungeonConsent } from "./dungeon-consent.ts";
import { DungeonNativeRoleSchema, encodeDungeonPreparation, type DungeonNativeRole } from "./dungeon-native-transport.ts";
import { DungeonPreparationOfferSchema, validateDungeonPreparationScope } from "./dungeon-offer.ts";
import { fixedCohortSize } from "../jev.ts";
import { coreSchemas } from "../core-dialect.ts";

// Internal preparation only: this does not offer a gameplay adapter or certify
// native permission. The gated producer transports persisted bindings only.
// An issued database lease is not a packet submission or gameplay receipt.
export interface DungeonRunClaim { boot_id: string; fresh_event_ids: readonly string[] }
export interface DungeonRunLease {
  run_constraint: string;
  execution_available: false;
  team_id: 0 | 1;
  bindings: {
    lease_id: string; soul_id: number; activity_id: string; activity_version: number;
    character_guid: number; actor_generation: number; native_generation: number;
    expires_at_ms: number;
    native_role: DungeonNativeRole;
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

async function lockedSet(connection: PoolConnection, input: DungeonRunClaim, cohort: ReadonlySet<number>, forDispatch = false,
  nativeEvents?: readonly SoulLifeEvent[]) {
  if (cohort.size !== fixedCohortSize() || [...cohort].some(id => !Number.isSafeInteger(id) || id <= 0) ||
      input.fresh_event_ids.length !== 5 || new Set(input.fresh_event_ids).size !== 5) deny();
  const [runtime] = await connection.execute<RowDataPacket[]>("SELECT boot_id FROM soul_native_runtime WHERE singleton=1 FOR SHARE");
  if (runtime[0]?.boot_id !== input.boot_id) deny();
  const fresh: SoulLifeEvent[] = [];
  if (nativeEvents) {
    if(nativeEvents.length!==5 || nativeEvents.some((e,i)=>e.event_id!==input.fresh_event_ids[i])) deny();
    fresh.push(...nativeEvents);
  } else for (const id of input.fresh_event_ids) {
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
    if (forDispatch || nativeEvents) {
      // Freshness alone cannot bless a known older body/readiness sample.
      // Locking reads see events committed after this transaction's first
      // snapshot, including same-actor-epoch native lifetime changes.
      const [contradictions] = await connection.execute<RowDataPacket[]>(`SELECT event_id FROM soul_life_event
        WHERE source_kind='native' AND source_identity='worldserver.quest' AND source_boot_id=?
          AND event_kind IN ('quest.snapshot','dungeon.preparation.snapshot') AND actor_soul_id=? AND audience='self' AND authority='observed'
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
      JOIN ${coreSchemas().characters}.characters c ON c.guid=p.character_guid AND c.online=1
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

/** Atomic immutable five-lease preparation. Approvals are exclusively durable
 * Luna records. The authenticated native producer can persist current self
 * reads in this same transaction, never caller-authored consent or permission. */
async function dungeonTransaction(db: Pool, input: DungeonRunClaim, cohort: ReadonlySet<number>,
  dispatchConstraint?: string, nativeInput?: {events:readonly SoulLifeEvent[];run_constraint:string}): Promise<{ run: DungeonRunLease; dispatchId?: string }> {
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const locked = await lockedSet(connection, input, cohort, dispatchConstraint !== undefined,nativeInput?.events), prior: RowDataPacket[] = [];
    if(nativeInput) {
      if(nativeInput.run_constraint!==locked.bound.runConstraint) deny();
      // The exact five native reads are observations, not appraisal work or
      // consent. Persist them atomically with the claim; a fifth insert failure
      // rolls back every observation and lease. No model invocation/inbox here.
      for(const event of locked.fresh) {
        const [old]=await connection.execute<RowDataPacket[]>(`SELECT * FROM soul_life_event WHERE event_id=? OR
          (source_kind='native' AND source_identity='worldserver.quest' AND source_boot_id=? AND dedupe_key=?) FOR UPDATE`,
        [event.event_id,input.boot_id,event.dedupe_key]);
        if(old.length) {if(old.length!==1 || lifeDigest(eventFrom(old[0]!))!==lifeDigest(event)) deny();continue;}
        await connection.execute(`INSERT INTO soul_life_event(event_id,source_kind,source_identity,source_boot_id,dedupe_key,
          event_kind,actor_soul_id,actor_generation,occurred_at_ms,observed_at_ms,audience,authority,
          payload_version,payload_hash,payload_json) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [event.event_id,event.source.kind,event.source.identity,event.source.boot_id,event.dedupe_key,event.kind,
          event.actor_soul_id,event.actor_generation,event.occurred_at_ms,event.observed_at_ms,event.audience,event.authority,
          event.payload_version,lifeDigest(event.payload),JSON.stringify(event.payload)]);
      }
    }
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
            run.team_id !== fresh.team_id ||
            !Array.isArray(run.bindings) || run.bindings.length !== 5) deny();
        const binding = run.bindings[i]!;
        if (!binding || binding.lease_id !== row.lease_id || binding.soul_id !== approval.soulId ||
            binding.activity_id !== approval.activityId || binding.activity_version !== approval.activityVersion ||
            binding.character_guid !== fresh.character_guid || binding.actor_generation !== fresh.actor_generation ||
            binding.native_generation !== fresh.native_generation || binding.native_role !== fresh.native_role ||
            binding.expires_at_ms !== Number(row.expiry_ms)) deny();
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
    const team = DungeonObservationSchema.parse(locked.fresh[0]!.payload.dungeon_observation).team_id;
    const run: DungeonRunLease = { run_constraint: locked.bound.runConstraint, execution_available: false, team_id: team, bindings: [] };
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
        expires_at_ms: locked.bound.expiresAtMs, native_role: DungeonNativeRoleSchema.parse(o.native_role) });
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

export async function claimDungeonRunFromNative(db:Pool,input:{boot_id:string;run_constraint:string;events:readonly unknown[]},
  cohort:ReadonlySet<number>):Promise<DungeonRunLease> {
  const events=input.events.map(raw=>SoulLifeEventSchema.parse(raw));
  if(events.length!==5 || events.some(e=>e.source.kind!=="native" || e.source.identity!=="worldserver.quest" ||
    e.source.boot_id!==input.boot_id || e.kind!=="dungeon.preparation.snapshot" || e.authority!=="observed" ||
    e.audience!=="self" || e.actor_soul_id!==e.soul_id || e.payload_version!==1 ||
    e.dedupe_key!==`dungeon-readiness:${e.event_id}` || Object.keys(e.payload).length!==1 ||
    !Object.hasOwn(e.payload,"dungeon_observation"))) deny();
  return (await dungeonTransaction(db,{boot_id:input.boot_id,fresh_event_ids:events.map(e=>e.event_id)},cohort,
    undefined,{events,run_constraint:input.run_constraint})).run;
}

/** Discovery only. Current exact persisted independent approvals supply every
 * member; no persona, ranking, caller roster or partial plan grants consent. */
export async function listDungeonPreparations(db:Pool,bootId:string,cohort:ReadonlySet<number>) {
  if(cohort.size!==fixedCohortSize() || [...cohort].some(id=>!Number.isSafeInteger(id)||id<=0)) return [];
  const [rows]=await db.query<RowDataPacket[]>(`SELECT e.*,a.activity_id,a.version,a.scope_json,a.parent_decision_id,
    d.result_json,UNIX_TIMESTAMP(d.committed_at)*1000 committed_ms,p.character_guid
    FROM soul_life_state s JOIN soul_activity_plan a ON a.activity_id=s.active_activity_id AND a.soul_id=s.soul_id
    JOIN soul_life_decision d ON d.decision_id=a.parent_decision_id AND d.soul_id=a.soul_id
    JOIN soul_life_event e ON e.event_id=d.trigger_event_id
    JOIN soul_playerbot p ON p.soul_id=a.soul_id
    JOIN ${coreSchemas().characters}.characters c ON c.guid=p.character_guid AND c.online=1
    JOIN soul_native_runtime r ON r.singleton=1 AND r.boot_id=e.source_boot_id
    WHERE a.soul_id IN (?) AND a.adapter='dungeon' AND a.state IN ('approved','active') AND a.expires_at>NOW(3)
      AND d.state='committed' AND d.model='gpt-5.6-luna' AND e.source_boot_id=?
      AND NOT EXISTS(SELECT 1 FROM soul_activity_execution_lease l WHERE l.activity_id=a.activity_id
        AND l.activity_version=a.version AND (l.state<>'issued' OR l.expires_at<=NOW(3)))
    ORDER BY a.soul_id LIMIT 100`,[[...cohort],bootId]);
  const groups=new Map<string,{offer:ReturnType<typeof DungeonPreparationOfferSchema.parse>;souls:Set<number>}>();
  for(const row of rows) try {
    const event=eventFrom(row), decision=SoulLifeDecisionSchema.parse(decode(row.result_json));
    if(!cohort.has(event.soul_id) || decision.decision_id!==row.parent_decision_id ||
      decision.disposition!=="commit" || !decision.activity || decision.activity.activity_id!==row.activity_id ||
      lifeDigest(decision.activity.scope)!==lifeDigest(decode(row.scope_json))) continue;
    const offer=validateDungeonPreparationScope(decision,event,Number(row.committed_ms));
    const own=offer.members.find(m=>m.soul_id===event.soul_id);
    if(!own || own.observation.character_guid!==Number(row.character_guid) || offer.expires_at_ms<=Date.now() ||
      offer.members.some(m=>!cohort.has(m.soul_id))) continue;
    const group=groups.get(offer.run_id) ?? {offer,souls:new Set<number>()};
    if(lifeDigest(group.offer)!==lifeDigest(offer)) continue;
    group.souls.add(event.soul_id);groups.set(offer.run_id,group);
  }catch{/* Corrupt/incomplete metadata is not a candidate or permission. */}
  return [...groups.values()].filter(g=>g.souls.size===5 && g.offer.members.every(m=>g.souls.has(m.soul_id)))
    .slice(0,10).map(g=>({run_id:g.offer.run_id,members:g.offer.members,expires_at_ms:g.offer.expires_at_ms,
      native_execution_observed:false as const}));
}

/** Irreversible all-five database commit, NOT a native execution permit.
 * Rechecks persisted Luna consent, cancellation, mappings, fresh generations,
 * original scope/expiry and all five issued leases under the claim's locks.
 * Lost HTTP acknowledgment must not replay this commit or native packets.
 * Only the gated internal preparation route may transport this to the native
 * value mailbox; it never accepts caller-authored approvals or roles. */
export async function commitDungeonDispatch(db: Pool, input: DungeonRunClaim & { run_constraint: string },
  cohort: ReadonlySet<number>): Promise<DungeonDispatchCommit> {
  // Reject an omitted constraint rather than accidentally performing a claim.
  if (typeof input.run_constraint !== "string" || !input.run_constraint) deny();
  const result = await dungeonTransaction(db, input, cohort, input.run_constraint);
  if (!result.dispatchId) deny();
  return { dispatch_id: result.dispatchId!, boot_id: input.boot_id, run: result.run, native_execution_observed: false };
}

/** Positive, single-statement MVCC read of the exact five current permissions.
 * Empty/partial/terminal history is never treated as consent. No mutation,
 * outside-cohort sampling, lease renewal or caller-authored role data. */
export async function currentDungeonPreparation(db: Pool, input: {
  boot_id:string;run_id:string;dispatch_id:string;lease_ids:readonly string[];
}, cohort: ReadonlySet<number>): Promise<boolean> {
  if(cohort.size!==fixedCohortSize() || [...cohort].some(id=>!Number.isSafeInteger(id)||id<=0) ||
    input.lease_ids.length!==5 || new Set(input.lease_ids).size!==5) return false;
  const [rows]=await db.query<RowDataPacket[]>(`SELECT l.*,UNIX_TIMESTAMP(l.expires_at)*1000 expiry_ms,
      m.detail_json claim_detail,x.detail_json dispatch_detail FROM soul_activity_execution_lease l
    JOIN soul_activity_event m ON m.correlation_id=l.lease_id AND m.soul_id=l.soul_id AND m.event_type='dungeon.run.claimed'
    JOIN soul_activity_event x ON x.correlation_id=l.lease_id AND x.soul_id=l.soul_id AND x.event_type='dungeon.run.dispatch_committed'
    JOIN soul_activity_plan a ON a.activity_id=l.activity_id AND a.soul_id=l.soul_id AND a.state='active'
      AND a.version=l.activity_version AND a.parent_decision_id=l.decision_id AND a.expires_at>NOW(3)
    JOIN soul_life_decision d ON d.decision_id=l.decision_id AND d.state='committed' AND d.model='gpt-5.6-luna'
    JOIN soul_life_state s ON s.soul_id=l.soul_id AND s.active_activity_id=l.activity_id
    JOIN soul_playerbot p ON p.soul_id=l.soul_id AND p.character_guid=l.character_guid
    JOIN ${coreSchemas().characters}.characters c ON c.guid=p.character_guid AND c.online=1
    JOIN soul_native_runtime r ON r.singleton=1 AND r.boot_id=l.boot_id
    WHERE l.adapter='dungeon' AND l.target_id=6 AND l.boot_id=? AND l.soul_id IN (?) AND l.lease_id IN (?)
      AND l.state='acknowledged' AND l.expires_at>NOW(3)
    ORDER BY l.soul_id,l.lease_id LIMIT 6`,[input.boot_id,[...cohort],[...input.lease_ids]]);
  if(rows.length!==5) return false;
  try {
    let digest:string|undefined;
    for(const row of rows) {
      const run=decode(decode(row.claim_detail).run_json) as DungeonRunLease;
      const dispatch=decode(row.dispatch_detail);
      if(!run || run.run_constraint!==`dungeon_run:${input.run_id}` || dispatch.dispatch_id!==input.dispatch_id ||
        dispatch.boot_id!==input.boot_id || dispatch.native_outcome_observed!==false ||
        lifeDigest(decode(dispatch.run_json))!==lifeDigest(run) || digest && digest!==lifeDigest(run)) return false;
      digest=lifeDigest(run);
      const b=run.bindings.find(b=>b.lease_id===row.lease_id);
      if(!b || b.soul_id!==Number(row.soul_id) || b.activity_id!==row.activity_id ||
        b.activity_version!==Number(row.activity_version) || b.character_guid!==Number(row.character_guid) ||
        b.actor_generation!==Number(row.actor_generation) || b.expires_at_ms!==Number(row.expiry_ms)) return false;
      const encoded=encodeDungeonPreparation({dispatch_id:input.dispatch_id,boot_id:input.boot_id,
        run,native_execution_observed:false});
      if(encoded.members.some(member=>!input.lease_ids.includes(member.lease_id))) return false;
    }
    return true;
  } catch {return false;}
}
