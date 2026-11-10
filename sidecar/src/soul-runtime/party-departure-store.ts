import type { Pool, PoolConnection, RowDataPacket } from "mysql2/promise";
import { recordSoulActivity } from "../activity.ts";
import { SoulLifeDecisionSchema, SoulLifeEventSchema, lifeDigest, type SoulLifeEvent } from "./continuous-life.ts";
import { PartyDepartureObservationSchema, validatePartyDepartureClaim, validatePartyDepartureTerminal,
  type PartyDepartureObservation } from "./party-departure.ts";
import { fixedCohortSize } from "../jev.ts";
import { coreSchemas } from "../core-dialect.ts";

export class PartyDepartureClaimError extends Error {
  readonly code = "party_departure_unavailable";
}
export interface PartyDepartureClaim {
  soul_id: number; boot_id: string; character_guid: number; actor_generation: number;
  party_departure: PartyDepartureObservation;
}
export interface PartyDepartureLease {
  lease_id: string; activity_id: string; activity_version: number; adapter: "leave_party";
  target_id: number; expires_at_ms: number;
}
const decode = (value: unknown): any => typeof value === "string" ? JSON.parse(value) : value;
function eventFrom(row: RowDataPacket, soulId: number): SoulLifeEvent {
  return SoulLifeEventSchema.parse({ event_id: row.event_id, soul_id: soulId,
    source: { kind: row.source_kind, identity: row.source_identity, boot_id: row.source_boot_id },
    dedupe_key: row.dedupe_key, kind: row.event_kind, actor_soul_id: Number(row.actor_soul_id),
    actor_generation: Number(row.actor_generation), occurred_at_ms: Number(row.occurred_at_ms),
    observed_at_ms: Number(row.observed_at_ms), audience: row.audience, authority: row.authority,
    payload_version: Number(row.payload_version), payload: decode(row.payload_json) });
}
function leaseFrom(row: RowDataPacket): PartyDepartureLease {
  return { lease_id: String(row.lease_id), activity_id: String(row.activity_id), activity_version: Number(row.activity_version),
    adapter: "leave_party", target_id: Number(row.target_id), expires_at_ms: Number(row.expiry_ms) };
}

