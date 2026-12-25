import {z} from "zod";
import type {Pool,PoolConnection,RowDataPacket} from "mysql2/promise";
import {recordSoulActivity} from "../activity.ts";
import {lifeDigest,SoulLifeDecisionSchema,SoulLifeEventSchema,type SoulLifeEvent} from "./continuous-life.ts";
import {DungeonLootOfferSchema,DungeonLootOriginSchema,validateDungeonLootConsent} from "./dungeon-loot-consent.ts";
import {validateFreshDungeonLootRead,DungeonLootRosterSchema} from "./dungeon-loot-observation.ts";
import {encodeDungeonLoot} from "./dungeon-loot-transport.ts";
export {DungeonLootReadSchema,validateFreshDungeonLootRead} from "./dungeon-loot-observation.ts";
import {DungeonEncounterRunSchema} from "./dungeon-encounter-store.ts";
import {settleDungeonEncounterTerminal} from "./dungeon-encounter-terminal-store.ts";
import { fixedCohortSize } from "../jev.ts";

const id=z.number().int().safe().positive().max(0xffffffff),epoch=z.number().int().safe().nonnegative(),uuid=z.string().uuid();
export const DungeonLootClaimSchema=z.object({boot_id:uuid,soul_id:id,fresh_event_id:uuid}).strict();
export const DungeonLootLeaseSchema=z.object({lease_id:uuid,activity_id:uuid,activity_version:epoch.refine(n=>n>0),
  decision_id:uuid,soul_id:id,adapter:z.literal("dungeon_loot"),offer:DungeonLootOfferSchema,
  member_character_guids:DungeonLootRosterSchema,
  expires_at_ms:epoch,execution_available:z.literal(false),native_execution_observed:z.literal(false),
}).strict().refine(l=>l.soul_id===l.offer.soul_id&&l.expires_at_ms<=l.offer.expires_at_ms&&
  l.expires_at_ms>l.offer.observed_at_ms&&l.lease_id!==l.offer.defeat_lease_id&&
  l.member_character_guids.includes(l.offer.character_guid));
