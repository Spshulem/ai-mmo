import type {Pool,RowDataPacket} from "mysql2/promise";
import {z} from "zod";
import {lifeDigest,SoulLifeDecisionSchema,SoulLifeEventSchema,validateDecisionForEvent,type SoulLifeEvent} from "./continuous-life.ts";
import {validateDungeonPreparationScope} from "./dungeon-offer.ts";
import {validateDungeonEncounterScope} from "./dungeon-encounter-consent.ts";
import {DungeonEncounterRunSchema} from "./dungeon-encounter-store.ts";
import {encodeDungeonEncounter} from "./dungeon-encounter-transport.ts";
import {validateDungeonEncounterTerminal} from "./dungeon-encounter-terminal.ts";
import {DungeonLootLeaseSchema} from "./dungeon-loot-store.ts";
import {validateDungeonLootScope} from "./dungeon-loot-consent.ts";
import {validateDungeonLootTerminal} from "./dungeon-loot-terminal.ts";
import {encodeDungeonLoot} from "./dungeon-loot-transport.ts";
import {validateDungeonRunEvent,DUNGEON_RUN_ORIGIN_SQL} from "./dungeon-run-event.ts";
import type {CoverageWindow} from "./gameplay-coverage.ts";
import type {DungeonProgress} from "./dungeon-progress.ts";
import { fixedCohortSize } from "../jev.ts";
const LIMIT=1000;
type Row=Record<string,any>;
const decode=(v:any):any=>typeof v==="string"?JSON.parse(v):v;
const same=(a:unknown,b:unknown)=>lifeDigest(a)===lifeDigest(b);
const catalog=(p:DungeonProgress)=>({difficulty:p.difficulty,required_mask:p.required_mask,final_mask:p.final_mask,encounters:p.encounters});
const event=(r:Row)=>SoulLifeEventSchema.parse(decode(r.event_json));
const reassessed=(r:Row,e:SoulLifeEvent,w:CoverageWindow)=>Number.isSafeInteger(Number(r.reassessed_ms))&&
  Number(r.reassessed_ms)>=e.observed_at_ms&&Number(r.reassessed_ms)<=w.toMs;
function owned(r:Row,w:CoverageWindow){
  const d=SoulLifeDecisionSchema.parse(decode(r.consent_json)),t=SoulLifeEventSchema.parse(decode(r.consent_event));
  const times=[r.issued_ms,r.expiry_ms,r.consent_ms].map(Number);
  if(!times.every(Number.isSafeInteger)||times[0]!<w.fromMs||times[0]!>w.toMs||times[1]!<=times[0]!||
    r.boot_id!==w.bootId||!w.cohort.includes(Number(r.soul_id))||r.consent_model!=="gpt-5.6-luna"||
    r.parent_id!==r.decision_id||d.decision_id!==r.decision_id||d.disposition!=="commit"||
    !d.activity||d.activity.activity_id!==r.activity_id||d.activity.adapter!==r.adapter||!same(d.activity.scope,decode(r.plan_scope))||
    t.soul_id!==Number(r.soul_id)||t.actor_soul_id!==t.soul_id||t.actor_generation!==Number(r.actor_generation)||
    t.source.kind!=="native"||t.source.identity!=="worldserver.quest"||t.source.boot_id!==w.bootId||
    t.authority!=="observed"||t.audience!=="self"||Number(r.character_guid)!==Number(r.mapped_guid)||
    times[2]!<t.observed_at_ms||times[2]!>times[0]!)throw Error("dungeon_lifecycle_consent");
  validateDecisionForEvent(d,t);
  if(r.adapter==="dungeon")validateDungeonPreparationScope(d,t,times[2]);
  else if(r.adapter==="dungeon_encounter")validateDungeonEncounterScope(d,t,times[2]);
  else if(r.adapter==="dungeon_loot")validateDungeonLootScope(d,t,times[2]);
  else throw Error("dungeon_lifecycle_adapter");
  return d;
}
type Observation=ReturnType<typeof validateDungeonRunEvent>&{event:SoulLifeEvent;reassessed:boolean;origin:Row};
const identity=(o:Observation)=>lifeDigest({boot:o.progress.boot_id,run:o.progress.run_id,
  instance:o.instance.instance_id,group:o.instance.group_guid,phase:o.instance.actor_phase_mask,
  roster:o.instance.member_character_guids,catalog:catalog(o.progress)});

