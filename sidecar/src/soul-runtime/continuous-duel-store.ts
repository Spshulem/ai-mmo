import type { Pool, PoolConnection, RowDataPacket } from "mysql2/promise";
import { recordSoulActivity } from "../activity.ts";
import { SoulLifeDecisionSchema, SoulLifeEventSchema, lifeDigest, type SoulLifeEvent } from "./continuous-life.ts";
import { DuelPeerObservationSchema, validateDuelPair, type DuelApproval, type DuelPeerObservation } from "./continuous-duel.ts";
import { validateDuelTerminal, type DuelExecutionBinding } from "./continuous-duel-receipt.ts";
import { fixedCohortSize } from "../jev.ts";
import { coreSchemas } from "../core-dialect.ts";

// No native offering or dispatcher is wired yet. Claim/authorization issue
// permission only; settlement requires bilateral native proof, not HTTP.
export class DuelClaimError extends Error {
  readonly code = "duel_pair_unavailable";
  constructor() { super("duel_pair_unavailable"); }
}
export interface DuelPairClaim {
  boot_id: string;
  observations: [DuelPeerObservation, DuelPeerObservation];
}
export interface DuelPairLease {
  pair_id: string;
  bindings: [DuelExecutionBinding, DuelExecutionBinding];
}
export async function listDuelPairs(db:Pool,bootId:string,cohort:ReadonlySet<number>) {
  if (cohort.size!==fixedCohortSize()) return {candidates:[],revocations:[]};
  const ids=[...cohort];
  const [candidates]=await db.query<RowDataPacket[]>(`SELECT a.soul_id,p.character_guid,e.actor_generation,
    b.soul_id peer_soul_id,peer.character_guid peer_character_guid,be.actor_generation peer_actor_generation
    FROM soul_activity_plan a JOIN soul_life_state life ON life.active_activity_id=a.activity_id AND life.soul_id=a.soul_id
    JOIN soul_life_decision d ON d.decision_id=a.parent_decision_id AND d.state='committed' AND d.model='gpt-5.6-luna'
    JOIN soul_life_event e ON e.event_id=d.trigger_event_id AND e.source_boot_id=?
    JOIN soul_playerbot p ON p.soul_id=a.soul_id JOIN ${coreSchemas().characters}.characters c ON c.guid=p.character_guid AND c.online=1
    JOIN soul_activity_plan b ON b.soul_id=JSON_EXTRACT(a.scope_json,'$.participant_soul_ids[0]')
    JOIN soul_life_state blife ON blife.active_activity_id=b.activity_id AND blife.soul_id=b.soul_id
    JOIN soul_life_decision bd ON bd.decision_id=b.parent_decision_id AND bd.state='committed' AND bd.model='gpt-5.6-luna'
    JOIN soul_life_event be ON be.event_id=bd.trigger_event_id AND be.source_boot_id=?
    JOIN soul_playerbot peer ON peer.soul_id=b.soul_id JOIN ${coreSchemas().characters}.characters pc ON pc.guid=peer.character_guid AND pc.online=1
    WHERE a.adapter='duel' AND b.adapter='duel' AND a.state='approved' AND b.state='approved'
      AND a.expires_at>NOW(3) AND b.expires_at>NOW(3) AND a.soul_id<b.soul_id
      AND JSON_EXTRACT(a.scope_json,'$.target_ids[0]')=peer.character_guid
      AND JSON_EXTRACT(b.scope_json,'$.target_ids[0]')=p.character_guid
      AND JSON_EXTRACT(b.scope_json,'$.participant_soul_ids[0]')=a.soul_id
      AND a.soul_id IN (?) AND b.soul_id IN (?) ORDER BY a.created_at,a.soul_id LIMIT 10`,[bootId,bootId,ids,ids]);
  const [revocations]=await db.query<RowDataPacket[]>(`SELECT l.lease_id,l.soul_id,l.character_guid,l.actor_generation,e.payload_json
    FROM soul_activity_execution_lease l JOIN soul_activity_plan a ON a.activity_id=l.activity_id AND a.version=l.activity_version
    JOIN soul_life_decision d ON d.decision_id=l.decision_id JOIN soul_life_event e ON e.event_id=d.trigger_event_id
    JOIN soul_native_runtime r ON r.singleton=1 AND r.boot_id=l.boot_id
    JOIN soul_playerbot p ON p.soul_id=l.soul_id AND p.character_guid=l.character_guid
    WHERE l.adapter='duel' AND l.boot_id=? AND l.soul_id IN (?) AND l.state IN ('issued','acknowledged')
      AND l.expires_at>NOW(3) AND a.state IN ('cancelled','suspended') ORDER BY l.issued_at LIMIT 20`,[bootId,ids]);
  return {candidates:candidates.map(row=>Object.fromEntries(Object.entries(row).map(([k,v])=>[k,Number(v)]))),
    revocations:revocations.map(row=>({lease_id:String(row.lease_id),soul_id:Number(row.soul_id),character_guid:Number(row.character_guid),
      actor_generation:Number(row.actor_generation),native_generation:decode(row.payload_json)?.duel_observations?.[0]?.native_generation}))};
}
const decode = (value: unknown): any => typeof value === "string" ? JSON.parse(value) : value;
function unavailable(): never { throw new DuelClaimError(); }