export type DungeonLootLease=z.infer<typeof DungeonLootLeaseSchema>;
export class DungeonLootClaimError extends Error{constructor(){super("dungeon_loot_unavailable");}}
const deny=():never=>{throw new DungeonLootClaimError();};
const decode=(raw:unknown):any=>typeof raw==="string"?JSON.parse(raw):raw;
function eventFrom(row:RowDataPacket):SoulLifeEvent{
  return SoulLifeEventSchema.parse({event_id:row.event_id,soul_id:Number(row.actor_soul_id),
    source:{kind:row.source_kind,identity:row.source_identity,boot_id:row.source_boot_id},dedupe_key:row.dedupe_key,
    kind:row.event_kind,actor_soul_id:row.actor_soul_id==null?null:Number(row.actor_soul_id),
    actor_generation:row.actor_generation==null?null:Number(row.actor_generation),occurred_at_ms:Number(row.occurred_at_ms),
    observed_at_ms:Number(row.observed_at_ms),audience:row.audience,authority:row.authority,
    payload_version:Number(row.payload_version),payload:decode(row.payload_json)});
}
async function lockedApproval(c:PoolConnection,input:{boot_id:string,soul_id:number,fresh_event_id?:string},cohort:ReadonlySet<number>,locking=true){
  if(cohort.size!==fixedCohortSize()||!cohort.has(input.soul_id)||[...cohort].some(n=>!Number.isSafeInteger(n)||n<=0||n>0xffffffff))deny();
  const lock=locking?" FOR UPDATE":"";
  const share=locking?" FOR SHARE":"";
  const [runtime]=await c.execute<RowDataPacket[]>(`SELECT boot_id FROM soul_native_runtime WHERE singleton=1${share}`);
  const [life]=await c.execute<RowDataPacket[]>(`SELECT active_activity_id FROM soul_life_state WHERE soul_id=?${lock}`,[input.soul_id]);
  if(runtime[0]?.boot_id!==input.boot_id||!life[0]?.active_activity_id)deny();
  const [plans]=await c.execute<RowDataPacket[]>(`SELECT e.*,a.activity_id,a.version,a.state plan_state,a.scope_json,
    a.parent_decision_id,UNIX_TIMESTAMP(a.expires_at)*1000 plan_expiry_ms,d.model,d.result_json,d.result_hash,
    UNIX_TIMESTAMP(d.committed_at)*1000 committed_ms,p.character_guid mapped_guid
    FROM soul_activity_plan a JOIN soul_life_decision d ON d.decision_id=a.parent_decision_id
      AND d.soul_id=a.soul_id AND d.state='committed'
    JOIN soul_life_event e ON e.event_id=d.trigger_event_id AND e.actor_soul_id=a.soul_id
    JOIN soul_playerbot p ON p.soul_id=a.soul_id JOIN acore_characters.characters ch ON ch.guid=p.character_guid AND ch.online=1
    WHERE a.activity_id=? AND a.soul_id=? AND a.adapter='dungeon_loot' AND a.state IN ('approved','active')
      AND a.expires_at>NOW(3)${lock}`,[life[0]!.active_activity_id,input.soul_id]);
  if(plans.length!==1)deny();
  const p=plans[0]!,e=eventFrom(p),d=SoulLifeDecisionSchema.parse(decode(p.result_json));
  const offer=DungeonLootOfferSchema.parse(e.payload.dungeon_loot_offer);
  if(!d.activity||lifeDigest(d)!==p.result_hash||d.decision_id!==p.parent_decision_id||d.activity.activity_id!==p.activity_id||
      lifeDigest(d.activity.scope)!==lifeDigest(decode(p.scope_json))||Number(p.mapped_guid)!==offer.character_guid)deny();
  const expiry=Math.min(Number(p.plan_expiry_ms),Number(p.committed_ms)+d.activity!.expires_after_ms,offer.expires_at_ms);
  const approval=validateDungeonLootConsent({decision:d,event:e,model:String(p.model),state:"approved",
    activityId:String(p.activity_id),activityVersion:Number(p.version),committedAtMs:Number(p.committed_ms),expiresAtMs:expiry,
    bootId:input.boot_id,characterGuid:Number(p.mapped_guid),nativeGeneration:offer.native_generation,
    actorGeneration:Number(p.actor_generation),cohort,nowMs:Date.now()});
  // Must already be a settled own attributed kill. Reuse the production
  // terminal validator idempotently; never turn an unvalidated source into it.
  const [origins]=await c.execute<RowDataPacket[]>(`SELECT e.*,m.detail_json FROM soul_activity_execution_lease l
    JOIN soul_activity_event m ON m.correlation_id=l.lease_id AND m.soul_id=l.soul_id AND m.event_type='dungeon.encounter.claimed'
    JOIN soul_life_event e ON e.event_id=l.terminal_event_id
    WHERE l.lease_id=? AND l.soul_id=? AND l.adapter='dungeon_encounter' AND l.state='failed'
      AND l.terminal_event_id=?${lock}`,[offer.defeat_lease_id,input.soul_id,offer.source_event_id]);
  if(origins.length!==1)deny();
  const source=eventFrom(origins[0]!);
  if(locking)await settleDungeonEncounterTerminal(c,source);
  const run=DungeonEncounterRunSchema.parse(decode(decode(origins[0]!.detail_json).run_json));
  const roster=run.bindings.map(b=>b.observation.instance.character_guid).sort((a,b)=>a-b);
  if(e.kind==="quest.snapshot"){
    const origin=DungeonLootOriginSchema.parse(e.payload.dungeon_loot_origin),b=run.bindings.find(b=>b.lease_id===offer.defeat_lease_id);
    if(!b||lifeDigest(origin.event)!==lifeDigest(source)||lifeDigest(origin.member_character_guids)!==lifeDigest(roster)||
        origin.map_id!==b.observation.instance.map_id||origin.instance_id!==b.observation.instance.instance_id||
        origin.group_guid!==b.observation.instance.group_guid||origin.phase_mask!==b.observation.instance.actor_phase_mask||
        origin.target_phase_mask!==b.observation.target.phase_mask)deny();
  }else if(lifeDigest(source)!==lifeDigest(e))deny();
  // Lock/read the latest snapshot, even if malformed or missing this corpse.
  // An older caller-selected read must not repair newer contradictory facts.
  const [reads]=await c.execute<RowDataPacket[]>(`SELECT * FROM soul_life_event
    WHERE actor_soul_id=? AND source_kind='native' AND source_identity='worldserver.quest'
      AND source_boot_id=? AND event_kind='quest.snapshot' AND audience='self' AND authority='observed'
    ORDER BY occurred_at_ms DESC,observed_at_ms DESC,event_id DESC LIMIT 1${share}`,[input.soul_id,input.boot_id]);
  if(!reads[0]||(input.fresh_event_id!==undefined&&reads[0].event_id!==input.fresh_event_id))deny();
  const fresh=eventFrom(reads[0]!);validateFreshDungeonLootRead(fresh,offer,roster,Date.now());
  const [other]=await c.execute<RowDataPacket[]>(`SELECT lease_id FROM soul_activity_execution_lease
    WHERE soul_id=? AND state IN ('issued','acknowledged') AND expires_at>NOW(3)
      AND NOT(activity_id=? AND activity_version=?)${lock}`,[input.soul_id,p.activity_id,p.version]);
  if(other.length)deny();
  return {p,offer:approval.offer,expiry,fresh,roster};
}

