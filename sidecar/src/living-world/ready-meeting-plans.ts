import {z} from 'zod';
import type {Pool,RowDataPacket} from 'mysql2/promise';
import {readMeetingPlanIntent} from './meeting-plan-intent.ts';
import {WorkConflict} from './actions.ts';

const uuid=z.string().uuid();
type Intent=Awaited<ReturnType<typeof readMeetingPlanIntent>>;

/** Advisory IDs for current plans whose two independently persisted choices are
 * both meet. The intent reader repeats all body, obligation and reservation
 * checks; callers must fetch intent again before installing a native permit. */
export async function listReadyMeetingPlans(getDb:()=>Pool,cohort:ReadonlySet<number>,expectedBoot:unknown,
 now=Date.now,read=readMeetingPlanIntent){
 const boot=uuid.parse(expectedBoot),db=getDb();
 const [rows]=await db.execute<RowDataPacket[]>(`SELECT p.commitment_id FROM soul_meeting_plan p
  WHERE p.active_operation_id IS NOT NULL AND p.expires_ms>?
   AND NOT EXISTS (SELECT 1 FROM soul_commitment c WHERE c.commitment_id=p.commitment_id)
   AND (SELECT COUNT(*) FROM soul_meeting_choice m WHERE m.commitment_id=p.commitment_id AND m.state='complete')=2
  ORDER BY p.expires_ms,p.commitment_id LIMIT 21`,[now()+5000]);
 const ready:Pick<Intent,'operation_id'|'expires_ms'|'scope'>[]=[];
 for(const row of rows.slice(0,20)){
  try{
   const commitment_id=uuid.parse(row.commitment_id);
   const intent=await read(getDb,cohort,{commitment_id},now);
   if(intent.operation_id!==commitment_id||intent.scope.boot_id!==boot||!intent.both_chose_meet||
    intent.command_authorized!==false||intent.native_offer_required!==true||intent.expires_ms<=now()+5000||
    ![intent.scope.supplier,intent.scope.recipient].every(a=>cohort.has(a.soul_id)))continue;
   ready.push({operation_id:intent.operation_id,expires_ms:intent.expires_ms,scope:intent.scope});
   if(ready.length===2)break;
  }catch(error){
   if(!(error instanceof WorkConflict||error instanceof z.ZodError||error instanceof SyntaxError))throw error;
   // Stale, declined and concurrently claimed plans are simply not ready.
  }
 }
 return {boot_id:boot,plans:ready,truncated:rows.length>20,revalidation_required:true as const,
  command_authorized:false as const,native_offer_required:true as const};
}
