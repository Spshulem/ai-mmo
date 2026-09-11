import {randomUUID} from 'node:crypto';
import type {Pool,PoolConnection,RowDataPacket} from 'mysql2/promise';
import {payloadHash,WorkConflict} from './actions.ts';
import {RendezvousScopeSchema} from './rendezvous.ts';

export function canReconcileRetiredMeeting(state:unknown,version:unknown,oldBoot:unknown,currentBoot:unknown,deliveryPlans:number){
 return state==='indeterminate'&&Number(version)===3&&typeof oldBoot==='string'&&typeof currentBoot==='string'&&
  oldBoot!==currentBoot&&deliveryPlans===0;
}

/** Reconcile only movement whose owning native boot is gone. A meeting with a
 * dynamic delivery plan is economic work and is deliberately left unresolved. */
export async function reconcileRetiredMeeting(c:PoolConnection,row:RowDataPacket,currentBoot:string){
 if(typeof row.scope_exact_text!=='string'||row.active_operation_id!==row.craft_operation_id)
  throw new WorkConflict('meeting restart integrity');
 const scope=RendezvousScopeSchema.parse(JSON.parse(row.scope_exact_text));
 if(payloadHash(scope)!==row.scope_hash||scope.commitment_id!==row.commitment_id||
  scope.terms.craft_operation_id!==row.craft_operation_id)throw new WorkConflict('meeting restart integrity');
 const [agreements]=await c.execute<RowDataPacket[]>('SELECT commitment_id,state,version FROM soul_commitment WHERE commitment_id=? FOR UPDATE',[scope.commitment_id]);
 if(agreements.length!==1)return false;
 const agreement=agreements[0]!;
 if(agreement.state!=='indeterminate')return false;
 const [deliveries]=await c.execute<RowDataPacket[]>('SELECT meeting_commitment_id FROM soul_dynamic_delivery_plan WHERE meeting_commitment_id=? FOR SHARE',[scope.commitment_id]);
 if(!canReconcileRetiredMeeting(agreement.state,agreement.version,scope.boot_id,currentBoot,deliveries.length))return false;
 const operation=randomUUID(),payload={kind:'rendezvous_restart_failure',commitment_id:scope.commitment_id,
  retired_boot_id:scope.boot_id,replacement_boot_id:currentBoot},exact=JSON.stringify(payload);
 await c.execute("UPDATE soul_commitment SET state='failed',version=4,updated_at=CURRENT_TIMESTAMP(3) WHERE commitment_id=? AND state='indeterminate' AND version=3",
  [scope.commitment_id]);
 await c.execute('UPDATE soul_commitment_participant SET reserved_soul_id=NULL WHERE commitment_id=?',[scope.commitment_id]);
 await c.execute(`INSERT INTO soul_commitment_event(operation_id,commitment_id,payload_hash,payload_json,resulting_state,resulting_version)
  VALUES(?,?,?,CAST(? AS JSON),'failed',4)`,[operation,scope.commitment_id,payloadHash(payload),exact]);
 return true;
}

export async function reconcileRetiredMeetingOperation(db:Pool,craftOperation:string,currentBoot:string){
 const c=await db.getConnection();
 try{
  await c.beginTransaction();
  const [plans]=await c.execute<RowDataPacket[]>('SELECT * FROM soul_meeting_plan WHERE active_operation_id=? FOR UPDATE',[craftOperation]);
  const reconciled=plans.length===1&&await reconcileRetiredMeeting(c,plans[0]!,currentBoot);
  await c.commit();return reconciled;
 }catch(error){await c.rollback();throw error;}finally{c.release();}
}
