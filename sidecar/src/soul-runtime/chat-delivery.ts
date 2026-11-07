import { z } from 'zod';
import { SoulLifeEventSchema } from './continuous-life.ts';
import type { Pool,RowDataPacket } from 'mysql2/promise';
import { createHash } from 'node:crypto';
import {inspectCoordinationFollows} from './coordination-follow.ts';

const uint=z.number().int().nonnegative().max(0xffffffff),positive=uint.refine(n=>n>0);
const clock=z.number().int().positive().safe();
const fields={boot_id:z.string().uuid(),channel:z.enum(['whisper','say']),snapshot:z.string().min(1).max(500),
  character_guid:positive,native_generation:clock,recipient_guid:positive,recipient_native_generation:clock,
  actor_generation:z.number().int().nonnegative().safe(),map_id:uint,instance_id:uint,phase_mask:positive,
  recipient_map_id:uint,recipient_instance_id:uint,recipient_phase_mask:positive,observed_at_ms:clock};
export const ChatObservationSchema=z.object({format:z.literal('native-directed-chat-context-v1'),...fields}).strict();
export const ChatDeliveryWitnessSchema=z.object({format:z.literal('native-directed-chat-delivery-v1'),...fields,
  decision_id:z.string().uuid(),evidence_source:z.enum(['native_target_whisper_packet','native_public_say_dispatch']),
  client_read_verified:z.literal(false)}).strict();
export type ChatObservation=z.infer<typeof ChatObservationSchema>;
export type ChatDeliveryWitness=z.infer<typeof ChatDeliveryWitnessSchema>;
export function chatSnapshot(o:ChatObservation|ChatDeliveryWitness){
  return [o.boot_id,o.channel,o.character_guid,o.native_generation,o.recipient_guid,o.recipient_native_generation,
    o.map_id,o.instance_id,o.phase_mask,o.recipient_map_id,o.recipient_instance_id,o.recipient_phase_mask].join(':');
}

/** Immutable speech attribution. No claim about client reading or agreed action. */
export function validateChatDelivery(raw:unknown,request:{decision_id:string;character_guid:number;player_guid:number;
  channel:string;snapshot:string;chat_observation?:unknown},createdMs:number,nowMs:number){
  const w=ChatDeliveryWitnessSchema.parse(raw),o=ChatObservationSchema.parse(request.chat_observation);
  const keys=['boot_id','channel','snapshot','character_guid','native_generation','recipient_guid',
    'recipient_native_generation','actor_generation','map_id','instance_id','phase_mask',
    'recipient_map_id','recipient_instance_id','recipient_phase_mask'] as const;
  if(keys.some(k=>w[k]!==o[k])||o.snapshot!==chatSnapshot(o)||w.snapshot!==chatSnapshot(w)||
    !Number.isSafeInteger(createdMs)||!Number.isSafeInteger(nowMs)||createdMs>nowMs||
    request.decision_id!==w.decision_id||request.character_guid!==w.character_guid||
    request.player_guid!==w.recipient_guid||request.channel!==w.channel||w.character_guid===w.recipient_guid||
    !request.snapshot.endsWith('|'+o.snapshot)||o.observed_at_ms>createdMs||createdMs-o.observed_at_ms>=60000||
    w.observed_at_ms<createdMs||w.observed_at_ms>=o.observed_at_ms+60000||w.observed_at_ms>nowMs||
    (w.channel==='whisper' ? w.evidence_source!=='native_target_whisper_packet' :
      w.evidence_source!=='native_public_say_dispatch'||w.map_id!==w.recipient_map_id||
      w.instance_id!==w.recipient_instance_id||(w.phase_mask&w.recipient_phase_mask)===0))
    throw Error('chat_delivery_binding');
  return w;
}
export function chatDeliveryEvent(soulId:number,w:ChatDeliveryWitness){
  return SoulLifeEventSchema.parse({event_id:crypto.randomUUID(),soul_id:soulId,
    source:{kind:'system',identity:'authority.chat_delivery',boot_id:w.decision_id},
    dedupe_key:'chat:delivery:'+w.decision_id,kind:'chat.delivery_observed',actor_soul_id:soulId,
    actor_generation:w.actor_generation,occurred_at_ms:w.observed_at_ms,observed_at_ms:w.observed_at_ms,
    audience:'self',authority:'observed',payload_version:1,payload:{native_delivery:w,
      speech_dispatch_observed:true,client_read_verified:false,agreed_action_observed:false}});
}

