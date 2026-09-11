import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import type {Pool,PoolConnection,RowDataPacket} from 'mysql2/promise';
import {RendezvousScopeSchema,type RendezvousScope} from './rendezvous.ts';
import {payloadHash,WorkConflict} from './actions.ts';
import {readMeetingSiteObservation,validateMeetingSite} from './meeting-site-evidence.ts';
import {currentRendezvousScope} from './native-rendezvous-evidence.ts';
import {verifyRendezvousObligation} from './rendezvous-obligation.ts';
export const MeetingPlanRequest=z.object({event_id:z.string().uuid()}).strict();
export function canSupersedeMeetingCommitment(state:unknown,version:unknown){
 const n=Number(version);
 return typeof state==='string'&&['failed','expired','cancelled','declined'].includes(state)&&Number.isSafeInteger(n)&&n>0;
}
export function canReconcileRetiredMeeting(state:unknown,version:unknown,oldBoot:unknown,currentBoot:unknown,deliveryPlans:number){
 return state==='indeterminate'&&Number(version)===3&&typeof oldBoot==='string'&&typeof currentBoot==='string'&&
  oldBoot!==currentBoot&&deliveryPlans===0;
}
export function projectMeetingPlan(row:Record<string,unknown>,now:number){
 if(typeof row.scope_exact_text!=='string'||!Number.isSafeInteger(now)||now<=0)throw new WorkConflict('meeting plan integrity');
 const scope=RendezvousScopeSchema.parse(JSON.parse(row.scope_exact_text));
 const created=Number(row.created_ms),expires=Number(row.expires_ms);
 if(payloadHash(scope)!==row.scope_hash||scope.commitment_id!==row.commitment_id||
  scope.terms.craft_operation_id!==row.craft_operation_id||!Number.isSafeInteger(created)||created<=0||
  !Number.isSafeInteger(expires)||expires!==created+60000)throw new WorkConflict('meeting plan integrity');
 return {scope,site_event_id:z.string().uuid().parse(row.site_event_id),expires_ms:expires,
  state:row.active_operation_id===row.craft_operation_id&&expires>now?'current' as const:'expired' as const,
  command_authorized:false as const,native_offer_required:true as const};
}
/** Legacy explicitly configured trials have no plan row. Discovered plans must
 * remain exact and current before and after model inference. */
export async function assertCurrentMeetingPlan(c:PoolConnection,scope:RendezvousScope,now:number){
 const [rows]=await c.execute<RowDataPacket[]>('SELECT * FROM soul_meeting_plan WHERE commitment_id=? FOR SHARE',[scope.commitment_id]);
 if(!rows.length)return;
 const plan=projectMeetingPlan(rows[0]!,now);
 if(plan.state!=='current'||payloadHash(plan.scope)!==payloadHash(scope))throw new WorkConflict('meeting plan expired or changed');
}
/** Serializes on current actor mappings. A site retry cannot mint a new meeting,
 * renew its clock, overwrite a started agreement, or reserve either participant. */