async function transaction(db:Pool,raw:{boot_id:string,soul_id:number,fresh_event_id?:string},cohort:ReadonlySet<number>,dispatchLease?:string){
  const input=(dispatchLease===undefined?DungeonLootClaimSchema:DungeonLootClaimSchema.partial({fresh_event_id:true})).parse(raw);
  if(dispatchLease!==undefined&&!uuid.safeParse(dispatchLease).success)deny();
  const c=await db.getConnection();try{
    await c.beginTransaction();const {p,offer,expiry,fresh,roster}=await lockedApproval(c,input,cohort);
    const [prior]=await c.execute<RowDataPacket[]>(`SELECT *,UNIX_TIMESTAMP(expires_at)*1000 expiry_ms
      FROM soul_activity_execution_lease WHERE activity_id=? AND activity_version=? FOR UPDATE`,[p.activity_id,p.version]);
    let lease:DungeonLootLease;
    if(prior.length){
      if(prior.length!==1)deny();const row=prior[0]!;
      if(row.state!=="issued"||row.terminal_event_id||row.adapter!=="dungeon_loot"||row.boot_id!==offer.boot_id||
          row.decision_id!==p.parent_decision_id||Number(row.soul_id)!==offer.soul_id||
          Number(row.character_guid)!==offer.character_guid||Number(row.actor_generation)!==offer.actor_generation||
          Number(row.target_id)!==offer.target_entry||Number(row.expiry_ms)!==expiry)deny();
      const [markers]=await c.execute<RowDataPacket[]>(`SELECT detail_json FROM soul_activity_event
        WHERE event_type='dungeon.loot.claimed' AND correlation_id=? AND soul_id=? FOR UPDATE`,[row.lease_id,offer.soul_id]);
      if(markers.length!==1)deny();lease=DungeonLootLeaseSchema.parse(decode(decode(markers[0]!.detail_json).lease_json));
      if(lease.lease_id!==row.lease_id||lease.activity_id!==p.activity_id||lease.activity_version!==Number(p.version)||
          lease.decision_id!==p.parent_decision_id||lease.expires_at_ms!==expiry||lifeDigest(lease.offer)!==lifeDigest(offer)||
          lifeDigest(lease.member_character_guids)!==lifeDigest(roster))deny();
    }else{
      if(dispatchLease!==undefined||p.plan_state!=="approved")deny();
      lease=DungeonLootLeaseSchema.parse({lease_id:crypto.randomUUID(),activity_id:p.activity_id,activity_version:Number(p.version),
        decision_id:p.parent_decision_id,soul_id:input.soul_id,adapter:"dungeon_loot",offer,expires_at_ms:expiry,
        member_character_guids:roster,execution_available:false,native_execution_observed:false});
      await c.execute(`INSERT INTO soul_activity_execution_lease(lease_id,activity_id,activity_version,decision_id,
        soul_id,adapter,target_id,boot_id,character_guid,actor_generation,state,expires_at)
        VALUES(?,?,?,?,?,'dungeon_loot',?,?,?,?,'issued',FROM_UNIXTIME(?/1000))`,
      [lease.lease_id,lease.activity_id,lease.activity_version,lease.decision_id,lease.soul_id,offer.target_entry,
        offer.boot_id,offer.character_guid,offer.actor_generation,expiry]);
      const [update]=await c.execute<any>("UPDATE soul_activity_plan SET state='active' WHERE activity_id=? AND version=? AND state='approved'",[p.activity_id,p.version]);
      if(update.affectedRows!==1||!await recordSoulActivity(c,{eventType:"dungeon.loot.claimed",source:"coordination",
        soulId:lease.soul_id,correlationId:lease.lease_id,summary:"Independent finite loot choice claimed; native storage unobserved.",
        detail:{lease_json:JSON.stringify(lease),native_outcome_observed:false}}))deny();
    }
    if(dispatchLease!==undefined){
      if(dispatchLease!==lease.lease_id)deny();
      const encoded=encodeDungeonLoot(lease);
      const [update]=await c.execute<any>("UPDATE soul_activity_execution_lease SET state='acknowledged' WHERE lease_id=? AND state='issued' AND expires_at>NOW(3)",[lease.lease_id]);
      if(update.affectedRows!==1||!await recordSoulActivity(c,{eventType:"dungeon.loot.dispatch_committed",source:"coordination",
        soulId:lease.soul_id,correlationId:lease.lease_id,summary:"One-shot exact slot request committed; inventory custody unobserved.",
        detail:{lease_json:JSON.stringify(lease),fresh_event_id:fresh.event_id,wire:encoded.wire,
          wire_hash:lifeDigest(encoded.wire),native_outcome_observed:false}}))deny();
    }
    await c.commit();return lease;
  }catch(error){await c.rollback();throw error;}finally{c.release();}
}
// Dormant until authenticated native observation/transport and custody hooks
// exist. Gated production routes call these; no native operation is performed.
export const claimDungeonLoot=(db:Pool,input:z.infer<typeof DungeonLootClaimSchema>,cohort:ReadonlySet<number>)=>transaction(db,input,cohort);
export const authorizeDungeonLootDispatch=(db:Pool,input:{boot_id:string,soul_id:number,fresh_event_id?:string,lease_id:string},cohort:ReadonlySet<number>)=>
  transaction(db,{boot_id:input.boot_id,soul_id:input.soul_id,fresh_event_id:input.fresh_event_id},cohort,input.lease_id);

