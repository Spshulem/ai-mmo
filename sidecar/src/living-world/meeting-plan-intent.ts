import {z} from 'zod';
import type {Pool,RowDataPacket} from 'mysql2/promise';
import {projectMeetingPlan} from './meeting-plan.ts';
import {consumeMeetingChoices} from './meeting-choice-consumption.ts';
import {WorkConflict} from './actions.ts';
export const MeetingPlanIntentRequest=z.object({commitment_id:z.string().uuid()}).strict();
/** The caller supplies only a plan ID, never native scope or a destination.
 * Reading intention is not a native grant, consent, reservation or dispatch. */
export async function readMeetingPlanIntent(getDb:()=>Pool,cohort:ReadonlySet<number>,raw:unknown,now=Date.now){
 const request=MeetingPlanIntentRequest.parse(raw),db=getDb();
 const [rows]=await db.execute<RowDataPacket[]>('SELECT * FROM soul_meeting_plan WHERE commitment_id=?',[request.commitment_id]);
 if(rows.length!==1)throw new WorkConflict('meeting plan missing');
 const plan=projectMeetingPlan(rows[0]!,now());
 if(plan.scope.commitment_id!==request.commitment_id||plan.state!=='current'||plan.expires_ms<=now()+5000||
  ![plan.scope.supplier,plan.scope.recipient].every(a=>cohort.has(a.soul_id)))throw new WorkConflict('meeting plan unavailable');
 const intent=await consumeMeetingChoices(getDb,cohort,plan.scope,plan.scope,now);
 const expires=Math.min(plan.expires_ms,intent.expires_ms);
 if(expires<=now()+5000)throw new WorkConflict('meeting plan intent expired');
 return {operation_id:plan.scope.commitment_id,scope:plan.scope,expires_ms:expires,choices:intent.choices,
  both_chose_meet:intent.choices.every(c=>c.choice==='meet'),command_authorized:false as const,native_offer_required:true as const};
}