async function lockedApprovals(connection: PoolConnection, input: DuelPairClaim, cohort: ReadonlySet<number>) {
  if (cohort.size !== fixedCohortSize() || !input.boot_id || input.observations.length !== 2) unavailable();
  const fresh = input.observations.map(raw => DuelPeerObservationSchema.parse(raw))
    .sort((a,b) => a.soul_id-b.soul_id) as [DuelPeerObservation,DuelPeerObservation];
  if (fresh[0].soul_id === fresh[1].soul_id || fresh.some(row => !cohort.has(row.soul_id))) unavailable();
  const [runtime] = await connection.execute<RowDataPacket[]>("SELECT boot_id FROM soul_native_runtime WHERE singleton=1 FOR SHARE");
  if (runtime[0]?.boot_id !== input.boot_id) unavailable();
  const approvals: DuelApproval[] = [], rows: RowDataPacket[] = [];
  // Acquire both life locks before any plan/lease lock, always in soul order.
  // Cancellation, claim and bilateral dispatch share this serialization point.
  const activities: string[] = [];
  for (const observation of fresh) {
    const [life] = await connection.execute<RowDataPacket[]>(
      "SELECT active_activity_id FROM soul_life_state WHERE soul_id=? FOR UPDATE", [observation.soul_id]);
    if (!life[0]?.active_activity_id) unavailable();
    activities.push(String(life[0].active_activity_id));
  }
  for (let i=0;i<2;i++) {
    const observation = fresh[i]!;
    const [plans] = await connection.execute<RowDataPacket[]>(`SELECT e.*,a.activity_id,a.version,a.state plan_state,
      a.scope_json,a.parent_decision_id,UNIX_TIMESTAMP(a.expires_at)*1000 plan_expiry_ms,
      d.model,d.result_json,UNIX_TIMESTAMP(d.committed_at)*1000 committed_ms,p.character_guid
      FROM soul_activity_plan a JOIN soul_life_decision d ON d.decision_id=a.parent_decision_id AND d.state='committed'
      JOIN soul_life_event e ON e.event_id=d.trigger_event_id JOIN soul_playerbot p ON p.soul_id=a.soul_id
      JOIN ${coreSchemas().characters}.characters c ON c.guid=p.character_guid AND c.online=1
      WHERE a.activity_id=? AND a.soul_id=? AND a.adapter='duel'
        AND a.state IN ('approved','active') AND a.expires_at>NOW(3) FOR UPDATE`, [activities[i],observation.soul_id]);
    const row = plans[0];
    if (!row || Number(row.character_guid)!==observation.character_guid) unavailable();
    const decision = SoulLifeDecisionSchema.parse(decode(row.result_json));
    if (!decision.activity || decision.activity.activity_id!==row.activity_id || decision.decision_id!==row.parent_decision_id ||
        lifeDigest(decision.activity.scope)!==lifeDigest(decode(row.scope_json))) unavailable();
    const event = SoulLifeEventSchema.parse({event_id:row.event_id,soul_id:observation.soul_id,
      source:{kind:row.source_kind,identity:row.source_identity,boot_id:row.source_boot_id},dedupe_key:row.dedupe_key,
      kind:row.event_kind,actor_soul_id:Number(row.actor_soul_id),actor_generation:Number(row.actor_generation),
      occurred_at_ms:Number(row.occurred_at_ms),observed_at_ms:Number(row.observed_at_ms),audience:row.audience,
      authority:row.authority,payload_version:Number(row.payload_version),payload:decode(row.payload_json)});
    approvals.push({soulId:observation.soul_id,activityId:String(row.activity_id),activityVersion:Number(row.version),
      decision,event,model:String(row.model),state:'approved',committedAtMs:Number(row.committed_ms),
      expiresAtMs:Math.min(Number(row.plan_expiry_ms),Number(row.committed_ms)+decision.activity.expires_after_ms)});
    rows.push(row);
  }
  const bound = validateDuelPair({approvals:approvals as [DuelApproval,DuelApproval],fresh,cohort,
    bootId:input.boot_id,nowMs:Date.now()});
  return {fresh,approvals,rows,bound};
}

