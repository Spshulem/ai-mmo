import {z} from "zod";
import {lifeDigest,offeredLifeAdapters,validateDecisionForEvent,SoulLifeEventSchema,type SoulLifeDecision,type SoulLifeEvent} from "./continuous-life.ts";
import {DungeonEncounterReceiptSchema} from "./dungeon-encounter-terminal.ts";
import {DungeonLootReadSchema,DungeonLootRosterSchema,validateFreshDungeonLootRead} from "./dungeon-loot-observation.ts";
import { fixedCohortSize } from "../jev.ts";
import { DEADMINES_LFG_DUNGEON_ID, DEADMINES_MAP_ID } from "./dungeon-ids.ts";

const id=z.number().int().safe().positive().max(0xffffffff);
const time=z.number().int().safe().nonnegative();
export const DungeonLootOfferSchema=z.object({
  offer_id:z.string().uuid(),source_event_id:z.string().uuid(),boot_id:z.string().uuid(),
  soul_id:id,character_guid:id,actor_generation:time,native_generation:time.refine(n=>n>0),
  encounter_id:z.string().uuid(),dispatch_id:z.string().uuid(),defeat_lease_id:z.string().uuid(),
  defeat_action_id:z.string().uuid(),defeat_observed_at_ms:time,observed_at_ms:time,expires_at_ms:time,
  map_id:z.literal(DEADMINES_MAP_ID),instance_id:id,group_guid:id,phase_mask:id,target_phase_mask:id,
  target_guid:z.string().regex(/^[0-9a-f]{16}$/).refine(s=>s!=="0000000000000000"),target_entry:id,
  loot_method:z.number().int().min(0).max(4),slot:z.number().int().min(0).max(15),
  item_id:id,quantity:z.number().int().min(1).max(255),
  evidence_source:z.literal("native_attributed_corpse_slot_choice"),execution_available:z.literal(false),
  custody_observed:z.literal(false),inventory_capacity_verified:z.literal(false),
}).strict().refine(o=>o.observed_at_ms>=o.defeat_observed_at_ms&&
  o.observed_at_ms<o.expires_at_ms&&o.expires_at_ms===o.defeat_observed_at_ms+30000&&
  (o.phase_mask&o.target_phase_mask)!==0);
export type DungeonLootOffer=z.infer<typeof DungeonLootOfferSchema>;
// Server-hydrated provenance, not a native producer's claimed permission.
// The lease transaction rereads the original event and exact settled run.
export const DungeonLootOriginSchema=z.object({event:z.lazy(()=>SoulLifeEventSchema),member_character_guids:DungeonLootRosterSchema,
  map_id:z.literal(DEADMINES_MAP_ID),instance_id:id,group_guid:id,phase_mask:id,target_phase_mask:id}).strict();
const cohortValid=(cohort:ReadonlySet<number>)=>cohort.size===fixedCohortSize()&&
  [...cohort].every(n=>Number.isSafeInteger(n)&&n>0&&n<=0xffffffff);
const nativeOwn=(e:SoulLifeEvent,boot:string)=>e.kind==="dungeon.encounter.ended"&&
  e.source.kind==="native"&&e.source.identity==="worldserver.quest"&&e.source.boot_id===boot&&
  e.audience==="self"&&e.authority==="observed"&&e.actor_soul_id===e.soul_id;

/** A suggestion from the owner's settled native defeat event, not a grant.
 * The future transaction must recheck the persisted source, actor, native
 * rights/distribution and exact slot. No queue/combat/peer consent is reused. */