/** Current life pointer is the serialization boundary; a candidate is never authority. */
export async function claimPartyDeparture(db: Pool, input: PartyDepartureClaim, cohort: ReadonlySet<number>): Promise<PartyDepartureLease> {
  if (cohort.size !== fixedCohortSize() || !cohort.has(input.soul_id)) throw new PartyDepartureClaimError();
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const [runtime] = await connection.execute<RowDataPacket[]>("SELECT boot_id FROM soul_native_runtime WHERE singleton=1 FOR SHARE");
    const [life] = await connection.execute<RowDataPacket[]>("SELECT active_activity_id FROM soul_life_state WHERE soul_id=? FOR UPDATE", [input.soul_id]);
    if (String(runtime[0]?.boot_id) !== input.boot_id || !life[0]?.active_activity_id) throw new PartyDepartureClaimError();
    const [plans] = await connection.execute<RowDataPacket[]>(`SELECT e.*,a.activity_id,a.version,a.state plan_state,
      a.scope_json,a.parent_decision_id,UNIX_TIMESTAMP(a.expires_at)*1000 plan_expiry_ms,
      d.model,d.result_json,UNIX_TIMESTAMP(d.committed_at)*1000 committed_ms,p.character_guid
      FROM soul_activity_plan a JOIN soul_life_decision d ON d.decision_id=a.parent_decision_id AND d.state='committed'
      JOIN soul_life_event e ON e.event_id=d.trigger_event_id
      JOIN soul_playerbot p ON p.soul_id=a.soul_id
      JOIN ${coreSchemas().characters}.characters c ON c.guid=p.character_guid AND c.online=1
      WHERE a.activity_id=? AND a.soul_id=? AND a.adapter='leave_party'
        AND a.state IN ('approved','active') AND a.expires_at>NOW(3) FOR UPDATE`, [life[0].active_activity_id,input.soul_id]);
    const plan = plans[0];
    if (!plan || Number(plan.character_guid) !== input.character_guid || Number(plan.actor_generation) !== input.actor_generation ||
        input.party_departure.character_guid !== input.character_guid || input.party_departure.soul_id !== input.soul_id ||
        input.party_departure.actor_generation !== input.actor_generation) throw new PartyDepartureClaimError();
    const event = eventFrom(plan,input.soul_id), decision = SoulLifeDecisionSchema.parse(decode(plan.result_json));
    if (!decision.activity || decision.activity.activity_id !== plan.activity_id || decision.decision_id !== plan.parent_decision_id ||
        lifeDigest(decision.activity.scope) !== lifeDigest(decode(plan.scope_json))) throw new PartyDepartureClaimError();
    // NOW(3) in the plan insert may be later than the decision insert. Never extend its approval by that interval.
    const bound = Math.min(Number(plan.plan_expiry_ms),Number(plan.committed_ms)+decision.activity.expires_after_ms);
    const approval = validatePartyDepartureClaim({ decision,event,model:String(plan.model),fresh:input.party_departure,
      bootId:input.boot_id,cohort,committedAtMs:Number(plan.committed_ms),expiresAtMs:bound,nowMs:Date.now() });
    const [prior] = await connection.execute<RowDataPacket[]>(`SELECT *,UNIX_TIMESTAMP(expires_at)*1000 expiry_ms
      FROM soul_activity_execution_lease WHERE activity_id=? AND activity_version=? FOR UPDATE`, [plan.activity_id,plan.version]);
    if (prior[0]) {
      const lease = prior[0];
      if (!['issued','acknowledged'].includes(String(lease.state)) || lease.boot_id !== input.boot_id ||
          Number(lease.character_guid) !== input.character_guid || Number(lease.actor_generation) !== input.actor_generation ||
          Number(lease.target_id) !== approval.origin.group_guid || Number(lease.expiry_ms) <= Date.now() ||
          Number(lease.expiry_ms) > bound) throw new PartyDepartureClaimError();
      await connection.commit(); return leaseFrom(lease); // Same lease and expiry, never renewed.
    }
    if (plan.plan_state !== 'approved') throw new PartyDepartureClaimError();
    const leaseId = crypto.randomUUID();
    await connection.execute(`INSERT INTO soul_activity_execution_lease(lease_id,activity_id,activity_version,decision_id,
      soul_id,adapter,target_id,boot_id,character_guid,actor_generation,state,expires_at)
      VALUES(?,?,?,?,?,'leave_party',?,?,?,?,'issued',FROM_UNIXTIME(?/1000))`, [leaseId,plan.activity_id,plan.version,
      plan.parent_decision_id,input.soul_id,approval.origin.group_guid,input.boot_id,input.character_guid,input.actor_generation,approval.expiresAtMs]);
    await connection.execute("UPDATE soul_activity_plan SET state='active' WHERE activity_id=? AND version=? AND state='approved'", [plan.activity_id,plan.version]);
    await connection.commit();
    return { lease_id:leaseId,activity_id:String(plan.activity_id),activity_version:Number(plan.version),adapter:'leave_party',
      target_id:approval.origin.group_guid,expires_at_ms:approval.expiresAtMs };
  } catch (error) { await connection.rollback(); throw error; }
  finally { connection.release(); }
}

