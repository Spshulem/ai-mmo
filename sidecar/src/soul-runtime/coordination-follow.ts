import {z} from 'zod';
import type {Pool,RowDataPacket} from 'mysql2/promise';
import {createHash} from 'node:crypto';
import {SoulLifeEventSchema} from './continuous-life.ts';

const uint=z.number().int().nonnegative().max(0xffffffff),positive=uint.refine(n=>n>0);
const clock=z.number().int().positive().safe();
const rawGuid=z.string().regex(/^[1-9][0-9]{0,19}$/).refine(v=>BigInt(v)<=0xffffffffffffffffn);
export const CoordinationFollowWitnessSchema=z.object({format:z.literal('native-consented-follow-arrival-v1'),
  decision_id:z.string().uuid(),boot_id:z.string().uuid(),snapshot:z.string().min(1).max(1000),
  character_guid:positive,player_guid:positive,native_generation:clock,peer_native_generation:clock,
  actor_generation:z.number().int().nonnegative().safe(),target_guid:rawGuid,observed_at_ms:clock,
  expires_at_ms:clock,started_at_ms:clock,arrived_at_ms:clock,spline_id:positive,
  initial_distance:z.number().finite().gt(10),final_distance:z.number().finite().min(0).max(10),
  actor_displacement:z.number().finite().min(2)}).strict();