function matches(binding: DuelExecutionBinding, row: RowDataPacket, observation: DuelPeerObservation) {
  return binding.leaseId===row.lease_id && binding.activityId===row.activity_id &&
    binding.activityVersion===Number(row.activity_version) && binding.soulId===Number(row.soul_id) &&
    binding.bootId===row.boot_id && binding.characterGuid===Number(row.character_guid) &&
    binding.actorGeneration===Number(row.actor_generation) && binding.peerCharacterGuid===Number(row.target_id) &&
    binding.issuedAtMs===Number(row.issued_ms) && binding.expiresAtMs===Number(row.expiry_ms) &&
    binding.soulId===observation.soul_id && binding.peerSoulId===observation.peer_soul_id &&
    binding.characterGuid===observation.character_guid && binding.peerCharacterGuid===observation.peer_character_guid &&
    binding.actorGeneration===observation.actor_generation && binding.peerActorGeneration===observation.peer_actor_generation &&
    binding.nativeGeneration===observation.native_generation && binding.peerNativeGeneration===observation.peer_native_generation &&
    binding.mapId===observation.map_id && binding.actorPhaseMask===observation.actor_phase_mask &&
    binding.peerPhaseMask===observation.peer_phase_mask;
}

async function existingPair(connection: PoolConnection, locked: Awaited<ReturnType<typeof lockedApprovals>>) {
  const leases: RowDataPacket[] = [];
  for (const approval of locked.approvals) {
    const [rows] = await connection.execute<RowDataPacket[]>(`SELECT *,UNIX_TIMESTAMP(issued_at)*1000 issued_ms,
      UNIX_TIMESTAMP(expires_at)*1000 expiry_ms FROM soul_activity_execution_lease
      WHERE activity_id=? AND activity_version=? FOR UPDATE`,[approval.activityId,approval.activityVersion]);
    if (rows[0]) leases.push(rows[0]);
  }
  if (!leases.length) return null;
  if (leases.length!==2) unavailable();
  const pairs: DuelPairLease[] = [];
  for (let i=0;i<2;i++) {
    const row = leases[i]!;
    const [markers] = await connection.execute<RowDataPacket[]>(`SELECT detail_json FROM soul_activity_event
      WHERE event_type='duel.pair.claimed' AND correlation_id=? AND soul_id=?`,[row.lease_id,row.soul_id]);
    if (markers.length!==1) unavailable();
    const pair = decode(decode(markers[0]!.detail_json).pair_json) as DuelPairLease;
    if (!pair || !Array.isArray(pair.bindings) || pair.bindings.length!==2 ||
        !matches(pair.bindings[i]!,row,locked.fresh[i]!) || row.adapter!=='duel' ||
        row.decision_id!==locked.approvals[i]!.decision.decision_id ||
        !['issued','acknowledged'].includes(String(row.state)) || Number(row.expiry_ms)<=Date.now() ||
        Number(row.expiry_ms)>locked.approvals[i]!.expiresAtMs) unavailable();
    pairs.push(pair);
  }
  if (lifeDigest(pairs[0])!==lifeDigest(pairs[1])) unavailable();
  const pair = pairs[0]!;
  if (pair.pair_id!==pair.bindings[0].pairId || pair.pair_id!==pair.bindings[1].pairId ||
      pair.bindings[0].peerLeaseId!==pair.bindings[1].leaseId || pair.bindings[1].peerLeaseId!==pair.bindings[0].leaseId ||
      pair.bindings[0].expiresAtMs!==pair.bindings[1].expiresAtMs || locked.rows.some(row=>row.plan_state!=='active')) unavailable();
  return {pair,leases};
}

