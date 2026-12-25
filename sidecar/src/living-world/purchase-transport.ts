import {z} from 'zod';
import type {Pool} from 'mysql2/promise';
import {WorkConflict} from './actions.ts';
import {CommitmentStore,ProposalSchema,OperationSchema} from './commitments.ts';
import {ReagentPurchaseIntent,ReagentPurchaseReceipt} from './reagent-purchase.ts';
import {ReagentPurchaseStore} from './reagent-purchase-store.ts';
import {NativePurchaseEvidence,PurchaseEvidenceStore,nativePurchaseAuthority,purchaseCommitmentAuthority} from './native-purchase-authority.ts';

export const purchasePaths=['evidence','propose','accept','dispatch','settle'] as const;
export type PurchasePath=typeof purchasePaths[number];
const Settlement=z.object({receipt_id:z.string().uuid(),receipt:ReagentPurchaseReceipt}).strict();
/** Validate the entire contract and exact trial before opening a database.
 * Transport authentication is provided by the application's internal middleware.
 * No endpoint itself calls the game or retries a native mutation. */
export async function purchaseRequest(path:PurchasePath,raw:unknown,getDb:()=>Pool,
  cohort:ReadonlySet<number>,trialId:string,now=Date.now){
  const body=path==='evidence'?NativePurchaseEvidence.parse(raw):path==='propose'?ProposalSchema.parse(raw):
    path==='accept'?OperationSchema.parse(raw):path==='dispatch'?ReagentPurchaseIntent.parse(raw):Settlement.parse(raw);
  const commitment='receipt' in body?body.receipt.commitment_id:body.commitment_id;
  if(commitment!==trialId)throw new WorkConflict('purchase outside configured trial');
  if(path==='accept'&&(!('action' in body)||body.action!=='accept'))throw new WorkConflict('purchase accepts consent only');
  const db=getDb();
  switch(path){
    case 'evidence':return new PurchaseEvidenceStore(db,cohort,now).record(body);
    case 'propose':return new CommitmentStore(db,purchaseCommitmentAuthority(db,cohort,trialId,now),now).propose(body);
    case 'accept':return new CommitmentStore(db,purchaseCommitmentAuthority(db,cohort,trialId,now),now).transition(body);
    case 'dispatch':return new ReagentPurchaseStore(db,cohort,nativePurchaseAuthority(db,cohort,now),now).issue(body);
    case 'settle':return new ReagentPurchaseStore(db,cohort,nativePurchaseAuthority(db,cohort,now),now).settle(body);
  }
}
