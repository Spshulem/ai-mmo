import type {Pool,RowDataPacket} from 'mysql2/promise';
import {OperationSchema,ProposalSchema} from './commitments.ts';
import {RendezvousOffer} from './rendezvous.ts';
import {RendezvousResult} from './rendezvous-result.ts';
import {projectMeetingPlan} from './meeting-plan.ts';
import {WorkConflict} from './actions.ts';
import {rendezvousRequest,type RendezvousPath} from './rendezvous-transport.ts';

/** Resolve scope only from the durable plan. Positive transitions repeat plan
 * and bilateral choice checks under native authority locks; terminal recovery
 * may use an expired plan but never skips native result/failure validation. */
export async function meetingRendezvousRequest(path:RendezvousPath,raw:unknown,getDb:()=>Pool,
 cohort:ReadonlySet<number>,now=Date.now){
 const body=path==='result'?RendezvousResult.parse(raw):path==='evidence'?RendezvousOffer.parse(raw):
  path==='propose'?ProposalSchema.parse(raw):OperationSchema.parse(raw);
 const [rows]=await getDb().execute<RowDataPacket[]>('SELECT * FROM soul_meeting_plan WHERE commitment_id=?',[body.commitment_id]);
 if(rows.length!==1)throw new WorkConflict('meeting plan required');
 const plan=projectMeetingPlan(rows[0]!,now());
 if(plan.scope.commitment_id!==body.commitment_id||![plan.scope.supplier,plan.scope.recipient].every(a=>cohort.has(a.soul_id)))
  throw new WorkConflict('meeting plan outside cohort');
 if(['evidence','propose','accept','dispatch'].includes(path)&&plan.state!=='current')
  throw new WorkConflict('meeting plan expired');
 return rendezvousRequest(path,body,getDb,cohort,plan.scope,now,true);
}