export async function claimDuelPair(db: Pool, input: DuelPairClaim, cohort: ReadonlySet<number>): Promise<DuelPairLease> {
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const locked = await lockedApprovals(connection,input,cohort), prior = await existingPair(connection,locked);
    if (prior) { await connection.commit(); return prior.pair; } // Immutable expiry, never a renewal.
    if (locked.rows.some(row=>row.plan_state!=='approved')) unavailable();
    const pairId = crypto.randomUUID(), leaseIds = [crypto.randomUUID(),crypto.randomUUID()];
    for (let i=0;i<2;i++) {
      const a = locked.approvals[i]!, o = locked.fresh[i]!;
      await connection.execute(`INSERT INTO soul_activity_execution_lease(lease_id,activity_id,activity_version,decision_id,
        soul_id,adapter,target_id,boot_id,character_guid,actor_generation,state,expires_at)
        VALUES(?,?,?,?,?,'duel',?,?,?,?,'issued',FROM_UNIXTIME(?/1000))`, [leaseIds[i],a.activityId,a.activityVersion,
        a.decision.decision_id,a.soulId,o.peer_character_guid,input.boot_id,o.character_guid,o.actor_generation,locked.bound.expiresAtMs]);
      const [updated] = await connection.execute<any>("UPDATE soul_activity_plan SET state='active' WHERE activity_id=? AND version=? AND state='approved'",[a.activityId,a.activityVersion]);
      if (updated.affectedRows!==1) unavailable();
    }
    const bindings: DuelExecutionBinding[] = [];
    for (let i=0;i<2;i++) {
      const a=locked.approvals[i]!,o=locked.fresh[i]!;
      const [times]=await connection.execute<RowDataPacket[]>("SELECT UNIX_TIMESTAMP(issued_at)*1000 issued_ms FROM soul_activity_execution_lease WHERE lease_id=?",[leaseIds[i]]);
      bindings.push({pairId,leaseId:leaseIds[i]!,peerLeaseId:leaseIds[1-i]!,bootId:input.boot_id,
        soulId:a.soulId,peerSoulId:o.peer_soul_id,activityId:a.activityId,activityVersion:a.activityVersion,
        characterGuid:o.character_guid,peerCharacterGuid:o.peer_character_guid,actorGeneration:o.actor_generation,
        peerActorGeneration:o.peer_actor_generation,nativeGeneration:o.native_generation,peerNativeGeneration:o.peer_native_generation,
        mapId:o.map_id,actorPhaseMask:o.actor_phase_mask,peerPhaseMask:o.peer_phase_mask,issuedAtMs:Number(times[0]!.issued_ms),
        dispatchAuthorizedAtMs:0,expiresAtMs:locked.bound.expiresAtMs});
    }
    const pair:DuelPairLease={pair_id:pairId,bindings:bindings as [DuelExecutionBinding,DuelExecutionBinding]};
    for (const binding of bindings) {
      if (!await recordSoulActivity(connection,{eventType:'duel.pair.claimed',source:'coordination',soulId:binding.soulId,
        correlationId:binding.leaseId,summary:'Two independent approvals bound; no native duel observed.',
        detail:{pair_json:JSON.stringify(pair),native_outcome_observed:false}})) unavailable();
    }
    await connection.commit(); return pair;
  } catch(error) { await connection.rollback(); throw error; }
  finally { connection.release(); }
}