/** Bounded persisted choices only. No model invocation, permission grant,
 * lease renewal or pickup of an acknowledged/partially consumed dispatch. */
export async function listDungeonLootCandidates(db:Pool,bootId:string,cohort:ReadonlySet<number>){
  if(!uuid.safeParse(bootId).success||cohort.size!==fixedCohortSize()||
    [...cohort].some(n=>!Number.isSafeInteger(n)||n<=0||n>0xffffffff))return [];
  const [rows]=await db.query<RowDataPacket[]>(`SELECT a.activity_id,a.version activity_version,a.soul_id,
      p.character_guid,e.actor_generation,f.event_id fresh_event_id
    FROM soul_activity_plan a
    JOIN soul_life_state s ON s.soul_id=a.soul_id AND s.active_activity_id=a.activity_id
    JOIN soul_life_decision d ON d.decision_id=a.parent_decision_id AND d.soul_id=a.soul_id
      AND d.state='committed' AND d.model='gpt-5.6-luna'
    JOIN soul_life_event e ON e.event_id=d.trigger_event_id AND e.source_boot_id=?
    JOIN soul_native_runtime r ON r.singleton=1 AND r.boot_id=e.source_boot_id
    JOIN soul_playerbot p ON p.soul_id=a.soul_id
    JOIN acore_characters.characters body ON body.guid=p.character_guid AND body.online=1
    JOIN soul_life_event f ON f.event_id=(SELECT latest.event_id FROM soul_life_event latest
      WHERE latest.actor_soul_id=a.soul_id AND latest.source_kind='native' AND latest.source_identity='worldserver.quest'
        AND latest.source_boot_id=r.boot_id AND latest.event_kind='quest.snapshot' AND latest.audience='self' AND latest.authority='observed'
      ORDER BY latest.occurred_at_ms DESC,latest.observed_at_ms DESC,latest.event_id DESC LIMIT 1)
    LEFT JOIN soul_activity_execution_lease l ON l.activity_id=a.activity_id AND l.activity_version=a.version
    WHERE a.adapter='dungeon_loot' AND a.state IN ('approved','active') AND a.expires_at>NOW(3)
      AND CAST(JSON_UNQUOTE(JSON_EXTRACT(e.payload_json,'$.dungeon_loot_offer.expires_at_ms')) AS UNSIGNED)>UNIX_TIMESTAMP(NOW(3))*1000
      AND f.occurred_at_ms BETWEEN UNIX_TIMESTAMP(NOW(3))*1000-5000 AND UNIX_TIMESTAMP(NOW(3))*1000
      AND ((a.state='approved' AND l.lease_id IS NULL) OR
        (a.state='active' AND l.state='issued' AND l.boot_id=r.boot_id AND l.expires_at>NOW(3) AND l.terminal_event_id IS NULL))
      AND a.soul_id IN (${[...cohort].map(()=>"?").join(",")})
    ORDER BY a.expires_at,a.soul_id LIMIT 10`,[bootId,...cohort]);
  return rows.map(row=>({boot_id:bootId,activity_id:String(row.activity_id),activity_version:Number(row.activity_version),
    soul_id:Number(row.soul_id),character_guid:Number(row.character_guid),actor_generation:Number(row.actor_generation),
    fresh_event_id:String(row.fresh_event_id)}));
}