/** Full chain only. Membership, a mask, a killer's receipt or loot alone never
 * certifies the party. All rows retain their original finite authorities. */
export function summarizeDungeonLifecycles(input:{origins:Row[];observations:Row[];actions:Row[]},w:CoverageWindow){
  if(!Number.isSafeInteger(w.fromMs)||!Number.isSafeInteger(w.toMs)||w.fromMs>=w.toMs||w.toMs-w.fromMs>86400000||
    !z.string().uuid().safeParse(w.bootId).success||w.cohort.length!==fixedCohortSize()||new Set(w.cohort).size!==fixedCohortSize()||
    w.cohort.some(n=>!Number.isSafeInteger(n)||n<=0))throw Error("invalid_dungeon_window");
  let rejected=0,duplicate=0,ownEntries=0,ownCompletions=0,ownMemories=0,requiredDefeats=0,earnedLoot=0;
  const origins=new Map<string,Row>(),badOrigins=new Set<string>(),observations:Observation[]=[];
  const seenEvents=new Set<string>(),badIdentities=new Set<string>();
  for(const row of input.origins.slice(0,LIMIT)){
    if(origins.has(row.lease_id)){badOrigins.add(row.lease_id);duplicate++;continue}
    try{owned(row,w);origins.set(row.lease_id,row)}catch{rejected++}
  }
  for(const row of input.observations.slice(0,LIMIT))try{
    const e=event(row),p=(e.payload.dungeon_run_observation as any)?.run_progress;
    const origin=origins.get(p?.preparation_lease_id);
    if(!origin&&!badOrigins.has(p?.preparation_lease_id)&&p?.boot_id===w.bootId&&Number.isSafeInteger(p?.queued_at_ms)&&p.queued_at_ms<w.fromMs)continue;
    if(!origin||badOrigins.has(origin.lease_id)||e.occurred_at_ms<w.fromMs||e.observed_at_ms>w.toMs)
      throw Error("dungeon_lifecycle_observation_origin");
    const o={...validateDungeonRunEvent(e,origin),event:e,reassessed:reassessed(row,e,w),origin};
    if(seenEvents.has(e.event_id)){badIdentities.add(identity(o));duplicate++;continue}
    seenEvents.add(e.event_id);observations.push(o);
  }catch{rejected++}
  const groups=new Map<string,Observation[]>();
  for(const o of observations){const key=identity(o),list=groups.get(key)??[];list.push(o);groups.set(key,list)}
  const runIdentities=new Map<string,Set<string>>();
  for(const o of observations){const keys=runIdentities.get(o.progress.run_id)??new Set<string>();
    keys.add(identity(o));runIdentities.set(o.progress.run_id,keys)}
  for(const keys of runIdentities.values())if(keys.size>1){rejected++;for(const key of keys)badIdentities.add(key)}
  const actions:Row[]=[],actionIds=new Set<string>(),badActions=new Set<string>();
  for(const row of input.actions.slice(0,LIMIT)){
    if(actionIds.has(row.lease_id)){badActions.add(row.lease_id);duplicate++;continue}
    actionIds.add(row.lease_id);
    try{owned(row,w);actions.push(row)}catch{rejected++}
  }
  const evidence:Array<{run_id:string;instance_id:number;group_guid:number;entry_event_ids:string[];
    own_completion_event_ids:string[];defeat_event_ids:string[];loot_event_ids:string[];participant_soul_ids:number[]}>=[];
  for(const [key,group] of groups){
    if(badIdentities.has(key))continue;
    const first=group[0]!,members=first.wire.members,entries:Observation[]=[],ends:Observation[]=[];
    let valid=true;
    for(const member of members){
      const own=group.filter(o=>o.event.soul_id===member.soul_id).sort((a,b)=>a.event.occurred_at_ms-b.event.occurred_at_ms);
      let prior=0;const masks=new Set<number>();
      for(const o of own){
        if(!same(o.wire,first.wire)||o.origin.lease_id!==member.lease_id||
          ((prior&o.progress.completed_mask)>>>0)!==prior||masks.has(o.progress.completed_mask)){valid=false;break}
        masks.add(o.progress.completed_mask);prior=o.progress.completed_mask;
      }
      const entry=own.find(o=>o.progress.completed_mask===0&&o.event.occurred_at_ms<o.progress.preparation_expires_at_ms);
      const end=own.find(o=>o.event.kind==="dungeon.run.completed");
      const consent=entry&&SoulLifeDecisionSchema.parse(decode(entry.origin.consent_json));
      if(!consent||!same(consent.activity?.scope.target_ids,[6])||
        !same(consent.activity?.scope.constraints,[`dungeon_run:${first.progress.run_id}`])||
        !same(consent.activity?.scope.participant_soul_ids.slice().sort((a,b)=>a-b),
          members.filter(m=>m.soul_id!==member.soul_id).map(m=>m.soul_id).sort((a,b)=>a-b)))valid=false;
      if(entry){entries.push(entry);ownEntries++}if(end){ends.push(end);ownCompletions++;if(end.reassessed)ownMemories++}
      if(!entry||!end||entry.event.occurred_at_ms>=end.event.occurred_at_ms)valid=false;
    }
    if(!valid||entries.length!==5||ends.length!==5||!ends.every(o=>o.reassessed))continue;
    const enteredAt=Math.max(...entries.map(o=>o.event.occurred_at_ms));
    const completedAt=Math.min(...ends.map(o=>o.event.occurred_at_ms));
    const runId=first.progress.run_id;
    const defeats=new Map<number,{row:Row;e:SoulLifeEvent;receipt:ReturnType<typeof validateDungeonEncounterTerminal>}>();
    for(const row of actions.filter(r=>r.adapter==="dungeon_encounter"&&!badActions.has(r.lease_id)&&r.terminal_event_id))try{
      const e=event(row);if(e.kind!=="dungeon.encounter.ended")continue;
      const claim=decode(row.claim_detail),dispatch=decode(row.dispatch_detail);
      const run=DungeonEncounterRunSchema.parse(decode(claim.run_json)),b=run.bindings.find(b=>b.lease_id===row.lease_id);
      if(!b)throw Error("dungeon_lifecycle_encounter_owner");
      const i=b.observation.instance,p=i.run_progress;
      if(p?.run_id!==runId||i.instance_id!==first.instance.instance_id||i.group_guid!==first.instance.group_guid)continue;
      if(run.boot_id!==w.bootId||row.state!=="failed"||claim.native_outcome_observed!==false||
        dispatch.native_outcome_observed!==false||!same(decode(dispatch.run_json),run)||dispatch.boot_id!==w.bootId||
        b.decision_id!==row.decision_id||b.soul_id!==Number(row.soul_id)||b.activity_id!==row.activity_id||
        b.activity_version!==Number(row.activity_version)||run.expires_at_ms!==Number(row.expiry_ms)||
        Number(row.issued_ms)<enteredAt||e.occurred_at_ms>completedAt||e.observed_at_ms>w.toMs)
        throw Error("dungeon_lifecycle_encounter_binding");
      // Five independently committed encounter rows and five OWN run bindings.
      for(const peer of run.bindings){
        const prep=members.find(m=>m.soul_id===peer.soul_id),other=actions.filter(r=>r.lease_id===peer.lease_id);
        const oi=peer.observation.instance,op=oi.run_progress;
        if(!prep||other.length!==1||badActions.has(peer.lease_id)||other[0]!.decision_id!==peer.decision_id||
          other[0]!.activity_id!==peer.activity_id||Number(other[0]!.soul_id)!==peer.soul_id||
          !same(decode(decode(other[0]!.claim_detail).run_json),run)||
          !same(decode(decode(other[0]!.dispatch_detail).run_json),run)||
          !op||op.run_id!==runId||op.preparation_lease_id!==prep.lease_id||op.boot_id!==w.bootId||
          oi.character_guid!==prep.character_guid||oi.actor_generation!==prep.actor_generation||oi.native_generation!==prep.native_generation||
          oi.instance_id!==first.instance.instance_id||oi.group_guid!==first.instance.group_guid||
          oi.actor_phase_mask!==first.instance.actor_phase_mask||!same(catalog(op),catalog(first.progress)))
          throw Error("dungeon_lifecycle_encounter_peer");
      }
      const encoded=encodeDungeonEncounter({run,dispatch_id:dispatch.dispatch_id,native_execution_observed:false},Number(row.issued_ms));
      const native=encoded.members.find(m=>m.lease_id===row.lease_id)!;
      const r=validateDungeonEncounterTerminal(e,{leaseId:row.lease_id,encounterId:run.encounter_id,
        dispatchId:dispatch.dispatch_id,characterGuid:Number(row.character_guid),nativeGeneration:i.native_generation,
        actorGeneration:Number(row.actor_generation),targetGuid:b.observation.target.guid,targetEntry:b.observation.target.entry,
        issuedAtMs:Number(row.issued_ms),expiresAtMs:Number(row.expiry_ms),mapId:36,instanceId:i.instance_id,
        groupGuid:i.group_guid,phaseMask:i.actor_phase_mask,targetPhaseMask:b.observation.target.phase_mask});
      if(!r.defeat)continue;
      const a=decode(row.action_detail),at=Number(row.action_ms);
      if(!a||!Number.isSafeInteger(at)||at<Number(row.issued_ms)||at>r.observed_at_ms||a.boot_id!==w.bootId||
        a.encounter_id!==run.encounter_id||a.dispatch_id!==dispatch.dispatch_id||a.owner_lease_id!==row.lease_id||
        a.action_id!==r.defeat.action_id||a.wire_hash!==lifeDigest(native.wire)||a.native_execution_observed!==false||
        r.observed_at_ms>=Number(a.expires_at_ms)||r.defeat.spell_id&&
          (a.spell_id!==r.defeat.spell_id||a.heal!==false||a.recipient_guid!==b.observation.target.guid))
        throw Error("dungeon_lifecycle_action_unbound");
      const credits=first.progress.encounters.filter(c=>c.credit_type===0&&c.credit_entry===r.defeat!.target_entry);
      for(const credit of credits)defeats.set(credit.encounter_index,{row,e,receipt:r});
    }catch{rejected++}
    requiredDefeats+=defeats.size;
    // Spell-credit encounters require their own future native action witness;
    // never relabel a kill or a mask bit as one. Catalog changes fail closed.
    if(first.progress.encounters.some(c=>c.credit_type!==0||!defeats.has(c.encounter_index)))continue;
    const loot:SoulLifeEvent[]=[];
    for(const row of actions.filter(r=>r.adapter==="dungeon_loot"&&!badActions.has(r.lease_id)&&r.state==="completed"))try{
      const claim=decode(row.claim_detail),dispatch=decode(row.dispatch_detail);
      const lease=DungeonLootLeaseSchema.parse(decode(claim.lease_json)),o=lease.offer;
      const defeat=[...defeats.values()].find(d=>d.row.lease_id===o.defeat_lease_id&&d.e.event_id===o.source_event_id);
      if(!defeat)continue;
      const e=event(row),r=validateDungeonLootTerminal(e,lease,Number(row.issued_ms));
      const encoded=encodeDungeonLoot(lease,Number(row.issued_ms));
      if(lease.lease_id!==row.lease_id||lease.decision_id!==row.decision_id||lease.activity_id!==row.activity_id||
        lease.activity_version!==Number(row.activity_version)||lease.soul_id!==Number(row.soul_id)||
        o.character_guid!==Number(row.character_guid)||o.actor_generation!==Number(row.actor_generation)||
        lease.expires_at_ms!==Number(row.expiry_ms)||o.boot_id!==w.bootId||
        claim.native_outcome_observed!==false||dispatch.native_outcome_observed!==false||
        !same(decode(dispatch.lease_json),lease)||dispatch.wire!==encoded.wire||dispatch.wire_hash!==lifeDigest(encoded.wire)||
        o.defeat_action_id!==defeat.receipt.defeat!.action_id||o.target_guid!==defeat.receipt.defeat!.target_guid||
        o.target_entry!==defeat.receipt.defeat!.target_entry||o.instance_id!==first.instance.instance_id||
        o.group_guid!==first.instance.group_guid||!same(lease.member_character_guids,first.instance.member_character_guids)||
        !r.custody_observed||!reassessed(row,e,w)||e.observed_at_ms>w.toMs)
        throw Error("dungeon_lifecycle_loot_unbound");
      loot.push(e);
    }catch{rejected++}
    earnedLoot+=loot.length;if(!loot.length)continue;
    evidence.push({run_id:runId,instance_id:first.instance.instance_id,group_guid:first.instance.group_guid,
      entry_event_ids:entries.map(o=>o.event.event_id),own_completion_event_ids:ends.map(o=>o.event.event_id),
      defeat_event_ids:[...new Set([...defeats.values()].map(d=>d.e.event_id))],loot_event_ids:loot.map(e=>e.event_id),
      participant_soul_ids:members.map(m=>m.soul_id)});
  }
  const truncated=Object.values(input).some(rows=>rows.length>LIMIT),complete=!!evidence.length&&!truncated&&!rejected&&!duplicate;
  return {status:complete?"native_lifecycle_observed":"native_lifecycle_incomplete",independent_preparation_consents:origins.size,
    own_native_entries:ownEntries,own_catalog_completions:ownCompletions,own_luna_reassessments:ownMemories,
    attributed_required_encounters:requiredDefeats,earned_loot_acquisitions:earnedLoot,
    joined_reassessed_lifecycles:evidence.length,lifecycle_certified:complete,rejected_witnesses:rejected,
    duplicate_witnesses:duplicate,truncated,evidence:evidence.slice(0,20),
    missing_witnesses:complete?[]:["five_consents_own_entries_catalog_actions_loot_and_five_own_reassessments"],
    completion_scope:"exact_five_native_run; no inferred peer kills, loot or memory"};
}

