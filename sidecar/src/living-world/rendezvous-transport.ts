import type {Pool} from 'mysql2/promise';
import {WorkConflict,payloadHash} from './actions.ts';
import {OperationSchema,ProposalSchema} from './commitments.ts';
import {RendezvousOffer,RendezvousScopeSchema,validateRendezvousOffer,type RendezvousScope} from './rendezvous.ts';
import {RendezvousEvidenceStore} from './native-rendezvous-evidence.ts';
import {createRendezvousCommitmentStore} from './native-rendezvous-authority.ts';
import {RendezvousResult} from './rendezvous-result.ts';
import {RendezvousResultStore} from './rendezvous-result-store.ts';
import {issueRendezvous} from './rendezvous-issue.ts';

// All routes require the private exact trial scope; no route sends game commands.
export const rendezvousPaths=['evidence','propose','accept','decline','expire','result','fail','dispatch'] as const;
export type RendezvousPath=typeof rendezvousPaths[number];
export async function rendezvousRequest(path:RendezvousPath,raw:unknown,getDb:()=>Pool,
  cohort:ReadonlySet<number>,configured:RendezvousScope,now=Date.now,requirePlan=false){
  const scope=RendezvousScopeSchema.parse(configured);
  if(!cohort.has(scope.supplier.soul_id)||!cohort.has(scope.recipient.soul_id))
    throw new WorkConflict('rendezvous actors not enrolled');
  if(path==='result'){
    const result=RendezvousResult.parse(raw);
    if(result.commitment_id!==scope.commitment_id)throw new WorkConflict('rendezvous result outside configured trial');
    return new RendezvousResultStore(getDb(),cohort,scope.commitment_id,now).record(result);
  }
  const body=path==='evidence'?RendezvousOffer.parse(raw):path==='propose'?ProposalSchema.parse(raw):OperationSchema.parse(raw);
  if(body.commitment_id!==scope.commitment_id)throw new WorkConflict('rendezvous outside configured trial');
  if('terms' in body&&payloadHash(body.terms)!==payloadHash(scope.terms))throw new WorkConflict('rendezvous terms changed');
  if('observed_ms' in body)validateRendezvousOffer(body,scope,body.observed_ms,body.decision);
  if('action' in body&&(body.action!==path||!['accept','decline','expire','fail','dispatch'].includes(path)||
    ![scope.supplier.soul_id,scope.recipient.soul_id].includes(body.actor_soul_id)))
    throw new WorkConflict('unsupported rendezvous operation');
  const db=getDb();
  if(path==='dispatch')return issueRendezvous(db,cohort,scope,body,now,requirePlan);
  if(path==='evidence')return new RendezvousEvidenceStore(db,cohort,scope,now).record(body);
  const store=createRendezvousCommitmentStore(db,cohort,scope,now,requirePlan);
  if(path==='propose')return store.propose(body);
  return store.transition(body);
}
