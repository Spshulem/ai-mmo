import { z } from "zod";
import type { Pool, PoolConnection, RowDataPacket } from "mysql2/promise";
import { recordSoulActivity } from "../activity.ts";
import { lifeDigest, SoulLifeDecisionSchema, SoulLifeEventSchema, type SoulLifeEvent } from "./continuous-life.ts";
import type { DungeonConsent } from "./dungeon-consent.ts";
import { dungeonEncounterIdentity, DungeonEncounterObservationSchema, DungeonEncounterOfferSchema,
  validateDungeonEncounterConsentSet } from "./dungeon-encounter-consent.ts";

const uuid=z.string().uuid(), integer=z.number().int().safe().positive();
export const DungeonEncounterClaimSchema=z.object({boot_id:uuid,fresh_event_ids:z.array(uuid).length(5)
  .refine(ids=>new Set(ids).size===5)}).strict();
const ClaimSchema=DungeonEncounterClaimSchema;
export type DungeonEncounterClaim=z.infer<typeof ClaimSchema>;
export const DungeonEncounterRunSchema=z.object({boot_id:uuid,encounter_id:uuid,
  execution_available:z.literal(false),expires_at_ms:integer,
  bindings:z.array(z.object({lease_id:uuid,soul_id:integer,activity_id:uuid,activity_version:integer,
    decision_id:uuid,observation:DungeonEncounterObservationSchema}).strict()).length(5),
}).strict().refine(run=>run.bindings.every((b,i,a)=>i===0||b.soul_id>a[i-1]!.soul_id) &&
  new Set(run.bindings.map(b=>b.lease_id)).size===5 && new Set(run.bindings.map(b=>b.activity_id)).size===5 &&
  new Set(run.bindings.map(b=>b.decision_id)).size===5 && DungeonEncounterOfferSchema.safeParse({
    encounter_id:run.encounter_id,boot_id:run.boot_id,window_start_ms:run.expires_at_ms-120000,
    expires_at_ms:run.expires_at_ms,members:run.bindings.map(b=>({soul_id:b.soul_id,observation:b.observation})),
    execution_available:false,evidence_source:"persisted_native_encounter_roster"}).success);
export type DungeonEncounterRun=z.infer<typeof DungeonEncounterRunSchema>;
export class DungeonEncounterClaimError extends Error {
  constructor(){super("dungeon_encounter_unavailable");}
}
const deny=():never=>{throw new DungeonEncounterClaimError();};
const decode=(raw:unknown):any=>typeof raw==="string" ? JSON.parse(raw) : raw;
function eventFrom(row:RowDataPacket):SoulLifeEvent {
  return SoulLifeEventSchema.parse({event_id:row.event_id,soul_id:Number(row.actor_soul_id),
    source:{kind:row.source_kind,identity:row.source_identity,boot_id:row.source_boot_id},
    dedupe_key:row.dedupe_key,kind:row.event_kind,actor_soul_id:Number(row.actor_soul_id),
    actor_generation:Number(row.actor_generation),occurred_at_ms:Number(row.occurred_at_ms),
    observed_at_ms:Number(row.observed_at_ms),audience:row.audience,authority:row.authority,
    payload_version:Number(row.payload_version),payload:decode(row.payload_json)});
}
const identity=(raw:unknown)=>lifeDigest(dungeonEncounterIdentity(DungeonEncounterObservationSchema.parse(raw)));