export type CoordinationFollowWitness=z.infer<typeof CoordinationFollowWitnessSchema>;
export function followScope(w:Pick<CoordinationFollowWitness,'snapshot'|'boot_id'|'character_guid'|'native_generation'|
  'player_guid'|'peer_native_generation'|'target_guid'>){
  const p=w.snapshot.split(':');
  if(p.length!==12||p[0]!==w.boot_id||p[1]!==String(w.character_guid)||p[2]!==String(w.native_generation)||
    p[3]!==String(w.player_guid)||p[4]!==String(w.peer_native_generation)||p[10]!==w.target_guid||p[11]!=='do follow'||
    !rawGuid.safeParse(p[9]).success||!p.slice(5,9).every(v=>/^(0|[1-9][0-9]*)$/.test(v)&&uint.safeParse(Number(v)).success)||
    (Number(p[7])&Number(p[8]))===0)throw Error('follow_scope');
  return {map_id:Number(p[5]),instance_id:Number(p[6]),group_guid:p[9]};
}
export function validateCoordinationFollow(raw:unknown,q:{decision_id:string;character_guid:number;player_guid:number;
  channel:string;snapshot:string;options:{action:string}[]},createdMs:number,deadlineMs:number,nowMs:number){
  const w=CoordinationFollowWitnessSchema.parse(raw);followScope(w);
  if(![createdMs,deadlineMs,nowMs].every(Number.isSafeInteger)||q.decision_id!==w.decision_id||
    q.character_guid!==w.character_guid||q.player_guid!==w.player_guid||w.character_guid===w.player_guid||
    !['party','raid','battleground'].includes(q.channel)||!q.options.some(o=>o.action==='coordinate')||
    !q.snapshot.endsWith('|'+w.snapshot)||w.observed_at_ms>createdMs||createdMs-w.observed_at_ms>=60000||
    w.started_at_ms<createdMs||w.started_at_ms>=w.observed_at_ms+60000||
    w.expires_at_ms!==deadlineMs||w.expires_at_ms<=w.started_at_ms||w.expires_at_ms-w.started_at_ms>45000||
    w.arrived_at_ms<=w.started_at_ms||w.arrived_at_ms>=w.expires_at_ms||w.arrived_at_ms>=w.observed_at_ms+60000||
    w.arrived_at_ms>nowMs||nowMs-w.arrived_at_ms>300000||w.initial_distance-w.final_distance<2)
    throw Error('follow_claim_binding');
  return w;
}
export function coordinationFollowEvent(soulId:number,w:CoordinationFollowWitness){
  return SoulLifeEventSchema.parse({event_id:crypto.randomUUID(),soul_id:soulId,
    source:{kind:'system',identity:'authority.coordination_follow',boot_id:w.decision_id},
    dedupe_key:'coordination:follow:'+w.decision_id,kind:'coordination.follow_arrived',actor_soul_id:soulId,
    actor_generation:w.actor_generation,occurred_at_ms:w.arrived_at_ms,observed_at_ms:w.arrived_at_ms,
    audience:'self',authority:'observed',payload_version:1,payload:{native_follow:w,
      agreed_action_observed:true,action:'follow_leader',...followScope(w)}});
}
const decode=(v:any)=>typeof v==='string'?JSON.parse(v):v;
export function summarizeCoordinationFollows(rows:Record<string,any>[],window:{fromMs:number;toMs:number;bootId:string;cohort:number[]}){
  let arrivals=0,reassessed=0,rejected=0;
  const seen=new Set<string>(),duplicates=new Set<string>();
  for(const r of rows.slice(0,1000)){if(seen.has(r.decision_id))duplicates.add(r.decision_id);seen.add(r.decision_id);}
  for(const row of rows.slice(0,1000))try{
    const q=decode(row.request_json),result=decode(row.result_json);
    // Historical coverage validates at arrival, not at the time of today's
    // report. Ingestion has its own bounded transport freshness check.
    const w=validateCoordinationFollow(result.native_follow,q,Number(row.created_ms),Number(row.deadline_ms),Number(result.native_follow?.arrived_at_ms));
    if(duplicates.has(row.decision_id)||q.decision_id!==row.decision_id||q.character_guid!==Number(row.character_guid)||
      q.player_guid!==Number(row.player_guid)||!window.cohort.includes(Number(row.soul_id))||w.boot_id!==window.bootId||
      w.started_at_ms<window.fromMs||w.arrived_at_ms>window.toMs||row.state!=='observed'||result.choice!=='accept'||result.action!=='coordinate'||
      result.dispatch_outcome!=='issued'||!Number(row.projected)||
      row.snapshot_hash!==createHash('sha256').update(JSON.stringify(q.snapshot)).digest('hex'))throw Error('follow_window_binding');
    arrivals++;if(Number(row.reassessed)===1)reassessed++;
  }catch{rejected++;}
  return {native_follow_arrivals:arrivals,own_committed_reassessments:reassessed,grounded_action_links:reassessed,
    rejected_witnesses:rejected,truncated:rows.length>1000,covered_actions:['follow_leader'],
    battle_match_join_certified:false,attack_damage_certified:false};
}
export async function inspectCoordinationFollows(db:Pick<Pool,'query'>,window:{fromMs:number;toMs:number;bootId:string;cohort:number[]}){
  const [rows]=await db.query<RowDataPacket[]>(`SELECT d.*,UNIX_TIMESTAMP(d.created_at)*1000 created_ms,
    UNIX_TIMESTAMP(d.deadline)*1000 deadline_ms,
    EXISTS(SELECT 1 FROM soul_life_event e WHERE e.source_kind='system' AND e.source_identity='authority.coordination_follow'
      AND e.source_boot_id=d.decision_id AND e.actor_soul_id=d.soul_id AND e.audience='self' AND e.authority='observed'
      AND e.event_kind='coordination.follow_arrived' AND e.observed_at_ms<=?
      AND JSON_EXTRACT(e.payload_json,'$.native_follow')=JSON_EXTRACT(d.result_json,'$.native_follow')) projected,
    EXISTS(SELECT 1 FROM soul_life_event e JOIN soul_life_decision r ON r.trigger_event_id=e.event_id
      AND r.soul_id=d.soul_id AND r.state='committed' AND r.model='gpt-5.6-luna'
      AND UNIX_TIMESTAMP(r.committed_at)*1000>=e.observed_at_ms AND UNIX_TIMESTAMP(r.committed_at)*1000<=?
      AND JSON_CONTAINS(JSON_EXTRACT(r.result_json,'$.evidence'),JSON_QUOTE(e.event_id))
      WHERE e.source_kind='system' AND e.source_identity='authority.coordination_follow' AND e.source_boot_id=d.decision_id
      AND e.actor_soul_id=d.soul_id AND e.audience='self' AND e.authority='observed'
      AND e.event_kind='coordination.follow_arrived'
      AND JSON_EXTRACT(e.payload_json,'$.native_follow')=JSON_EXTRACT(d.result_json,'$.native_follow')) reassessed
    FROM soul_authority_decision d WHERE d.soul_id IN (?) AND d.created_at>=FROM_UNIXTIME(?/1000)
      AND d.created_at<=FROM_UNIXTIME(?/1000) AND JSON_EXTRACT(d.result_json,'$.native_follow') IS NOT NULL
    ORDER BY d.created_at,d.decision_id LIMIT 1001`,[window.toMs,window.toMs,window.cohort,window.fromMs,window.toMs]);
  const bootRows=rows.filter(row=>{
    try{
      const q=decode(row.request_json),w=decode(row.result_json)?.native_follow;
      if(w&&z.string().uuid().safeParse(w.boot_id).success&&w.boot_id!==window.bootId&&typeof q?.snapshot==='string'&&q.snapshot.includes(w.boot_id))return false;
    }catch{}
    return true;
  });
  return {...summarizeCoordinationFollows(bootRows,window),truncated:rows.length>1000};
}
