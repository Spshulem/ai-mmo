import {z} from 'zod';
import type {Pool,RowDataPacket} from 'mysql2/promise';
import {digest} from './authority.ts';
import {SoulLifeEventSchema} from './continuous-life.ts';

const uint=z.number().int().nonnegative().max(0xffffffff),positive=uint.refine(n=>n>0);
const clock=z.number().int().positive().safe();
const rawGuid=z.string().regex(/^[1-9][0-9]{0,19}$/).refine(v=>BigInt(v)<=0xffffffffffffffffn);
export const CoordinationAttackWitnessSchema=z.object({format:z.literal('native-consented-target-damage-v1'),
  decision_id:z.string().uuid(),boot_id:z.string().uuid(),snapshot:z.string().min(1).max(1000),
  character_guid:positive,player_guid:positive,native_generation:clock,peer_native_generation:clock,
  actor_generation:z.number().int().nonnegative().safe(),target_guid:rawGuid,observed_at_ms:clock,
  expires_at_ms:clock,started_at_ms:clock,damage_at_ms:clock,impact_elapsed_ms:positive,
  health_before:positive,health_after:uint,damage:positive,spell_id:uint,cast_after_dispatch_ms:uint,
  source:z.enum(['native_weapon_health_loss','native_new_spell_health_loss'])}).strict();