export const DungeonLootCurrentSchema=z.object({boot_id:uuid,soul_id:id,lease_id:uuid,
  wire:z.string().min(1).max(1024).regex(/^[\x20-\x7e]+$/)}).strict();
export type DungeonLootCurrent=z.infer<typeof DungeonLootCurrentSchema>;
export const DungeonLootNativeCurrentSchema=DungeonLootCurrentSchema.omit({soul_id:true}).extend({character_guid:id}).strict();
/** Native identifies only its own mapped body. Neither caller nor model may
 * substitute a soul identifier to bypass persisted mapping/cohort checks. */
export async function currentDungeonLootNative(db:Pool,raw:z.infer<typeof DungeonLootNativeCurrentSchema>,cohort:ReadonlySet<number>){
  const parsed=DungeonLootNativeCurrentSchema.safeParse(raw);
  if(!parsed.success||cohort.size!==fixedCohortSize()||[...cohort].some(n=>!Number.isSafeInteger(n)||n<=0||n>0xffffffff))return false;
  const input=parsed.data;try{
    const [rows]=await db.execute<RowDataPacket[]>(`SELECT soul_id FROM soul_activity_execution_lease
      WHERE lease_id=? AND boot_id=? AND character_guid=? AND adapter='dungeon_loot'
        AND state='acknowledged' AND terminal_event_id IS NULL AND expires_at>NOW(3)
        AND soul_id IN (${[...cohort].map(()=>"?").join(",")}) LIMIT 2`,
    [input.lease_id,input.boot_id,input.character_guid,...cohort]);
    return rows.length===1&&await currentDungeonLoot(db,{boot_id:input.boot_id,lease_id:input.lease_id,
      wire:input.wire,soul_id:Number(rows[0]!.soul_id)},cohort);
  }catch{return false;}
}
const consumedDetail=(input:DungeonLootCurrent)=>({boot_id:input.boot_id,wire_hash:lifeDigest(input.wire),
  native_outcome_observed:false});
/** One own Luna approval only, never the party's combat permission. Currency
 * rereads the newest own observation; it cannot extend the defeat deadline.
 * These dormant functions do not perform or authorize an HTTP/native action. */