/** Atomic bilateral one-shot commit point. Partial authorization never commits. */
export async function authorizeDuelPairDispatch(db: Pool, input: DuelPairClaim & {pair_id:string}, cohort:ReadonlySet<number>): Promise<DuelPairLease> {
  const connection=await db.getConnection();
  try {
    await connection.beginTransaction();
    const locked=await lockedApprovals(connection,input,cohort), prior=await existingPair(connection,locked);
    if (!prior || prior.pair.pair_id!==input.pair_id || prior.leases.some(row=>row.state!=='issued')) unavailable();
    for (const binding of prior.pair.bindings) {
      const [updated]=await connection.execute<any>("UPDATE soul_activity_execution_lease SET state='acknowledged' WHERE lease_id=? AND state='issued'",[binding.leaseId]);
      if (updated.affectedRows!==1) unavailable();
      const marker=await recordSoulActivity(connection,{eventType:'duel.pair.dispatch_authorized',source:'coordination',soulId:binding.soulId,
        correlationId:binding.leaseId,summary:'One-shot bilateral duel dispatch authorized; native outcome unobserved.',
        detail:{pair_id:prior.pair.pair_id,native_outcome_observed:false}});
      if (!marker) unavailable();
      const [times]=await connection.execute<RowDataPacket[]>("SELECT UNIX_TIMESTAMP(occurred_at)*1000 authorized_ms FROM soul_activity_event WHERE event_id=?",[marker]);
      binding.dispatchAuthorizedAtMs=Number(times[0]!.authorized_ms);
      if (!Number.isSafeInteger(binding.dispatchAuthorizedAtMs) || binding.dispatchAuthorizedAtMs<binding.issuedAtMs ||
          binding.dispatchAuthorizedAtMs>=binding.expiresAtMs) unavailable();
    }
    await connection.commit(); return prior.pair;
  } catch(error) { await connection.rollback(); throw error; }
  finally { connection.release(); }
}

export function isContinuousDuelTerminal(event: SoulLifeEvent) {
  return event.source.identity==='worldserver.quest' && ['duel.completed','duel.failed'].includes(event.kind);
}

/** Before ingest takes its actor life lock, take BOTH original life locks in
 * stable order. Never infer the peer to lock from caller-authored receipt scope.
 * The two actors still submit separate self events and get separate appraisals.
 */
export async function lockDuelTerminalPair(connection: PoolConnection, event: SoulLifeEvent): Promise<DuelPairLease> {
  const [markers]=await connection.execute<RowDataPacket[]>(`SELECT detail_json FROM soul_activity_event
    WHERE event_type='duel.pair.claimed' AND correlation_id=? AND soul_id=?`,[String(event.payload.execution_lease_id??''),event.soul_id]);
  if (markers.length!==1) unavailable();
  const pair=decode(decode(markers[0]!.detail_json).pair_json) as DuelPairLease;
  if (!pair || !Array.isArray(pair.bindings) || pair.bindings.length!==2 ||
      pair.bindings.some(b=>!Number.isSafeInteger(b.soulId) || b.soulId<=0 || b.pairId!==pair.pair_id) ||
      pair.bindings[0].soulId>=pair.bindings[1].soulId ||
      !pair.bindings.some(b=>b.soulId===event.soul_id && b.leaseId===event.payload.execution_lease_id)) unavailable();
  const [runtime]=await connection.execute<RowDataPacket[]>("SELECT boot_id FROM soul_native_runtime WHERE singleton=1 FOR SHARE");
  if (runtime[0]?.boot_id!==event.source.boot_id) unavailable();
  for (const binding of pair.bindings) {
    const [life]=await connection.execute<RowDataPacket[]>("SELECT soul_id FROM soul_life_state WHERE soul_id=? FOR UPDATE",[binding.soulId]);
    if (!life[0]) unavailable();
  }
  return pair;
}

/** Existing event + inbox transaction owns commit. Only the event's own actor
 * is settled, never the peer on that actor's behalf. Late authentic pre-expiry
 * results survive the ordinary expiry sweep, but not a boot/body replacement.
 */