async function lockedSet(c:PoolConnection,input:DungeonEncounterClaim,cohort:ReadonlySet<number>) {
  if(cohort.size!==100||[...cohort].some(id=>!Number.isSafeInteger(id)||id<=0))deny();
  const [runtime]=await c.execute<RowDataPacket[]>("SELECT boot_id FROM soul_native_runtime WHERE singleton=1 FOR SHARE");
  if(runtime[0]?.boot_id!==input.boot_id)deny();
  const fresh:SoulLifeEvent[]=[];
  for(const id of input.fresh_event_ids){
    const [rows]=await c.execute<RowDataPacket[]>("SELECT * FROM soul_life_event WHERE event_id=?",[id]);
    if(!rows[0])deny();fresh.push(eventFrom(rows[0]!));
  }
  fresh.sort((a,b)=>a.soul_id-b.soul_id);
  if(new Set(fresh.map(e=>e.soul_id)).size!==5||fresh.some(e=>!cohort.has(e.soul_id)))deny();
  // Cancellation/appraisal use these same owner locks. All five precede any
  // plan/lease locks; reversed concurrent callers cannot claim partial parties.
  const activities:string[]=[];
  for(const e of fresh){
    const [rows]=await c.execute<RowDataPacket[]>(
      "SELECT active_activity_id FROM soul_life_state WHERE soul_id=? FOR UPDATE",[e.soul_id]);
    if(!rows[0]?.active_activity_id)deny();activities.push(String(rows[0]!.active_activity_id));
  }
  const approvals:DungeonConsent[]=[],plans:RowDataPacket[]=[];
  for(let i=0;i<5;i++){
    const e=fresh[i]!,o=DungeonEncounterObservationSchema.parse(e.payload.dungeon_encounter_observation);
    // Current locking read, not this transaction's earlier MVCC snapshot.
    // A newer malformed/missing target denies; distance alone does not revoke.
    const [latest]=await c.execute<RowDataPacket[]>(`SELECT * FROM soul_life_event
      WHERE source_kind='native' AND source_identity='worldserver.quest' AND source_boot_id=?
        AND actor_soul_id=? AND event_kind='quest.snapshot' AND audience='self' AND authority='observed'
      ORDER BY occurred_at_ms DESC,observed_at_ms DESC,event_id DESC LIMIT 1 FOR UPDATE`,[input.boot_id,e.soul_id]);
    if(!latest[0])deny();const current=eventFrom(latest[0]!);
    if(current.actor_generation!==e.actor_generation || current.occurred_at_ms<e.occurred_at_ms ||
        current.occurred_at_ms>current.observed_at_ms || current.observed_at_ms>Date.now() ||
        identity(current.payload.dungeon_encounter_observation)!==identity(o))deny();
    const [rows]=await c.execute<RowDataPacket[]>(`SELECT e.*,a.activity_id,a.version,a.state plan_state,
      a.scope_json,a.parent_decision_id,UNIX_TIMESTAMP(a.expires_at)*1000 expiry_ms,
      d.model,d.result_json,d.result_hash,UNIX_TIMESTAMP(d.committed_at)*1000 committed_ms,p.character_guid
      FROM soul_activity_plan a JOIN soul_life_decision d ON d.decision_id=a.parent_decision_id AND d.soul_id=a.soul_id AND d.state='committed'
      JOIN soul_life_event e ON e.event_id=d.trigger_event_id JOIN soul_playerbot p ON p.soul_id=a.soul_id
      JOIN acore_characters.characters body ON body.guid=p.character_guid AND body.online=1
      WHERE a.activity_id=? AND a.soul_id=? AND a.adapter='dungeon_encounter'
        AND a.state IN ('approved','active') AND a.expires_at>NOW(3) FOR UPDATE`,[activities[i],e.soul_id]);
    const row=rows[0];if(!row||Number(row.character_guid)!==o.instance.character_guid)deny();
    const decision=SoulLifeDecisionSchema.parse(decode(row!.result_json));
    if(!decision.activity||decision.activity.activity_id!==row!.activity_id||decision.decision_id!==row!.parent_decision_id||
        lifeDigest(decision)!==row!.result_hash||lifeDigest(decision.activity.scope)!==lifeDigest(decode(row!.scope_json)))deny();
    const [other]=await c.execute<RowDataPacket[]>(`SELECT lease_id FROM soul_activity_execution_lease
      WHERE soul_id=? AND (activity_id<>? OR activity_version<>?) AND state IN ('issued','acknowledged') AND expires_at>NOW(3) FOR UPDATE`,
    [e.soul_id,activities[i],Number(row!.version)]);if(other.length)deny();
    approvals.push({soulId:e.soul_id,activityId:String(row!.activity_id),activityVersion:Number(row!.version),
      event:eventFrom(row!),decision,model:String(row!.model),state:"approved",committedAtMs:Number(row!.committed_ms),
      expiresAtMs:Math.min(Number(row!.expiry_ms),Number(row!.committed_ms)+decision.activity!.expires_after_ms)});
    plans.push(row!);
  }
  return {fresh,approvals,plans,bound:validateDungeonEncounterConsentSet({approvals,fresh,cohort,
    bootId:input.boot_id,nowMs:Date.now()})};
}

/** Dormant until native transport/motor integration. A database claim or
 * dispatch marker is not native admission, action-hours or gameplay success. */