/** Irreversible dispatch commit point: cancellation before this lock denies it; never replay an acknowledgment. */
export async function authorizePartyDepartureDispatch(db: Pool, input: PartyDepartureClaim & { lease_id: string }, cohort: ReadonlySet<number>) {
  // Validate independent consent, current mapping and fresh body once more, under the same life lock below.
  if (cohort.size !== fixedCohortSize() || !cohort.has(input.soul_id)) throw new PartyDepartureClaimError();
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const [runtime] = await connection.execute<RowDataPacket[]>("SELECT boot_id FROM soul_native_runtime WHERE singleton=1 FOR SHARE");
    const [life] = await connection.execute<RowDataPacket[]>("SELECT active_activity_id FROM soul_life_state WHERE soul_id=? FOR UPDATE", [input.soul_id]);
    const [owners] = await connection.execute<RowDataPacket[]>(`SELECT e.*,l.*,l.state lease_state,
      a.scope_json,a.parent_decision_id,d.model,d.result_json,UNIX_TIMESTAMP(d.committed_at)*1000 committed_ms,
      UNIX_TIMESTAMP(l.expires_at)*1000 expiry_ms,p.character_guid mapped_guid
      FROM soul_activity_execution_lease l JOIN soul_activity_plan a ON a.activity_id=l.activity_id AND a.version=l.activity_version
      JOIN soul_life_decision d ON d.decision_id=l.decision_id AND d.state='committed'
      JOIN soul_life_event e ON e.event_id=d.trigger_event_id JOIN soul_playerbot p ON p.soul_id=l.soul_id
      JOIN ${coreSchemas().characters}.characters c ON c.guid=p.character_guid AND c.online=1
      WHERE l.lease_id=? AND l.adapter='leave_party' AND l.soul_id=? AND a.state='active' FOR UPDATE`, [input.lease_id,input.soul_id]);
    const row = owners[0];
    if (!row || row.lease_state !== 'issued' || runtime[0]?.boot_id !== input.boot_id || row.boot_id !== input.boot_id ||
        row.activity_id !== life[0]?.active_activity_id || Number(row.character_guid) !== input.character_guid ||
        Number(row.mapped_guid) !== input.character_guid || Number(row.actor_generation) !== input.actor_generation ||
        input.party_departure.character_guid !== input.character_guid || input.party_departure.soul_id !== input.soul_id ||
        input.party_departure.actor_generation !== input.actor_generation) throw new PartyDepartureClaimError();
    const decision = SoulLifeDecisionSchema.parse(decode(row.result_json));
    if (!decision.activity || decision.activity.activity_id !== row.activity_id || decision.decision_id !== row.decision_id ||
        row.parent_decision_id !== row.decision_id || lifeDigest(decision.activity.scope) !== lifeDigest(decode(row.scope_json)))
      throw new PartyDepartureClaimError();
    const approval = validatePartyDepartureClaim({decision,event:eventFrom(row,input.soul_id),model:String(row.model),
      fresh:input.party_departure,bootId:input.boot_id,cohort,committedAtMs:Number(row.committed_ms),expiresAtMs:Number(row.expiry_ms),nowMs:Date.now()});
    if (Number(row.target_id) !== approval.origin.group_guid) throw new PartyDepartureClaimError();
    await connection.execute("UPDATE soul_activity_execution_lease SET state='acknowledged' WHERE lease_id=? AND state='issued'", [input.lease_id]);
    const authorization = await recordSoulActivity(connection, {eventType:'party.departure.dispatch_authorized',source:'coordination',soulId:input.soul_id,
      correlationId:input.lease_id,summary:'One-shot departure authorized; native execution and arrival are not yet observed.',
      detail:{boot_id:input.boot_id,activity_id:String(row.activity_id),native_outcome_observed:false}});
    if (!authorization) throw new PartyDepartureClaimError();
    await connection.commit(); return leaseFrom(row);
  } catch (error) { await connection.rollback(); throw error; }
  finally { connection.release(); }
}