export type CoordinationAttackWitness=z.infer<typeof CoordinationAttackWitnessSchema>;
export function attackScope(w:CoordinationAttackWitness){
  const p=w.snapshot.split(':');
  if(p.length!==12||p[0]!==w.boot_id||p[1]!==String(w.character_guid)||p[2]!==String(w.native_generation)||
    p[3]!==String(w.player_guid)||p[4]!==String(w.peer_native_generation)||p[10]!==w.target_guid||p[11]!=='do attack my target'||
    !rawGuid.safeParse(p[9]).success||!p.slice(5,9).every(v=>/^(0|[1-9][0-9]*)$/.test(v)&&uint.safeParse(Number(v)).success)||
    (Number(p[7])&Number(p[8]))===0)throw Error('attack_scope');
  return {map_id:Number(p[5]),instance_id:Number(p[6]),group_guid:p[9]};
}
export function validateCoordinationAttack(raw:unknown,q:{decision_id:string;character_guid:number;player_guid:number;
  channel:string;snapshot:string;options:{action:string}[]},createdMs:number,deadlineMs:number,nowMs:number){
  const w=CoordinationAttackWitnessSchema.parse(raw);attackScope(w);
  if(![createdMs,deadlineMs,nowMs].every(Number.isSafeInteger)||q.decision_id!==w.decision_id||
    q.character_guid!==w.character_guid||q.player_guid!==w.player_guid||w.character_guid===w.player_guid||
    !['party','raid','battleground'].includes(q.channel)||!q.options.some(o=>o.action==='coordinate')||
    !q.snapshot.endsWith('|'+w.snapshot)||w.observed_at_ms>createdMs||createdMs-w.observed_at_ms>=60000||
    w.started_at_ms<createdMs||w.started_at_ms>=w.observed_at_ms+60000||
    w.expires_at_ms!==deadlineMs||w.expires_at_ms<=w.started_at_ms||w.expires_at_ms-w.started_at_ms>45000||
    w.damage_at_ms<=w.started_at_ms||w.damage_at_ms>=w.expires_at_ms||w.damage_at_ms>=w.observed_at_ms+60000||
    w.damage_at_ms>nowMs||nowMs-w.damage_at_ms>300000||w.impact_elapsed_ms>=45000||
    Math.abs(w.damage_at_ms-w.started_at_ms-w.impact_elapsed_ms)>25||w.damage!==w.health_before-w.health_after||
    (w.source==='native_weapon_health_loss' ? w.spell_id!==0||w.cast_after_dispatch_ms!==0 :
      w.spell_id===0||w.cast_after_dispatch_ms===0||w.cast_after_dispatch_ms>w.impact_elapsed_ms))
    throw Error('attack_claim_binding');
  return w;
}
export function coordinationAttackEvent(soulId:number,w:CoordinationAttackWitness){
  return SoulLifeEventSchema.parse({event_id:crypto.randomUUID(),soul_id:soulId,
    source:{kind:'system',identity:'authority.coordination_attack',boot_id:w.decision_id},
    dedupe_key:'coordination:attack:'+w.decision_id,kind:'coordination.target_damaged',actor_soul_id:soulId,
    actor_generation:w.actor_generation,occurred_at_ms:w.damage_at_ms,observed_at_ms:w.damage_at_ms,
    audience:'self',authority:'observed',payload_version:1,payload:{native_attack:w,
      agreed_action_observed:true,action:'attack_leader_target',...attackScope(w)}});
}
const decode=(v:any)=>typeof v==='string'?JSON.parse(v):v;
export function summarizeCoordinationAttacks(rows:Record<string,any>[],window:{fromMs:number;toMs:number;bootId:string;cohort:number[]}){
  let impacts=0,rejected=0;
  const links:{soulId:number;w:CoordinationAttackWitness;scope:ReturnType<typeof attackScope>}[]=[];
  const seen=new Set<string>(),duplicates=new Set<string>();
  for(const r of rows.slice(0,1000)){if(seen.has(r.decision_id))duplicates.add(r.decision_id);seen.add(r.decision_id);}
  for(const row of rows.slice(0,1000))try{
    const q=decode(row.request_json),result=decode(row.result_json);
    // Validate immutable historical evidence at impact time. Ingestion has a
    // separate five-minute transport limit, never an extended execution lease.
    const w=validateCoordinationAttack(result.native_attack,q,Number(row.created_ms),Number(row.deadline_ms),Number(result.native_attack?.damage_at_ms));
    if(duplicates.has(row.decision_id)||q.decision_id!==row.decision_id||q.character_guid!==Number(row.character_guid)||
      q.player_guid!==Number(row.player_guid)||!window.cohort.includes(Number(row.soul_id))||w.boot_id!==window.bootId||
      Number(row.created_ms)<window.fromMs||w.started_at_ms<window.fromMs||w.damage_at_ms>window.toMs||
      row.state!=='observed'||result.choice!=='accept'||result.action!=='coordinate'||result.dispatch_outcome!=='issued'||
      Number(row.projected)!==1||row.snapshot_hash!==digest(q.snapshot)||row.request_hash!==digest(q))throw Error('attack_window_binding');
    impacts++;
    if(Number(row.reassessed)===1)links.push({soulId:Number(row.soul_id),w,scope:attackScope(w)});
  }catch{rejected++;}
  return {native_target_impacts:impacts,own_committed_reassessments:links.length,grounded_action_links:links.length,
    rejected_witnesses:rejected,truncated:rows.length>1000,covered_actions:['attack_leader_target'],links};
}
export async function inspectCoordinationAttacks(db:Pick<Pool,'query'>,window:{fromMs:number;toMs:number;bootId:string;cohort:number[]}){
  const [rows]=await db.query<RowDataPacket[]>(`SELECT d.*,UNIX_TIMESTAMP(d.created_at)*1000 created_ms,
    UNIX_TIMESTAMP(d.deadline)*1000 deadline_ms,
    EXISTS(SELECT 1 FROM soul_life_event e WHERE e.source_kind='system' AND e.source_identity='authority.coordination_attack'
      AND e.source_boot_id=d.decision_id AND e.actor_soul_id=d.soul_id AND e.audience='self' AND e.authority='observed'
      AND e.event_kind='coordination.target_damaged' AND e.observed_at_ms<=?
      AND JSON_EXTRACT(e.payload_json,'$.native_attack')=JSON_EXTRACT(d.result_json,'$.native_attack')) projected,
    EXISTS(SELECT 1 FROM soul_life_event e JOIN soul_life_decision r ON r.trigger_event_id=e.event_id
      AND r.soul_id=d.soul_id AND r.state='committed' AND r.model='gpt-5.6-luna'
      AND UNIX_TIMESTAMP(r.committed_at)*1000>=e.observed_at_ms AND UNIX_TIMESTAMP(r.committed_at)*1000<=?
      AND JSON_CONTAINS(JSON_EXTRACT(r.result_json,'$.evidence'),JSON_QUOTE(e.event_id))
      WHERE e.source_kind='system' AND e.source_identity='authority.coordination_attack' AND e.source_boot_id=d.decision_id
      AND e.actor_soul_id=d.soul_id AND e.audience='self' AND e.authority='observed'
      AND e.event_kind='coordination.target_damaged'
      AND JSON_EXTRACT(e.payload_json,'$.native_attack')=JSON_EXTRACT(d.result_json,'$.native_attack')) reassessed
    FROM soul_authority_decision d WHERE d.soul_id IN (?) AND d.created_at>=FROM_UNIXTIME(?/1000)
      AND d.created_at<=FROM_UNIXTIME(?/1000) AND JSON_EXTRACT(d.result_json,'$.native_attack') IS NOT NULL
    ORDER BY d.created_at,d.decision_id LIMIT 1001`,[window.toMs,window.toMs,window.cohort,window.fromMs,window.toMs]);
  const bootRows=rows.filter(row=>{
    try{
      const q=decode(row.request_json),w=decode(row.result_json)?.native_attack;
      if(w&&z.string().uuid().safeParse(w.boot_id).success&&w.boot_id!==window.bootId&&typeof q?.snapshot==='string'&&q.snapshot.includes(w.boot_id))return false;
    }catch{}
    return true;
  });
  return {...summarizeCoordinationAttacks(bootRows,window),truncated:rows.length>1000};
}