export class MeetingPlanStore{
 constructor(private db:Pool,private cohort:ReadonlySet<number>,private now=Date.now){}
 async promote(raw:unknown){
  const {event_id}=MeetingPlanRequest.parse(raw),c=await this.db.getConnection();
  try{
   await c.beginTransaction();
   // Read without a row lock before acquiring the canonical actor locks. Site
   // rows are immutable; read/hash-check again after locking, never trust input.
   const [event]=await c.execute<RowDataPacket[]>('SELECT payload_exact_text FROM soul_world_event WHERE event_id=?',[event_id]);
   if(event.length!==1||typeof event[0]!.payload_exact_text!=='string')throw new WorkConflict('meeting site missing');
   const candidate=JSON.parse(event[0]!.payload_exact_text);
   const identity=validateMeetingSite(candidate,candidate?.site?.observed_ms);
   await currentRendezvousScope(this.db,c,this.cohort,identity,this.now);
   const site=await readMeetingSiteObservation(c,event_id);
   const [prior]=await c.execute<RowDataPacket[]>('SELECT * FROM soul_meeting_plan WHERE site_event_id=? FOR UPDATE',[event_id]);
   if(prior.length){const result=projectMeetingPlan(prior[0]!,this.now());await c.commit();return {...result,duplicate:true};}
   validateMeetingSite(site,this.now());await verifyRendezvousObligation(c,site,this.now());
   const [held]=await c.execute<RowDataPacket[]>('SELECT reserved_soul_id FROM soul_commitment_participant WHERE reserved_soul_id IN (?,?) FOR SHARE',[site.supplier.soul_id,site.recipient.soul_id]);
   if(held.length)throw new WorkConflict('meeting participant reserved');
   const operation=site.terms.craft_operation_id;
   const [active]=await c.execute<RowDataPacket[]>('SELECT * FROM soul_meeting_plan WHERE active_operation_id=? FOR UPDATE',[operation]);
   if(active.length){
    const old=projectMeetingPlan(active[0]!,this.now());
    if(old.state==='current'){
     if(old.scope.boot_id!==site.boot_id||payloadHash(old.scope.supplier)!==payloadHash(site.supplier)||
      payloadHash(old.scope.recipient)!==payloadHash(site.recipient))throw new WorkConflict('active meeting identity changed');
     await c.commit();return {...old,duplicate:true};
    }
    const [agreements]=await c.execute<RowDataPacket[]>('SELECT commitment_id,state,version FROM soul_commitment WHERE commitment_id=? FOR UPDATE',[old.scope.commitment_id]);
    if(agreements.length){
     const agreement=agreements[0]!,state=String(agreement.state),version=Number(agreement.version);
     if(state==='indeterminate'){
      const [deliveries]=await c.execute<RowDataPacket[]>('SELECT meeting_commitment_id FROM soul_dynamic_delivery_plan WHERE meeting_commitment_id=? FOR SHARE',[old.scope.commitment_id]);
      if(canReconcileRetiredMeeting(state,version,old.scope.boot_id,site.boot_id,deliveries.length)){
       // Rendezvous dispatch mutates only in-memory movement. A retired boot
       // destroys its permit and targets, while the durable native marker
       // prevents reinstallation. Economic work is never recovered this way.
       const failureOperation=randomUUID(),payload={kind:'rendezvous_restart_failure',commitment_id:old.scope.commitment_id,
        retired_boot_id:old.scope.boot_id,replacement_boot_id:site.boot_id},exact=JSON.stringify(payload);
       await c.execute("UPDATE soul_commitment SET state='failed',version=4,updated_at=CURRENT_TIMESTAMP(3) WHERE commitment_id=? AND state='indeterminate' AND version=3",
        [old.scope.commitment_id]);
       await c.execute('UPDATE soul_commitment_participant SET reserved_soul_id=NULL WHERE commitment_id=?',[old.scope.commitment_id]);
       await c.execute(`INSERT INTO soul_commitment_event(operation_id,commitment_id,payload_hash,payload_json,payload_exact_text,resulting_state,resulting_version)
        VALUES(?,?,?,CAST(? AS JSON),?,'failed',4)`,[failureOperation,old.scope.commitment_id,payloadHash(payload),exact,exact]);
       agreement.state='failed';agreement.version=4;
      }
     }
     // A terminal failure is reconciled only when the commitment reached the
     // terminal version used by the rendezvous result store. Fulfilled meetings
     // remain pinned while their delivery handoff is in flight; indeterminate
     // and quarantined work must never be silently superseded.
     if(!canSupersedeMeetingCommitment(String(agreement.state),Number(agreement.version)))
      throw new WorkConflict('meeting agreement requires reconciliation');
    }
    await c.execute('UPDATE soul_meeting_plan SET active_operation_id=NULL WHERE commitment_id=?',[old.scope.commitment_id]);
   }
   const {spawn_id,map_id,phase_mask,x,y,z:height}=site.site;
   const scope=RendezvousScopeSchema.parse({commitment_id:randomUUID(),boot_id:site.boot_id,supplier:site.supplier,recipient:site.recipient,
    terms:{kind:'rendezvous',supplier_soul_id:site.supplier.soul_id,recipient_soul_id:site.recipient.soul_id,...site.terms,
     meeting:{spawn_id,map_id,phase_mask,x,y,z:height}}});
   const at=this.now();if(!Number.isSafeInteger(at)||at<=0)throw new WorkConflict('invalid plan clock');
   const row={commitment_id:scope.commitment_id,site_event_id:event_id,craft_operation_id:operation,active_operation_id:operation,
    scope_exact_text:JSON.stringify(scope),scope_hash:payloadHash(scope),created_ms:at,expires_ms:at+60000};
   await c.execute('INSERT INTO soul_meeting_plan(commitment_id,site_event_id,craft_operation_id,active_operation_id,scope_exact_text,scope_hash,created_ms,expires_ms) VALUES(?,?,?,?,?,?,?,?)',
    [row.commitment_id,event_id,operation,operation,row.scope_exact_text,row.scope_hash,at,row.expires_ms]);
   const result=projectMeetingPlan(row,this.now());await c.commit();return {...result,duplicate:false};
  }catch(e){await c.rollback();throw e;}finally{c.release();}
 }
}
