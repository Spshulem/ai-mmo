import {z} from "zod";
import type {Pool,PoolConnection,RowDataPacket} from "mysql2/promise";
import {recordSoulActivity} from "../activity.ts";
import {lifeDigest,SoulLifeDecisionSchema,SoulLifeEventSchema,type SoulLifeEvent} from "./continuous-life.ts";
import {DungeonLootOfferSchema,validateDungeonLootConsent,type DungeonLootOffer} from "./dungeon-loot-consent.ts";
import {DungeonLootObservationSchema} from "./dungeon-encounter-terminal.ts";
import {DungeonEncounterRunSchema} from "./dungeon-encounter-store.ts";
import {settleDungeonEncounterTerminal} from "./dungeon-encounter-terminal-store.ts";

const id=z.number().int().safe().positive().max(0xffffffff),epoch=z.number().int().safe().nonnegative(),uuid=z.string().uuid();
export const DungeonLootReadSchema=z.object({character_guid:id,native_generation:epoch.refine(n=>n>0),
  actor_generation:epoch,encounter_id:uuid,dispatch_id:uuid,defeat_lease_id:uuid,
  defeat_action_id:uuid,defeat_observed_at_ms:epoch,
  member_character_guids:z.array(id).length(5).refine(a=>a.every((n,i)=>i===0||n>a[i-1]!)),
  loot_observation:DungeonLootObservationSchema,
}).strict();
export const DungeonLootClaimSchema=z.object({boot_id:uuid,soul_id:id,fresh_event_id:uuid}).strict();
export const DungeonLootLeaseSchema=z.object({lease_id:uuid,activity_id:uuid,activity_version:epoch.refine(n=>n>0),
  decision_id:uuid,soul_id:id,adapter:z.literal("dungeon_loot"),offer:DungeonLootOfferSchema,
  expires_at_ms:epoch,execution_available:z.literal(false),native_execution_observed:z.literal(false),
}).strict().refine(l=>l.soul_id===l.offer.soul_id&&l.expires_at_ms<=l.offer.expires_at_ms&&
  l.expires_at_ms>l.offer.observed_at_ms);
export type DungeonLootLease=z.infer<typeof DungeonLootLeaseSchema>;
export class DungeonLootClaimError extends Error{constructor(){super("dungeon_loot_unavailable");}}
const deny=():never=>{throw new DungeonLootClaimError();};
const decode=(raw:unknown):any=>typeof raw==="string"?JSON.parse(raw):raw;
function eventFrom(row:RowDataPacket):SoulLifeEvent{
  return SoulLifeEventSchema.parse({event_id:row.event_id,soul_id:Number(row.soul_id),
    source:{kind:row.source_kind,identity:row.source_identity,boot_id:row.source_boot_id},dedupe_key:row.dedupe_key,
    kind:row.event_kind,actor_soul_id:row.actor_soul_id==null?null:Number(row.actor_soul_id),
    actor_generation:row.actor_generation==null?null:Number(row.actor_generation),occurred_at_ms:Number(row.occurred_at_ms),
    observed_at_ms:Number(row.observed_at_ms),audience:row.audience,authority:row.authority,
    payload_version:Number(row.payload_version),payload:decode(row.payload_json)});
}
/** Current owner-thread read required both for claiming and one-shot dispatch.
 * Inventory capacity is still unknown; normal native storage must check it.
 * This is not a receipt, corpse opening, loot roll or custody observation. */