async function transaction(db:Pool,raw:DungeonEncounterClaim,cohort:ReadonlySet<number>,dispatchId?:string) {
  const input=ClaimSchema.parse(raw);if(dispatchId!==undefined)uuid.parse(dispatchId);
  const c=await db.getConnection();
  try{
    await c.beginTransaction();const locked=await lockedSet(c,input,cohort),prior:RowDataPacket[]=[];
    for(const a of locked.approvals){
      const [rows]=await c.execute<RowDataPacket[]>(`SELECT *,UNIX_TIMESTAMP(expires_at)*1000 expiry_ms
        FROM soul_activity_execution_lease WHERE activity_id=? AND activity_version=? FOR UPDATE`,[a.activityId,a.activityVersion]);
      if(rows.length>1)deny();if(rows[0])prior.push(rows[0]);
    }
    let run:DungeonEncounterRun;
    if(prior.length){
      if(prior.length!==5||locked.plans.some(p=>p.plan_state!=="active"))deny();
      const runs:DungeonEncounterRun[]=[];
      for(let i=0;i<5;i++){
        const row=prior[i]!,a=locked.approvals[i]!,o=DungeonEncounterObservationSchema.parse(locked.fresh[i]!.payload.dungeon_encounter_observation);
        if(row.state!=="issued"||row.adapter!=="dungeon_encounter"||row.boot_id!==input.boot_id||
            row.decision_id!==a.decision.decision_id||Number(row.soul_id)!==a.soulId||
            Number(row.character_guid)!==o.instance.character_guid||Number(row.actor_generation)!==o.instance.actor_generation||
            Number(row.target_id)!==o.target.entry||Number(row.expiry_ms)<=Date.now()||Number(row.expiry_ms)>a.expiresAtMs)deny();
        const [markers]=await c.execute<RowDataPacket[]>(`SELECT detail_json FROM soul_activity_event
          WHERE event_type='dungeon.encounter.claimed' AND correlation_id=? AND soul_id=? FOR UPDATE`,[row.lease_id,a.soulId]);
        if(markers.length!==1)deny();const stored=DungeonEncounterRunSchema.parse(decode(decode(markers[0]!.detail_json).run_json));
        const b=stored.bindings[i];
        if(stored.boot_id!==input.boot_id||stored.encounter_id!==locked.bound.encounterId||
            stored.expires_at_ms!==Number(row.expiry_ms)||!b||b.lease_id!==row.lease_id||b.soul_id!==a.soulId||
            b.activity_id!==a.activityId||b.activity_version!==a.activityVersion||b.decision_id!==a.decision.decision_id||
            identity(b.observation)!==identity(o))deny();runs.push(stored);
      }
      if(runs.some(r=>lifeDigest(r)!==lifeDigest(runs[0])))deny();run=runs[0]!;
    }else{
      if(dispatchId!==undefined||locked.plans.some(p=>p.plan_state!=="approved"))deny();
      run=DungeonEncounterRunSchema.parse({boot_id:input.boot_id,encounter_id:locked.bound.encounterId,
        execution_available:false,expires_at_ms:locked.bound.expiresAtMs,bindings:locked.approvals.map((a,i)=>({
          lease_id:crypto.randomUUID(),soul_id:a.soulId,activity_id:a.activityId,activity_version:a.activityVersion,
          decision_id:a.decision.decision_id,observation:locked.fresh[i]!.payload.dungeon_encounter_observation}))});
      for(const b of run.bindings){
        await c.execute(`INSERT INTO soul_activity_execution_lease(lease_id,activity_id,activity_version,decision_id,
          soul_id,adapter,target_id,boot_id,character_guid,actor_generation,state,expires_at)
          VALUES(?,?,?,?,?,'dungeon_encounter',?,?,?,?,'issued',FROM_UNIXTIME(?/1000))`,
        [b.lease_id,b.activity_id,b.activity_version,b.decision_id,b.soul_id,b.observation.target.entry,input.boot_id,
          b.observation.instance.character_guid,b.observation.instance.actor_generation,run.expires_at_ms]);
        const [updated]=await c.execute<any>(`UPDATE soul_activity_plan SET state='active'
          WHERE activity_id=? AND version=? AND state='approved'`,[b.activity_id,b.activity_version]);
        if(updated.affectedRows!==1)deny();
      }
      for(const b of run.bindings)if(!await recordSoulActivity(c,{eventType:"dungeon.encounter.claimed",source:"coordination",
        soulId:b.soul_id,correlationId:b.lease_id,summary:"Five independent encounter consents claimed; native execution unobserved.",
        detail:{run_json:JSON.stringify(run),native_outcome_observed:false}}))deny();
    }
    let dispatch:string|undefined;
    if(dispatchId!==undefined){
      if(dispatchId!==run.encounter_id)deny();dispatch=crypto.randomUUID();
      for(const b of run.bindings){
        const [updated]=await c.execute<any>(`UPDATE soul_activity_execution_lease SET state='acknowledged'
          WHERE lease_id=? AND state='issued' AND expires_at>NOW(3)`,[b.lease_id]);if(updated.affectedRows!==1)deny();
        if(!await recordSoulActivity(c,{eventType:"dungeon.encounter.dispatch_committed",source:"coordination",
          soulId:b.soul_id,correlationId:b.lease_id,summary:"One-shot five-owner dispatch committed; native execution unobserved.",
          detail:{dispatch_id:dispatch,boot_id:input.boot_id,run_json:JSON.stringify(run),native_outcome_observed:false}}))deny();
      }
    }
    await c.commit();return {run,dispatch_id:dispatch,native_execution_observed:false as const};
  }catch(error){await c.rollback();throw error;}finally{c.release();}
}
export async function claimDungeonEncounter(db:Pool,input:DungeonEncounterClaim,cohort:ReadonlySet<number>){
  return (await transaction(db,input,cohort)).run;
}
export async function commitDungeonEncounterDispatch(db:Pool,input:DungeonEncounterClaim,cohort:ReadonlySet<number>,encounterId:string){
  const result=await transaction(db,input,cohort,encounterId);
  if(!result.dispatch_id)deny();
  return {...result,dispatch_id:result.dispatch_id!};
}