async function lockedCurrent(c:PoolConnection,input:DungeonLootCurrent,cohort:ReadonlySet<number>,locking=true){
  const {p,offer,expiry,roster}=await lockedApproval(c,input,cohort,locking);
  const lock=locking?" FOR UPDATE":"";
  const [rows]=await c.execute<RowDataPacket[]>(`SELECT l.*,UNIX_TIMESTAMP(l.expires_at)*1000 expiry_ms,
    m.detail_json claim_detail,x.detail_json dispatch_detail
    FROM soul_activity_execution_lease l
    JOIN soul_activity_event m ON m.correlation_id=l.lease_id AND m.soul_id=l.soul_id AND m.event_type='dungeon.loot.claimed'
    JOIN soul_activity_event x ON x.correlation_id=l.lease_id AND x.soul_id=l.soul_id AND x.event_type='dungeon.loot.dispatch_committed'
    WHERE l.lease_id=? AND l.soul_id=? AND l.activity_id=? AND l.activity_version=?
      AND l.adapter='dungeon_loot' AND l.state='acknowledged' AND l.terminal_event_id IS NULL
      AND l.expires_at>NOW(3)${lock}`,[input.lease_id,input.soul_id,p.activity_id,p.version]);
  if(rows.length!==1||p.plan_state!=="active")deny();
  const row=rows[0]!,claim=decode(row.claim_detail),dispatch=decode(row.dispatch_detail);
  const lease=DungeonLootLeaseSchema.parse(decode(claim.lease_json)),encoded=encodeDungeonLoot(lease);
  if(lease.lease_id!==input.lease_id||lease.activity_id!==p.activity_id||lease.activity_version!==Number(p.version)||
    lease.decision_id!==p.parent_decision_id||lease.soul_id!==input.soul_id||row.decision_id!==lease.decision_id||
    row.boot_id!==input.boot_id||Number(row.character_guid)!==offer.character_guid||
    Number(row.actor_generation)!==offer.actor_generation||Number(row.target_id)!==offer.target_entry||
    Number(row.expiry_ms)!==expiry||lease.expires_at_ms!==expiry||lifeDigest(lease.offer)!==lifeDigest(offer)||
    lifeDigest(lease.member_character_guids)!==lifeDigest(roster)||claim.native_outcome_observed!==false||
    dispatch.native_outcome_observed!==false||lifeDigest(decode(dispatch.lease_json))!==lifeDigest(lease)||
    encoded.wire!==input.wire||dispatch.wire!==input.wire||dispatch.wire_hash!==lifeDigest(input.wire))deny();
}
/** Native must first burn its durable replay reservation. Lost responses or
 * restart never rearm this consume. A consume is not proof of execution. */
export async function consumeDungeonLootOwner(db:Pool,raw:DungeonLootCurrent,cohort:ReadonlySet<number>){
  const input=DungeonLootCurrentSchema.parse(raw),c=await db.getConnection();
  try{
    await c.beginTransaction();await lockedCurrent(c,input,cohort);
    const [prior]=await c.execute<RowDataPacket[]>(`SELECT event_id FROM soul_activity_event
      WHERE event_type='dungeon.loot.owner_consumed' AND correlation_id=? FOR UPDATE`,[input.lease_id]);
    if(prior.length||!await recordSoulActivity(c,{eventType:"dungeon.loot.owner_consumed",source:"coordination",
      soulId:input.soul_id,correlationId:input.lease_id,summary:"One exact independent loot dispatch consumed; native custody unobserved.",
      detail:consumedDetail(input)}))deny();
    await c.commit();return {consumed:true as const,native_execution_observed:false as const};
  }catch(error){await c.rollback();throw error;}finally{c.release();}
}
/** Synchronous caller must fail closed on unavailable/uncertain responses and
 * recheck native physical scope after the response. Never cache a motor permit. */
export async function currentDungeonLoot(db:Pool,raw:DungeonLootCurrent,cohort:ReadonlySet<number>):Promise<boolean>{
  const parsed=DungeonLootCurrentSchema.safeParse(raw);if(!parsed.success)return false;
  let c:PoolConnection;try{c=await db.getConnection();}catch{return false;}try{
    await c.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
    await c.beginTransaction();const input=parsed.data;await lockedCurrent(c,input,cohort,false);
    const [markers]=await c.execute<RowDataPacket[]>(`SELECT detail_json FROM soul_activity_event
      WHERE event_type='dungeon.loot.owner_consumed' AND correlation_id=? AND soul_id=?`,[input.lease_id,input.soul_id]);
    if(markers.length!==1||lifeDigest(decode(markers[0]!.detail_json))!==lifeDigest(consumedDetail(input)))deny();
    await c.commit();return true;
  }catch{await c.rollback();return false;}finally{c.release();}
}