const eventSql=(e:string)=>`JSON_OBJECT('event_id',${e}.event_id,'soul_id',${e}.actor_soul_id,'actor_soul_id',${e}.actor_soul_id,
  'actor_generation',${e}.actor_generation,'source',JSON_OBJECT('kind',${e}.source_kind,'identity',${e}.source_identity,'boot_id',${e}.source_boot_id),
  'dedupe_key',${e}.dedupe_key,'kind',${e}.event_kind,'occurred_at_ms',${e}.occurred_at_ms,'observed_at_ms',${e}.observed_at_ms,
  'audience',${e}.audience,'authority',${e}.authority,'payload_version',${e}.payload_version,'payload',${e}.payload_json)`;
const reflection=`(SELECT MAX(UNIX_TIMESTAMP(r.committed_at)*1000) FROM soul_life_decision r
  WHERE r.trigger_event_id=e.event_id AND r.soul_id=e.actor_soul_id AND r.state='committed' AND r.model='gpt-5.6-luna'
    AND UNIX_TIMESTAMP(r.committed_at)*1000>=e.observed_at_ms
    AND JSON_CONTAINS(JSON_EXTRACT(r.result_json,'$.evidence'),JSON_QUOTE(e.event_id))) reassessed_ms`;
export const DUNGEON_ORIGINS_SQL=DUNGEON_RUN_ORIGIN_SQL.replace("SELECT l.*",`SELECT ${eventSql("t")} consent_event,l.*`)
  .replace("JOIN soul_playerbot p","JOIN soul_life_event t ON t.event_id=d.trigger_event_id JOIN soul_playerbot p")+
  " AND l.boot_id=? AND l.soul_id IN (?) AND l.issued_at>=FROM_UNIXTIME(?/1000) AND l.issued_at<=FROM_UNIXTIME(?/1000) ORDER BY l.issued_at,l.lease_id LIMIT 1001";