export const CHAT_DELIVERY_SQL=`SELECT d.decision_id,d.soul_id,d.character_guid,d.player_guid,d.state,
  d.request_json,d.snapshot_hash,d.result_json,UNIX_TIMESTAMP(d.created_at)*1000 created_ms,
  EXISTS(SELECT 1 FROM soul_life_event e WHERE e.source_kind='system' AND e.source_identity='authority.chat_delivery'
    AND e.source_boot_id=d.decision_id AND e.actor_soul_id=d.soul_id AND e.audience='self' AND e.authority='observed'
    AND e.event_kind='chat.delivery_observed' AND e.observed_at_ms<=?
    AND JSON_EXTRACT(e.payload_json,'$.native_delivery')=JSON_EXTRACT(d.result_json,'$.chat_native_delivery')) projected,
  EXISTS(SELECT 1 FROM soul_life_event e JOIN soul_life_decision r ON r.trigger_event_id=e.event_id
    AND r.soul_id=d.soul_id AND r.state='committed' AND r.model='gpt-5.6-luna'
    AND UNIX_TIMESTAMP(r.committed_at)*1000>=e.observed_at_ms AND UNIX_TIMESTAMP(r.committed_at)*1000<=?
    AND JSON_CONTAINS(JSON_EXTRACT(r.result_json,'$.evidence'),JSON_QUOTE(e.event_id))
    WHERE e.source_kind='system' AND e.source_identity='authority.chat_delivery' AND e.source_boot_id=d.decision_id
    AND e.actor_soul_id=d.soul_id AND e.audience='self' AND e.authority='observed'
    AND e.event_kind='chat.delivery_observed'
    AND JSON_EXTRACT(e.payload_json,'$.native_delivery')=JSON_EXTRACT(d.result_json,'$.chat_native_delivery')) reassessed
  FROM soul_authority_decision d WHERE d.soul_id IN (?) AND d.created_at>=FROM_UNIXTIME(?/1000)
    AND d.created_at<=FROM_UNIXTIME(?/1000)
    AND JSON_UNQUOTE(JSON_EXTRACT(d.request_json,'$.channel')) IN ('whisper','say')
  ORDER BY d.created_at,d.decision_id LIMIT 1001`;
const decode=(v:any)=>typeof v==='string'?JSON.parse(v):v;
export function summarizeChatDeliveries(rows:Record<string,any>[],window:{fromMs:number;toMs:number;bootId:string;cohort:number[]}){
  let whispers=0,say=0,reassessed=0,rejected=0,legacy=0;
  const seen=new Set<string>(),duplicates=new Set<string>();
  for(const r of rows.slice(0,1000)){if(seen.has(r.decision_id))duplicates.add(r.decision_id);seen.add(r.decision_id);}
  for(const row of rows.slice(0,1000)){
    try{
      const q=decode(row.request_json),result=decode(row.result_json);
      if(!result?.chat_native_delivery){if(result?.delivery_outcome==='native_accepted')legacy++;continue;}
      const w=validateChatDelivery(result.chat_native_delivery,q,Number(row.created_ms),window.toMs);
      if(duplicates.has(row.decision_id)||q.decision_id!==row.decision_id||q.character_guid!==Number(row.character_guid)||
        q.player_guid!==Number(row.player_guid)||!window.cohort.includes(Number(row.soul_id))||w.boot_id!==window.bootId||
        Number(row.created_ms)<window.fromMs||!['ready','claimed','observed'].includes(row.state)||
        result.delivery_outcome!=='native_accepted'||!Number(row.projected)||
        row.snapshot_hash!==createHash('sha256').update(JSON.stringify(q.snapshot)).digest('hex'))throw Error('chat_window_binding');
      if(w.channel==='whisper')whispers++;else say++;
      if(Number(row.reassessed)===1)reassessed++;
    }catch{rejected++;}
  }
  return {status:'coverage_gap',targeted_whisper_native_dispatches:whispers,public_say_native_dispatches:say,
    own_committed_reassessments:reassessed,legacy_transport_reports:legacy,rejected_witnesses:rejected,truncated:rows.length>1000,
    grounded_action_links:0,client_read_certified:false,lifecycle_certified:false,
    missing_witnesses:[...(whispers?[]:['boot_body_bound_targeted_whisper']),...(say?[]:['boot_body_bound_public_say']),
      ...(reassessed<whispers+say?['own_delivery_reassessment']:[]),'grounded_consented_action_link']};
}
export async function inspectChatDeliveries(db:Pick<Pool,'query'>,window:{fromMs:number;toMs:number;bootId:string;cohort:number[]},
  attack={native_target_impacts:0,own_committed_reassessments:0,grounded_action_links:0,rejected_witnesses:0,truncated:false}){
  const [rows]=await db.query<RowDataPacket[]>(CHAT_DELIVERY_SQL,[window.toMs,window.toMs,window.cohort,window.fromMs,window.toMs]);
  const bootRows=rows.filter(row=>{
    try{
      const q=decode(row.request_json),result=decode(row.result_json),w=result?.chat_native_delivery,o=q?.chat_observation;
      if(w&&o&&z.string().uuid().safeParse(w.boot_id).success&&w.boot_id===o.boot_id&&w.boot_id!==window.bootId)return false;
    }catch{}
    return true;
  });
  const speech={...summarizeChatDeliveries(bootRows,window),truncated:rows.length>1000},follow=await inspectCoordinationFollows(db,window);
  const complete=speech.targeted_whisper_native_dispatches>0&&speech.public_say_native_dispatches>0&&
    speech.own_committed_reassessments===speech.targeted_whisper_native_dispatches+speech.public_say_native_dispatches&&
    follow.grounded_action_links+attack.grounded_action_links>0&&!speech.truncated&&!follow.truncated&&!attack.truncated&&
    speech.rejected_witnesses===0&&follow.rejected_witnesses===0&&attack.rejected_witnesses===0;
  return {...speech,grounded_action_links:follow.grounded_action_links+attack.grounded_action_links,consented_follow:follow,consented_attack:attack,
    status:complete?'native_lifecycle_observed':'coverage_gap',lifecycle_certified:complete,
    missing_witnesses:speech.missing_witnesses.filter(w=>w!=='grounded_consented_action_link'||follow.grounded_action_links+attack.grounded_action_links===0)};
}
