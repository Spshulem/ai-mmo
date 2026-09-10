import type {PoolConnection,RowDataPacket} from 'mysql2/promise';
import type {RendezvousScope} from './rendezvous.ts';
import {projectMeetingPlan} from './meeting-plan.ts';
import {payloadHash,WorkConflict} from './actions.ts';
import {readMeetingChoiceContext} from './meeting-choice.ts';
import {projectMeetingChoice} from './meeting-choice-consumption.ts';

/** Additional positive-transition gate, not a substitute for native evidence,
 * current actor locks or obligation validation. Recovery does not call this:
 * an expired plan must not strand cancellation or terminal reconciliation.
 * Legacy configured trials have no plan; dynamic entrypoints must independently
 * require a stored plan before invoking the common rendezvous transport. */
export async function assertDiscoveredMeetingChoices(c:PoolConnection,scope:RendezvousScope,now:number,required=false){
 const [rows]=await c.execute<RowDataPacket[]>('SELECT * FROM soul_meeting_plan WHERE commitment_id=? FOR SHARE',[scope.commitment_id]);
 if(!rows.length){if(required)throw new WorkConflict('meeting plan required');return;}
 if(rows.length!==1)throw new WorkConflict('meeting plan integrity');
 const plan=projectMeetingPlan(rows[0]!,now);
 if(plan.state!=='current'||plan.expires_ms<=now+5000||payloadHash(plan.scope)!==payloadHash(scope))
  throw new WorkConflict('meeting plan expired or changed');
 for(const actor of [scope.supplier,scope.recipient]){
  const context=await readMeetingChoiceContext(c,scope,actor.soul_id,now,true);
  const [choices]=await c.execute<RowDataPacket[]>('SELECT * FROM soul_meeting_choice WHERE commitment_id=? AND soul_id=? FOR SHARE',
   [scope.commitment_id,actor.soul_id]);
  if(choices.length!==1||projectMeetingChoice(choices[0]!,scope,actor.soul_id,context,now).choice!=='meet')
   throw new WorkConflict('independent meeting choices required');
 }
}