export function buildDungeonLootOffers(input:{event:SoulLifeEvent;characterGuid:number;
  nativeGeneration:number;bootId:string;cohort:ReadonlySet<number>;nowMs:number}) {
  const {event:e,characterGuid,nativeGeneration,bootId,cohort,nowMs}=input;
  if(!cohortValid(cohort)||!cohort.has(e.soul_id))return [];
  return sourceLootOffers(e,characterGuid,nativeGeneration,bootId,nowMs);
}
function sourceLootOffers(e:SoulLifeEvent,characterGuid:number,nativeGeneration:number,bootId:string,nowMs:number){
  const origin=e.kind==="quest.snapshot"?DungeonLootOriginSchema.safeParse(e.payload.dungeon_loot_origin):null;
  const source=origin?.success?origin.data.event:e;
  const fresh=origin?.success?DungeonLootReadSchema.safeParse(e.payload.dungeon_loot_read):null;
  if(e.kind==="quest.snapshot"&&(!origin?.success||!fresh?.success))return [];
  const parsed=DungeonEncounterReceiptSchema.safeParse(source.payload.dungeon_encounter_receipt);
  if(!nativeOwn(source,bootId)||source.soul_id!==e.soul_id||source.actor_generation!==e.actor_generation||!parsed.success||
      !Number.isSafeInteger(nowMs)||nowMs<0||e.observed_at_ms>nowMs)return [];
  const r=parsed.data,o=fresh?.success?fresh.data.loot_observation:r.loot_observation;
  if(r.boot_id!==bootId||r.character_guid!==characterGuid||r.native_generation!==nativeGeneration||
      r.actor_generation!==e.actor_generation||r.lease_id!==source.payload.execution_lease_id||
      r.phase!=="encounter_ended"||r.reason!==source.payload.reason||r.observed_at_ms!==source.occurred_at_ms||
      !r.defeat||!o||!o.native_loot_allowed||o.actor_in_combat||
      o.observed_at_ms>e.observed_at_ms+999||o.observed_at_ms>nowMs||nowMs-o.observed_at_ms>5000||
      nowMs+10000>r.defeat.observed_at_ms+30000)return [];
  if(origin?.success&&(source.observed_at_ms>e.observed_at_ms||o.map_id!==origin.data.map_id||
      o.instance_id!==origin.data.instance_id||o.group_guid!==origin.data.group_guid||
      o.phase_mask!==origin.data.phase_mask||o.target_phase_mask!==origin.data.target_phase_mask||
      o.target_guid!==r.defeat.target_guid||o.target_entry!==r.defeat.target_entry))return [];
  const offers:DungeonLootOffer[]=[];
  for(const item of o.items){
    if(item.blocked_by_native_distribution)continue;
    const bound={source_event_id:source.event_id,boot_id:bootId,soul_id:e.soul_id,character_guid:characterGuid,
      actor_generation:r.actor_generation,native_generation:nativeGeneration,encounter_id:r.encounter_id,
      dispatch_id:r.dispatch_id,defeat_lease_id:r.lease_id,defeat_action_id:r.defeat.action_id,
      defeat_observed_at_ms:r.defeat.observed_at_ms,observed_at_ms:o.observed_at_ms,
      expires_at_ms:r.defeat.observed_at_ms+30000,map_id:o.map_id,instance_id:o.instance_id,
      group_guid:o.group_guid,phase_mask:o.phase_mask,target_phase_mask:o.target_phase_mask,
      target_guid:o.target_guid,target_entry:o.target_entry,loot_method:o.loot_method,
      slot:item.slot,item_id:item.item_id,quantity:item.count};
    const digest=lifeDigest(bound),offer_id=`${digest.slice(0,8)}-${digest.slice(8,12)}-5${digest.slice(13,16)}-8${digest.slice(17,20)}-${digest.slice(20,32)}`;
    const offer=DungeonLootOfferSchema.safeParse({...bound,offer_id,
      evidence_source:"native_attributed_corpse_slot_choice",execution_available:false,
      custody_observed:false,inventory_capacity_verified:false});
    if(offer.success){
      if(origin?.success){try{validateFreshDungeonLootRead(e,offer.data,origin.data.member_character_guids,nowMs);}catch{continue;}}
      offers.push(offer.data);
    }
  }
  return offers;
}
export function dungeonLootConstraints(o:DungeonLootOffer){
  return [`dungeon_loot:${o.offer_id}`,`native_corpse:${o.target_guid}:${o.slot}`,
    `native_instance:${DEADMINES_MAP_ID}:${o.instance_id}:${o.group_guid}:${o.phase_mask}`,`native_defeat:${o.defeat_action_id}`];
}
export function validateDungeonLootScope(d:SoulLifeDecision,e:SoulLifeEvent,nowMs=Date.now()){
  const o=DungeonLootOfferSchema.parse(e.payload.dungeon_loot_offer),a=d.activity;
  // Reconstruct the original evidence window, not model completion time.
  // Choice latency consumes the fixed expiry; execution still needs fresh
  // native slot/rights checks and cannot treat this approval as readiness.
  const rebuilt=sourceLootOffers(e,o.character_guid,o.native_generation,o.boot_id,e.observed_at_ms);
  // Actual fixed-cohort enrollment is checked by the consent transaction.
  if(!a||a.adapter!=="dungeon_loot"||!offeredLifeAdapters(e).includes("dungeon_loot")||
      !(nativeOwn(e,o.boot_id)&&o.source_event_id===e.event_id||e.kind==="quest.snapshot")||
      o.soul_id!==e.soul_id||o.actor_generation!==e.actor_generation||!Number.isSafeInteger(nowMs)||
      e.observed_at_ms>nowMs||nowMs<o.observed_at_ms||nowMs>=o.expires_at_ms||
      a.expires_after_ms>o.expires_at_ms-nowMs||a.scope.target_ids.length!==1||
      a.scope.target_ids[0]!==o.target_entry||a.scope.participant_soul_ids.length!==0||
      a.scope.item_id!==o.item_id||a.scope.quantity!==o.quantity||a.scope.max_price_copper!==null||
      lifeDigest(a.scope.constraints)!==lifeDigest(dungeonLootConstraints(o))||
      !rebuilt.some(s=>lifeDigest(s)===lifeDigest(o)))
    throw new Error("dungeon_loot_requires_exact_native_slot_choice");
  return o;
}