/** Called by ingest inside its existing life-state/event/inbox transaction. */
export async function settlePartyDeparture(connection: PoolConnection, event: SoulLifeEvent) {
  const [runtime] = await connection.execute<RowDataPacket[]>("SELECT boot_id FROM soul_native_runtime WHERE singleton=1 FOR SHARE");
  const [owners] = await connection.execute<RowDataPacket[]>(`SELECT l.*,e.payload_json,
    EXISTS(SELECT 1 FROM soul_activity_event authorization WHERE authorization.event_type='party.departure.dispatch_authorized'
      AND authorization.correlation_id=l.lease_id AND authorization.soul_id=l.soul_id
      AND authorization.occurred_at>=l.issued_at AND authorization.occurred_at<l.expires_at) dispatched,
    UNIX_TIMESTAMP(l.issued_at)*1000 issued_ms,UNIX_TIMESTAMP(l.expires_at)*1000 expiry_ms,
    p.character_guid mapped_guid,a.state plan_state FROM soul_activity_execution_lease l
    JOIN soul_activity_plan a ON a.activity_id=l.activity_id AND a.version=l.activity_version
    JOIN soul_life_decision d ON d.decision_id=l.decision_id AND d.state='committed'
    JOIN soul_life_event e ON e.event_id=d.trigger_event_id JOIN soul_playerbot p ON p.soul_id=l.soul_id
    WHERE l.lease_id=? AND l.adapter='leave_party' FOR UPDATE`, [String(event.payload.execution_lease_id??'')]);
  const row = owners[0], origin = PartyDepartureObservationSchema.parse(decode(row?.payload_json)?.party_departure);
  if (!row || runtime[0]?.boot_id !== event.source.boot_id || row.boot_id !== event.source.boot_id ||
      event.source.kind !== 'native' || event.source.identity !== 'worldserver.quest' || event.authority !== 'observed' ||
      event.audience !== 'self' || event.actor_soul_id !== event.soul_id || Number(row.soul_id) !== event.soul_id ||
      Number(row.actor_generation) !== event.actor_generation || Number(row.mapped_guid) !== Number(row.character_guid) ||
      origin.character_guid !== Number(row.character_guid) || row.activity_id !== event.payload.activity_id ||
      Number(row.activity_version) !== event.payload.activity_version || origin.group_guid !== Number(row.target_id) ||
      event.occurred_at_ms < Number(row.issued_ms)) throw new Error('party_departure_receipt_scope_mismatch');
  const completed = event.kind === 'party.departed';
  if (completed) {
    validatePartyDepartureTerminal({event,origin,leaseId:row.lease_id,activityId:row.activity_id,
      activityVersion:Number(row.activity_version),issuedAtMs:Number(row.issued_ms),expiresAtMs:Number(row.expiry_ms)});
    if (!row.dispatched || !['acknowledged','expired','completed'].includes(String(row.state)))
      throw new Error('party_departure_not_dispatched');
  } else if (event.kind !== 'party.departure.failed' || event.payload.group_guid !== origin.group_guid ||
      !['native_dispatch_rejected','native_scope_changed','native_departure_unconfirmed','native_deadline_expired','native_dispatch_unobserved'].includes(String(event.payload.reason)))
    throw new Error('party_departure_failure_not_observed');
  if (row.terminal_event_id === event.event_id) return;
  const state = completed ? 'completed' : 'failed';
  const [updated] = await connection.execute<any>(`UPDATE soul_activity_execution_lease SET state=?,terminal_event_id=?
    WHERE lease_id=? AND state IN ('issued','acknowledged','expired') AND terminal_event_id IS NULL`, [state,event.event_id,row.lease_id]);
  if (updated.affectedRows !== 1) throw new Error('party_departure_terminal_conflict');
  await connection.execute(`UPDATE soul_activity_plan SET state=?,terminal_event_id=? WHERE activity_id=? AND version=? AND state IN ('active','failed')`,
    [state,event.event_id,row.activity_id,row.activity_version]);
  await connection.execute("UPDATE soul_life_state SET active_activity_id=NULL WHERE soul_id=? AND active_activity_id=?", [event.soul_id,row.activity_id]);
}
