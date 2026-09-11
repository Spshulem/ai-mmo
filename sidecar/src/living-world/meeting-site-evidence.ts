import {z} from 'zod';
import type {Pool,PoolConnection,RowDataPacket} from 'mysql2/promise';
import {RendezvousActor,RendezvousTerms} from './rendezvous.ts';
import {payloadHash,WorkConflict} from './actions.ts';
import {currentRendezvousScope} from './native-rendezvous-evidence.ts';
import {verifyRendezvousObligation} from './rendezvous-obligation.ts';
import {reconcileRetiredMeeting} from './meeting-restart-recovery.ts';
const id=z.number().int().positive().max(0xffffffff);
export const MeetingSiteObservation=z.object({kind:z.literal('meeting_site_observation'),event_id:z.string().uuid(),boot_id:z.string().uuid(),
 supplier:RendezvousActor,recipient:RendezvousActor,
 terms:RendezvousTerms.pick({craft_operation_id:true,demand_id:true,item_id:true,count:true}),
 site:z.object({first_guid:id,second_guid:id,observed_ms:z.number().int().positive().safe(),spawn_id:id,
  map_id:z.number().int().nonnegative().max(65535),phase_mask:id,x:z.number().finite(),y:z.number().finite(),z:z.number().finite(),
  first_distance:z.number().finite().min(0).max(5000),second_distance:z.number().finite().min(0).max(5000)}).strict(),
}).strict();
export function validateMeetingSite(raw:unknown,now=Date.now()){
 const q=MeetingSiteObservation.parse(raw);
 if(q.supplier.soul_id===q.recipient.soul_id||q.supplier.character_guid===q.recipient.character_guid||
  q.site.first_guid!==q.supplier.character_guid||q.site.second_guid!==q.recipient.character_guid||
  !Number.isSafeInteger(now)||now<=0||q.site.observed_ms>now||now-q.site.observed_ms>5000)
  throw new WorkConflict('meeting site identity or freshness changed');
 return q;
}
/** Historical read only. Call validateMeetingSite again with the current clock
 * before planning; historical existence never renews observation or grants consent. */
export async function readMeetingSiteObservation(c:PoolConnection,event:string){
 const [rows]=await c.execute<RowDataPacket[]>('SELECT actor_soul_id,occurred_at_ms,payload_hash,payload_exact_text FROM soul_world_event WHERE event_id=? FOR SHARE',[event]);
 const row=rows[0];if(rows.length!==1||typeof row?.payload_exact_text!=='string')throw new WorkConflict('meeting site evidence missing');
 const raw=JSON.parse(row.payload_exact_text),q=MeetingSiteObservation.parse(raw);
 validateMeetingSite(q,q.site.observed_ms);
 if(q.event_id!==event||payloadHash(raw)!==row.payload_hash||Number(row.actor_soul_id)!==q.supplier.soul_id||Number(row.occurred_at_ms)!==q.site.observed_ms)
  throw new WorkConflict('meeting site evidence integrity');
 return q;
}
export class MeetingSiteStore{
 constructor(private db:Pool,private cohort:ReadonlySet<number>,private now=Date.now){}
 async record(raw:unknown){
  const q=MeetingSiteObservation.parse(raw),hash=payloadHash(q),c=await this.db.getConnection();
  try{
   await c.beginTransaction();await currentRendezvousScope(this.db,c,this.cohort,q,this.now);
   const [prior]=await c.execute<RowDataPacket[]>('SELECT event_id FROM soul_world_event WHERE event_id=?',[q.event_id]);
   if(prior.length){
    if(payloadHash(await readMeetingSiteObservation(c,q.event_id))!==hash)throw new WorkConflict('meeting site event reused');
    await c.commit();return {event_id:q.event_id,duplicate:true,command_authorized:false};
   }
   validateMeetingSite(q,this.now());
   await verifyRendezvousObligation(c,q,this.now());
   const [active]=await c.execute<RowDataPacket[]>('SELECT * FROM soul_meeting_plan WHERE active_operation_id=? FOR UPDATE',[q.terms.craft_operation_id]);
   if(active.length===1)await reconcileRetiredMeeting(c,active[0]!,q.boot_id);
   const [held]=await c.execute<RowDataPacket[]>('SELECT reserved_soul_id FROM soul_commitment_participant WHERE reserved_soul_id IN (?,?) FOR SHARE',[q.supplier.soul_id,q.recipient.soul_id]);
   if(held.length)throw new WorkConflict('meeting site participant reserved');
   const [recent]=await c.execute<RowDataPacket[]>(`SELECT event_id FROM soul_world_event WHERE actor_soul_id=? AND occurred_at_ms>?
    AND created_at>TIMESTAMPADD(SECOND,-5,CURRENT_TIMESTAMP(3))
    AND JSON_UNQUOTE(JSON_EXTRACT(payload_json,'$.kind'))='meeting_site_observation' LIMIT 1`,[q.supplier.soul_id,this.now()-10000]);
   if(recent.length)throw new WorkConflict('meeting site observation rate limited');
   const exact=JSON.stringify(q);
   await c.execute('INSERT INTO soul_world_event(event_id,actor_soul_id,occurred_at_ms,payload_hash,payload_json,payload_exact_text) VALUES(?,?,?,?,CAST(? AS JSON),?)',
    [q.event_id,q.supplier.soul_id,q.site.observed_ms,hash,exact,exact]);
   await c.commit();return {event_id:q.event_id,duplicate:false,command_authorized:false};
  }catch(error){await c.rollback();throw error;}finally{c.release();}
 }
}