/** Validate a persisted independent Luna approval at the eventual lease
 * transaction boundary. Returned values carry no dispatch/custody authority. */
export function validateDungeonLootConsent(input:{decision:SoulLifeDecision;event:SoulLifeEvent;
  model:string;state:string;activityId:string;activityVersion:number;committedAtMs:number;
  expiresAtMs:number;bootId:string;characterGuid:number;nativeGeneration:number;
  actorGeneration:number;cohort:ReadonlySet<number>;nowMs:number}){
  const {event:e,decision:d,nowMs}=input;
  if(input.model!=="gpt-5.6-luna"||input.state!=="approved"||d.disposition!=="commit"||
      !Number.isSafeInteger(nowMs)||nowMs<0||
      !cohortValid(input.cohort)||!input.cohort.has(e.soul_id)||input.activityId!==d.activity?.activity_id||
      !Number.isSafeInteger(input.activityVersion)||input.activityVersion<1||
      !Number.isSafeInteger(input.committedAtMs)||input.committedAtMs>nowMs||
      !Number.isSafeInteger(input.expiresAtMs)||input.expiresAtMs<=nowMs)
    throw new Error("dungeon_loot_requires_independent_luna");
  validateDecisionForEvent(d,e);
  const o=validateDungeonLootScope(d,e,input.committedAtMs);
  const source=buildDungeonLootOffers({event:e,characterGuid:input.characterGuid,
    nativeGeneration:input.nativeGeneration,bootId:input.bootId,cohort:input.cohort,nowMs:e.observed_at_ms});
  if(input.actorGeneration!==o.actor_generation||!source.some(s=>lifeDigest(s)===lifeDigest(o))||
      nowMs>=o.expires_at_ms||input.expiresAtMs>o.expires_at_ms||
      input.expiresAtMs>input.committedAtMs+d.activity!.expires_after_ms)
    throw new Error("dungeon_loot_consent_scope_changed");
  return {offer:o,expiresAtMs:input.expiresAtMs,executionAvailable:false as const};
}