export const DUNGEON_OBSERVATIONS_SQL=`SELECT ${eventSql("e")} event_json,${reflection} FROM soul_life_event e
  WHERE e.source_kind='native' AND e.source_identity='worldserver.quest' AND e.source_boot_id=? AND e.actor_soul_id IN (?)
    AND e.event_kind IN ('dungeon.run.progress','dungeon.run.completed') AND e.occurred_at_ms>=? AND e.observed_at_ms<=?
  ORDER BY e.occurred_at_ms,e.event_id LIMIT 1001`;
export const DUNGEON_ACTIONS_SQL=`SELECT l.*,UNIX_TIMESTAMP(l.issued_at)*1000 issued_ms,UNIX_TIMESTAMP(l.expires_at)*1000 expiry_ms,
  d.result_json consent_json,d.model consent_model,UNIX_TIMESTAMP(d.committed_at)*1000 consent_ms,
  a.scope_json plan_scope,a.parent_decision_id parent_id,p.character_guid mapped_guid,
  ${eventSql("t")} consent_event,${eventSql("e")} event_json,${reflection},m.detail_json claim_detail,x.detail_json dispatch_detail,
  k.detail_json action_detail,UNIX_TIMESTAMP(k.occurred_at)*1000 action_ms
  FROM soul_activity_execution_lease l
  JOIN soul_life_decision d ON d.decision_id=l.decision_id AND d.soul_id=l.soul_id AND d.state='committed' AND d.model='gpt-5.6-luna'
  JOIN soul_activity_plan a ON a.activity_id=l.activity_id AND a.version=l.activity_version AND a.soul_id=l.soul_id AND a.parent_decision_id=l.decision_id
  JOIN soul_playerbot p ON p.soul_id=l.soul_id JOIN soul_life_event t ON t.event_id=d.trigger_event_id
  JOIN soul_activity_event m ON m.correlation_id=l.lease_id AND m.soul_id=l.soul_id
    AND m.event_type=IF(l.adapter='dungeon_encounter','dungeon.encounter.claimed','dungeon.loot.claimed')
  JOIN soul_activity_event x ON x.correlation_id=l.lease_id AND x.soul_id=l.soul_id
    AND x.event_type=IF(l.adapter='dungeon_encounter','dungeon.encounter.dispatch_committed','dungeon.loot.dispatch_committed')
  LEFT JOIN soul_life_event e ON e.event_id=l.terminal_event_id
  LEFT JOIN soul_activity_event k ON k.soul_id=l.soul_id
    AND k.correlation_id=JSON_UNQUOTE(JSON_EXTRACT(e.payload_json,'$.dungeon_encounter_receipt.defeat.action_id'))
    AND k.event_type=IF(JSON_EXTRACT(e.payload_json,'$.dungeon_encounter_receipt.defeat.spell_id')=0,
      'dungeon.encounter.melee_authorized','dungeon.encounter.cast_authorized')
  WHERE l.adapter IN ('dungeon_encounter','dungeon_loot') AND l.boot_id=? AND l.soul_id IN (?)
    AND l.issued_at>=FROM_UNIXTIME(?/1000) AND l.issued_at<=FROM_UNIXTIME(?/1000)
  ORDER BY l.issued_at,l.lease_id LIMIT 1001`;
export async function inspectDungeonLifecycles(db:Pick<Pool,"query">,w:CoverageWindow){
  // Validate the window before performing any queries.
  summarizeDungeonLifecycles({origins:[],observations:[],actions:[]},w);
  const args=[w.bootId,w.cohort,w.fromMs,w.toMs];
  const [origins]=await db.query<RowDataPacket[]>(DUNGEON_ORIGINS_SQL,args);
  const [observations]=await db.query<RowDataPacket[]>(DUNGEON_OBSERVATIONS_SQL,args);
  const [actions]=await db.query<RowDataPacket[]>(DUNGEON_ACTIONS_SQL,args);
  return summarizeDungeonLifecycles({origins,observations,actions},w);
}
