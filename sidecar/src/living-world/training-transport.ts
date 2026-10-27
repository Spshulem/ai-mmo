import {z} from 'zod';
import type {Pool} from 'mysql2/promise';
import {WorkConflict} from './actions.ts';
import {CommitmentStore,ProposalSchema,OperationSchema} from './commitments.ts';
import {CraftTrainingIntent,CraftTrainingReceipt} from './craft-training.ts';
import {CraftTrainingStore} from './craft-training-store.ts';
import {NativeTrainingEvidence,TrainingEvidenceStore,nativeTrainingAuthority,trainingCommitmentAuthority} from './native-training-authority.ts';

export const trainingPaths=['evidence','propose','accept','dispatch','settle'] as const;
export type TrainingPath=typeof trainingPaths[number];
const Settlement=z.object({receipt_id:z.string().uuid(),receipt:CraftTrainingReceipt}).strict();
/** Validate the entire contract and exact trial before opening a database.
 * Transport authentication is provided by the application's internal middleware.
 * No endpoint itself calls the game or retries a native mutation. */
export async function trainingRequest(path:TrainingPath,raw:unknown,getDb:()=>Pool,
  cohort:ReadonlySet<number>,trialId:string,now=Date.now){
  const body=path==='evidence'?NativeTrainingEvidence.parse(raw):path==='propose'?ProposalSchema.parse(raw):
    path==='accept'?OperationSchema.parse(raw):path==='dispatch'?CraftTrainingIntent.parse(raw):Settlement.parse(raw);
  const commitment='receipt' in body?body.receipt.commitment_id:body.commitment_id;
  if(commitment!==trialId)throw new WorkConflict('training outside configured trial');
  if(path==='accept'&&(!('action' in body)||body.action!=='accept'))throw new WorkConflict('training accepts consent only');
  const db=getDb();
  switch(path){
    case 'evidence':return new TrainingEvidenceStore(db,cohort,now).record(body);
    case 'propose':return new CommitmentStore(db,trainingCommitmentAuthority(db,cohort,trialId,now),now).propose(body);
    case 'accept':return new CommitmentStore(db,trainingCommitmentAuthority(db,cohort,trialId,now),now).transition(body);
    case 'dispatch':return new CraftTrainingStore(db,cohort,nativeTrainingAuthority(now),now).issue(body);
    case 'settle':return new CraftTrainingStore(db,cohort,nativeTrainingAuthority(now),now).settle(body);
  }
}
