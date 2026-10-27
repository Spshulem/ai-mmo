import {z} from 'zod';
import {digest} from './authority.ts';
import {followScope} from './coordination-follow.ts';

const clock=z.number().int().nonnegative().safe();
export const NativeFollowTimeActionSchema=z.object({kind:z.literal('follow_navigation'),adapter:z.literal('coordination'),
  decision_id:z.string().uuid(),snapshot:z.string().min(1).max(1000),target_id:clock.refine(n=>n>0&&n<=0xffffffff),
  peer_native_generation:clock.refine(n=>n>0),observed_at_ms:clock.refine(n=>n>0),dispatched_at_ms:clock,
  expires_at_ms:clock,from_ms:clock,to_ms:clock,milliseconds:clock.min(1).max(60000)}).strict();
export type NativeFollowTimeAction=z.infer<typeof NativeFollowTimeActionSchema>;
type Owner={boot_id:string;soul_id:number;character_guid:number;native_generation:number;actor_generation:number};
const decode=(v:any)=>typeof v==='string'?JSON.parse(v):v;

/** Separate authority, never a synthetic activity lease. Historical original
 * consent/claim is required; timing does not create an inbox event or a choice. */
export function validateNativeFollowTime(r:Owner,a:NativeFollowTimeAction,row:Record<string,any>){
  const q=decode(row.request_json),result=decode(row.result_json),created=Number(row.created_ms),deadline=Number(row.deadline_ms);
  followScope({boot_id:r.boot_id,character_guid:r.character_guid,native_generation:r.native_generation,
    player_guid:a.target_id,peer_native_generation:a.peer_native_generation,target_guid:String(a.target_id),snapshot:a.snapshot});
  if(!q||!result||row.decision_id!==a.decision_id||q.decision_id!==a.decision_id||Number(row.soul_id)!==r.soul_id||
    Number(row.character_guid)!==r.character_guid||q.character_guid!==r.character_guid||
    Number(row.player_guid)!==a.target_id||q.player_guid!==a.target_id||r.character_guid===a.target_id||
    !['party','raid','battleground'].includes(q.channel)||!q.options?.some((o:any)=>o.action==='coordinate')||
    typeof q.snapshot!=='string'||!q.snapshot.endsWith('|'+a.snapshot)||row.request_hash!==digest(q)||row.snapshot_hash!==digest(q.snapshot)||
    row.state!=='observed'||result.choice!=='accept'||result.action!=='coordinate'||result.dispatch_outcome!=='issued'||
    !Number.isSafeInteger(created)||!Number.isSafeInteger(deadline)||a.observed_at_ms>created||created-a.observed_at_ms>=60000||
    a.dispatched_at_ms<created||a.from_ms<a.dispatched_at_ms||a.to_ms>=a.observed_at_ms+60000||
    a.expires_at_ms!==deadline||deadline<=a.dispatched_at_ms||deadline-a.dispatched_at_ms>45000)
    throw Error('native_time_follow_authority');
}
export const NATIVE_FOLLOW_TIME_SQL=`SELECT *,UNIX_TIMESTAMP(created_at)*1000 created_ms,
 UNIX_TIMESTAMP(deadline)*1000 deadline_ms FROM soul_authority_decision WHERE decision_id=? LIMIT 2`;
