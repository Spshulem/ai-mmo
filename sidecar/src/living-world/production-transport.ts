import {z} from 'zod';
import type {Pool} from 'mysql2/promise';
import {WorkConflict} from './actions.ts';
import {CommitmentStore,ProposalSchema,OperationSchema} from './commitments.ts';
import {CraftProductionIntent,CraftProductionReceipt} from './craft-production.ts';
import {CraftProductionStore} from './craft-production-store.ts';
import {NativeProductionEvidence,ProductionEvidenceStore,nativeProductionAuthority,productionCommitmentAuthority,
  ProductionRejection,type ProductionRejectionCode} from './native-production-authority.ts';
export const productionPaths=['evidence','propose','accept','dispatch','settle'] as const;
export type ProductionPath=typeof productionPaths[number];
const Settlement=z.object({receipt_id:z.string().uuid(),receipt:CraftProductionReceipt}).strict();
export type ProductionRejectionDetail={error:'native_evidence_conflict',stage:ProductionPath,code:ProductionRejectionCode};
export function productionRejectionDetail(error:unknown,stage:ProductionPath):ProductionRejectionDetail|undefined{
 return error instanceof ProductionRejection?{error:'native_evidence_conflict',stage,code:error.code}:undefined;
}
/** Internal authenticated transport only; exact trial validation precedes DB
 * access. No route sends commands or retries native mutations. */
export async function productionRequest(path:ProductionPath,raw:unknown,getDb:()=>Pool,
  cohort:ReadonlySet<number>,trialId:string,now=Date.now){
 const body=path==='evidence'?NativeProductionEvidence.parse(raw):path==='propose'?ProposalSchema.parse(raw):
  path==='accept'?OperationSchema.parse(raw):path==='dispatch'?CraftProductionIntent.parse(raw):Settlement.parse(raw);
 const commitment='receipt' in body?body.receipt.commitment_id:body.commitment_id;
 if(commitment!==trialId)throw new WorkConflict('crafting outside configured trial');
 if(path==='propose'&&(!('terms' in body)||body.terms.kind!=='craft_production'))throw new WorkConflict('unsupported crafting terms');
 if(path==='accept'&&(!('action' in body)||body.action!=='accept'))throw new WorkConflict('crafting accepts consent only');
 const db=getDb();
 switch(path){
  case 'evidence':return new ProductionEvidenceStore(db,cohort,now).record(body);
  case 'propose':return new CommitmentStore(db,productionCommitmentAuthority(db,cohort,trialId,now),now).propose(body);
  case 'accept':return new CommitmentStore(db,productionCommitmentAuthority(db,cohort,trialId,now),now).transition(body);
  case 'dispatch':return new CraftProductionStore(db,cohort,nativeProductionAuthority(now),now).issue(body);
  case 'settle':return new CraftProductionStore(db,cohort,nativeProductionAuthority(now),now).settle(body);
 }
}
