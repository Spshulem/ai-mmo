import type {Pool} from 'mysql2/promise';
import {payloadHash,WorkConflict} from './actions.ts';
import {OperationSchema} from './commitments.ts';
import {createRendezvousCommitmentStore} from './native-rendezvous-authority.ts';
import {readRendezvousDispatch} from './rendezvous-dispatch.ts';
import {currentRendezvousScope} from './native-rendezvous-evidence.ts';
import {RendezvousScopeSchema,type RendezvousScope} from './rendezvous.ts';
import {assertDiscoveredMeetingChoices} from './meeting-plan-authority.ts';

/** Commit before returning a one-shot authorization. Lost responses are never
 * reissued: exact retries acknowledge the journal with command_authorized=false.
 * No native transport is performed here. */
export async function issueRendezvous(db:Pool,cohort:ReadonlySet<number>,configured:RendezvousScope,raw:unknown,now=Date.now,requirePlan=false){
  const scope=RendezvousScopeSchema.parse(configured),op=OperationSchema.parse(raw);
  if(op.action!=='dispatch'||op.commitment_id!==scope.commitment_id||
    ![scope.supplier.soul_id,scope.recipient.soul_id].includes(op.actor_soul_id))
    throw new WorkConflict('rendezvous dispatch outside configured trial');
  const result=await createRendezvousCommitmentStore(db,cohort,scope,now,requirePlan).transition(op);
  if(result.duplicate)return {...result,command_authorized:false as const};
  // This second transaction can fail after the durable write. That is an
  // indeterminate operation, not permission to mint another send attempt.
  const c=await db.getConnection();
  try{
    await c.beginTransaction();
    const {dispatch,version}=await readRendezvousDispatch(c,op.operation_id);
    if(payloadHash(dispatch.scope)!==payloadHash(scope)||version!==result.version||
      now()<dispatch.issued_ms||now()>=dispatch.expires_ms)
      throw new WorkConflict('rendezvous dispatch no longer current');
    await currentRendezvousScope(db,c,cohort,scope,now);
    await assertDiscoveredMeetingChoices(c,scope,now(),requirePlan);
    await c.commit();
    return {...result,command_authorized:true as const,dispatch};
  }catch(error){await c.rollback();throw error;}finally{c.release();}
}