export function validateFreshDungeonLootRead(e:SoulLifeEvent,o:DungeonLootOffer,roster:readonly number[],nowMs:number){
  const r=DungeonLootReadSchema.parse(e.payload.dungeon_loot_read),v=r.loot_observation;
  if(!Number.isSafeInteger(nowMs)||e.kind!=="quest.snapshot"||e.source.kind!=="native"||
      e.source.identity!=="worldserver.quest"||e.source.boot_id!==o.boot_id||e.soul_id!==o.soul_id||
      e.actor_soul_id!==e.soul_id||e.audience!=="self"||e.authority!=="observed"||
      e.actor_generation!==o.actor_generation||r.actor_generation!==o.actor_generation||
      r.character_guid!==o.character_guid||r.native_generation!==o.native_generation||
      r.encounter_id!==o.encounter_id||r.dispatch_id!==o.dispatch_id||r.defeat_lease_id!==o.defeat_lease_id||
      r.defeat_action_id!==o.defeat_action_id||r.defeat_observed_at_ms!==o.defeat_observed_at_ms||
      e.observed_at_ms>nowMs||e.occurred_at_ms!==v.observed_at_ms||nowMs-e.occurred_at_ms>5000||
      e.occurred_at_ms<o.observed_at_ms||nowMs>=o.expires_at_ms||v.actor_in_combat||!v.native_loot_allowed||
      v.distance_yards>5||v.defeat_action_id!==o.defeat_action_id||v.target_guid!==o.target_guid||
      v.target_entry!==o.target_entry||v.map_id!==o.map_id||v.instance_id!==o.instance_id||
      v.group_guid!==o.group_guid||v.phase_mask!==o.phase_mask||v.target_phase_mask!==o.target_phase_mask||
      v.loot_method!==o.loot_method||lifeDigest(r.member_character_guids)!==lifeDigest(roster)||
      !v.items.some(i=>i.slot===o.slot&&i.item_id===o.item_id&&i.count===o.quantity&&!i.blocked_by_native_distribution))deny();
  return r;
}

async function lockedApproval(c:PoolConnection,input:z.infer<typeof DungeonLootClaimSchema>,cohort:ReadonlySet<number>){
  if(cohort.size!==100||!cohort.has(input.soul_id)||[...cohort].some(n=>!Number.isSafeInteger(n)||n<=0||n>0xffffffff))deny();
  const [runtime]=await c.execute<RowDataPacket[]>("SELECT boot_id FROM soul_native_runtime WHERE singleton=1 FOR SHARE");
  const [life]=await c.execute<RowDataPacket[]>("SELECT active_activity_id FROM soul_life_state WHERE soul_id=? FOR UPDATE",[input.soul_id]);
  if(runtime[0]?.boot_id!==input.boot_id||!life[0]?.active_activity_id)deny();
  const [plans]=await c.execute<RowDataPacket[]>(`SELECT e.*,a.activity_id,a.version,a.state plan_state,a.scope_json,
    a.parent_decision_id,UNIX_TIMESTAMP(a.expires_at)*1000 plan_expiry_ms,d.model,d.result_json,
    UNIX_TIMESTAMP(d.committed_at)*1000 committed_ms,p.character_guid mapped_guid
    FROM soul_activity_plan a JOIN soul_life_decision d ON d.decision_id=a.parent_decision_id
      AND d.soul_id=a.soul_id AND d.state='committed'
    JOIN soul_life_event e ON e.event_id=d.trigger_event_id AND e.soul_id=a.soul_id
    JOIN soul_playerbot p ON p.soul_id=a.soul_id JOIN acore_characters.characters ch ON ch.guid=p.character_guid AND ch.online=1
    WHERE a.activity_id=? AND a.soul_id=? AND a.adapter='dungeon_loot' AND a.state IN ('approved','active')
      AND a.expires_at>NOW(3) FOR UPDATE`,[life[0]!.active_activity_id,input.soul_id]);
  if(plans.length!==1)deny();
  const p=plans[0]!,e=eventFrom(p),d=SoulLifeDecisionSchema.parse(decode(p.result_json));
  const offer=DungeonLootOfferSchema.parse(e.payload.dungeon_loot_offer);
  if(!d.activity||d.decision_id!==p.parent_decision_id||d.activity.activity_id!==p.activity_id||
      lifeDigest(d.activity.scope)!==lifeDigest(decode(p.scope_json))||Number(p.mapped_guid)!==offer.character_guid)deny();
  const expiry=Math.min(Number(p.plan_expiry_ms),Number(p.committed_ms)+d.activity!.expires_after_ms,offer.expires_at_ms);
  const approval=validateDungeonLootConsent({decision:d,event:e,model:String(p.model),state:"approved",
    activityId:String(p.activity_id),activityVersion:Number(p.version),committedAtMs:Number(p.committed_ms),expiresAtMs:expiry,
    bootId:input.boot_id,characterGuid:Number(p.mapped_guid),nativeGeneration:offer.native_generation,
    actorGeneration:Number(p.actor_generation),cohort,nowMs:Date.now()});
  // Must already be a settled own attributed kill. Reuse the production
  // terminal validator idempotently; never turn an unvalidated source into it.
  const [origins]=await c.execute<RowDataPacket[]>(`SELECT m.detail_json FROM soul_activity_execution_lease l
    JOIN soul_activity_event m ON m.correlation_id=l.lease_id AND m.soul_id=l.soul_id AND m.event_type='dungeon.encounter.claimed'
    WHERE l.lease_id=? AND l.soul_id=? AND l.adapter='dungeon_encounter' AND l.state='failed'
      AND l.terminal_event_id=? FOR UPDATE`,[offer.defeat_lease_id,input.soul_id,offer.source_event_id]);
  if(origins.length!==1)deny();
  await settleDungeonEncounterTerminal(c,e);
  const run=DungeonEncounterRunSchema.parse(decode(decode(origins[0]!.detail_json).run_json));
  const roster=run.bindings.map(b=>b.observation.instance.character_guid).sort((a,b)=>a-b);
  // Lock/read the latest snapshot, even if malformed or missing this corpse.
  // An older caller-selected read must not repair newer contradictory facts.
  const [reads]=await c.execute<RowDataPacket[]>(`SELECT * FROM soul_life_event
    WHERE soul_id=? AND actor_soul_id=? AND source_kind='native' AND source_identity='worldserver.quest'
      AND source_boot_id=? AND event_kind='quest.snapshot' AND audience='self' AND authority='observed'
    ORDER BY occurred_at_ms DESC,observed_at_ms DESC,event_id DESC LIMIT 1 FOR SHARE`,[input.soul_id,input.soul_id,input.boot_id]);
  if(reads[0]?.event_id!==input.fresh_event_id)deny();
  const fresh=eventFrom(reads[0]!);validateFreshDungeonLootRead(fresh,offer,roster,Date.now());
  const [other]=await c.execute<RowDataPacket[]>(`SELECT lease_id FROM soul_activity_execution_lease
    WHERE soul_id=? AND state IN ('issued','acknowledged') AND expires_at>NOW(3)
      AND NOT(activity_id=? AND activity_version=?) FOR UPDATE`,[input.soul_id,p.activity_id,p.version]);
  if(other.length)deny();
  return {p,offer:approval.offer,expiry,fresh};
}