export async function settleDuelTerminal(connection: PoolConnection, event: SoulLifeEvent, pair: DuelPairLease) {
  const leases:RowDataPacket[]=[];
  for (const binding of pair.bindings) {
    const [rows]=await connection.execute<RowDataPacket[]>(`SELECT l.*,UNIX_TIMESTAMP(l.issued_at)*1000 issued_ms,
      UNIX_TIMESTAMP(l.expires_at)*1000 expiry_ms,p.character_guid mapped_guid,a.state plan_state,a.scope_json,
      a.parent_decision_id,d.result_json,e.payload_json,e.source_boot_id,e.actor_generation original_generation
      FROM soul_activity_execution_lease l JOIN soul_activity_plan a ON a.activity_id=l.activity_id AND a.version=l.activity_version
      JOIN soul_life_decision d ON d.decision_id=l.decision_id AND d.state='committed'
      JOIN soul_life_event e ON e.event_id=d.trigger_event_id JOIN soul_playerbot p ON p.soul_id=l.soul_id
      WHERE l.lease_id=? AND l.adapter='duel' FOR UPDATE`,[binding.leaseId]);
    const row=rows[0];
    const observation=row ? decode(row.payload_json)?.duel_observations?.find((o:any)=>o.peer_character_guid===binding.peerCharacterGuid) : null;
    if (!row || !observation || !DuelPeerObservationSchema.safeParse(observation).success ||
        !matches(binding,row,observation) || Number(row.mapped_guid)!==binding.characterGuid ||
        row.boot_id!==event.source.boot_id || row.source_boot_id!==event.source.boot_id ||
        Number(row.original_generation)!==binding.actorGeneration || row.decision_id!==row.parent_decision_id ||
        !['acknowledged','expired','completed','failed'].includes(String(row.state))) unavailable();
    const decision=SoulLifeDecisionSchema.parse(decode(row.result_json));
    if (!decision.activity || decision.activity.activity_id!==binding.activityId || decision.decision_id!==row.decision_id ||
        lifeDigest(decision.activity.scope)!==lifeDigest(decode(row.scope_json))) unavailable();
    if (event.kind==='duel.completed' && !['active','failed','completed'].includes(String(row.plan_state))) unavailable();
    const [markers]=await connection.execute<RowDataPacket[]>(`SELECT detail_json,UNIX_TIMESTAMP(occurred_at)*1000 authorized_ms
      FROM soul_activity_event WHERE event_type='duel.pair.dispatch_authorized' AND correlation_id=? AND soul_id=?`,[binding.leaseId,binding.soulId]);
    if (markers.length!==1 || decode(markers[0]!.detail_json).pair_id!==pair.pair_id) unavailable();
    binding.dispatchAuthorizedAtMs=Number(markers[0]!.authorized_ms);
    leases.push(row);
  }
  const index=pair.bindings[0].soulId===event.soul_id?0:1;
  const receipts=validateDuelTerminal({event,bindings:[pair.bindings[index]!,pair.bindings[1-index]!],nowMs:Date.now()});
  for (let i=0;i<2;i++) {
    const existing=leases[i]!;
    if (existing.terminal_event_id) {
      const [terminal]=await connection.execute<RowDataPacket[]>("SELECT event_kind,payload_json FROM soul_life_event WHERE event_id=? FOR UPDATE",[existing.terminal_event_id]);
      if (terminal[0]?.event_kind!==event.kind ||
          lifeDigest(decode(terminal[0]?.payload_json)?.duel_receipt)!==lifeDigest(receipts[i===index?0:1])) unavailable();
    }
  }
  const binding=pair.bindings[index]!,row=leases[index]!;
  if (row.terminal_event_id===event.event_id) return;
  const state=event.kind==='duel.completed'?'completed':'failed';
  const [updated]=await connection.execute<any>(`UPDATE soul_activity_execution_lease SET state=?,terminal_event_id=?
    WHERE lease_id=? AND state IN ('acknowledged','expired') AND terminal_event_id IS NULL`,[state,event.event_id,binding.leaseId]);
  if (updated.affectedRows!==1) unavailable();
  await connection.execute(`UPDATE soul_activity_plan SET state=?,terminal_event_id=?
    WHERE activity_id=? AND version=? AND state IN ('active','failed')`,[state,event.event_id,binding.activityId,binding.activityVersion]);
  await connection.execute("UPDATE soul_life_state SET active_activity_id=NULL WHERE soul_id=? AND active_activity_id=?",[binding.soulId,binding.activityId]);
}