async function transaction(db:Pool,raw:z.infer<typeof DungeonLootClaimSchema>,cohort:ReadonlySet<number>,dispatchLease?:string){
  const input=DungeonLootClaimSchema.parse(raw);if(dispatchLease!==undefined&&!uuid.safeParse(dispatchLease).success)deny();
  const c=await db.getConnection();try{
    await c.beginTransaction();const {p,offer,expiry,fresh}=await lockedApproval(c,input,cohort);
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
          lease.decision_id!==p.parent_decision_id||lease.expires_at_ms!==expiry||lifeDigest(lease.offer)!==lifeDigest(offer))deny();
    }else{
      if(dispatchLease!==undefined||p.plan_state!=="approved")deny();
      lease=DungeonLootLeaseSchema.parse({lease_id:crypto.randomUUID(),activity_id:p.activity_id,activity_version:Number(p.version),
        decision_id:p.parent_decision_id,soul_id:input.soul_id,adapter:"dungeon_loot",offer,expires_at_ms:expiry,
        execution_available:false,native_execution_observed:false});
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
      const [update]=await c.execute<any>("UPDATE soul_activity_execution_lease SET state='acknowledged' WHERE lease_id=? AND state='issued' AND expires_at>NOW(3)",[lease.lease_id]);
      if(update.affectedRows!==1||!await recordSoulActivity(c,{eventType:"dungeon.loot.dispatch_committed",source:"coordination",
        soulId:lease.soul_id,correlationId:lease.lease_id,summary:"One-shot exact slot request committed; inventory custody unobserved.",
        detail:{lease_json:JSON.stringify(lease),fresh_event_id:fresh.event_id,native_outcome_observed:false}}))deny();
    }
    await c.commit();return lease;
  }catch(error){await c.rollback();throw error;}finally{c.release();}
}
// Dormant until authenticated native observation/transport and custody hooks
// exist. No production route calls these; no native operation is performed.
export const claimDungeonLoot=(db:Pool,input:z.infer<typeof DungeonLootClaimSchema>,cohort:ReadonlySet<number>)=>transaction(db,input,cohort);
export const authorizeDungeonLootDispatch=(db:Pool,input:z.infer<typeof DungeonLootClaimSchema>&{lease_id:string},cohort:ReadonlySet<number>)=>
  transaction(db,{boot_id:input.boot_id,soul_id:input.soul_id,fresh_event_id:input.fresh_event_id},cohort,input.lease_id);
