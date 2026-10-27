import {z} from 'zod';
import type {Pool} from 'mysql2/promise';
import {payloadHash,WorkConflict} from './actions.ts';
import {CommitmentStore,ProposalSchema,OperationSchema} from './commitments.ts';
import {MaterialTradeIntent,MaterialTradeReceipt} from './material-trade.ts';
import {MaterialTradeStore} from './material-trade-store.ts';
import {NativeMaterialTradeEvidence,MaterialTradeEvidenceStore,nativeMaterialTradeAuthority,materialTradeCommitmentAuthority} from './native-material-trade-authority.ts';
import {materialTradePersistence} from './material-trade-persistence.ts';
import {readDynamicDeliveryPlan} from './dynamic-delivery-plan.ts';
export const materialTradePaths=['evidence','propose','accept','dispatch','settle'] as const;
export type MaterialTradePath=typeof materialTradePaths[number];
const Settlement=z.object({receipt_id:z.string().uuid(),receipt:MaterialTradeReceipt}).strict();
/** Authenticated native transport only. A schema or trial mismatch must not
 * access a database. These endpoints never call game handlers themselves. */
export async function materialTradeRequest(path:MaterialTradePath,raw:unknown,getDb:()=>Pool,
 cohort:ReadonlySet<number>,trialId:string,charactersSchema:string,now=Date.now){
 const body=path==='evidence'?NativeMaterialTradeEvidence.parse(raw):path==='propose'?ProposalSchema.parse(raw):
  path==='accept'?OperationSchema.parse(raw):path==='dispatch'?MaterialTradeIntent.parse(raw):Settlement.parse(raw);
 const commitment='receipt' in body?body.receipt.commitment_id:body.commitment_id;
 if(!z.string().uuid().safeParse(trialId).success||commitment!==trialId)throw new WorkConflict('trade outside configured trial');
 if(path==='propose'&&(!('terms' in body)||body.terms.kind!=='material_trade'))throw new WorkConflict('unsupported trade terms');
 if(path==='accept'&&(!('action' in body)||body.action!=='accept'))throw new WorkConflict('trade accepts consent only');
 const persisted=materialTradePersistence(charactersSchema),db=getDb();
 switch(path){
  case 'evidence':return new MaterialTradeEvidenceStore(db,cohort,now).record(body);
  case 'propose':return new CommitmentStore(db,materialTradeCommitmentAuthority(db,cohort,trialId,now),now).propose(body);
  case 'accept':return new CommitmentStore(db,materialTradeCommitmentAuthority(db,cohort,trialId,now),now).transition(body);
  case 'dispatch':return new MaterialTradeStore(db,cohort,nativeMaterialTradeAuthority(persisted,now),now).issue(body);
  case 'settle':return new MaterialTradeStore(db,cohort,nativeMaterialTradeAuthority(persisted,now),now).settle(body);
 }
}

/** Dynamic transport resolves its authority scope from the immutable delivery
 * plan. Request bodies may identify that scope but can never define it. */
export async function dynamicMaterialTradeRequest(path:MaterialTradePath,raw:unknown,getDb:()=>Pool,
 cohort:ReadonlySet<number>,charactersSchema:string,now=Date.now){
 const body=path==='evidence'?NativeMaterialTradeEvidence.parse(raw):path==='propose'?ProposalSchema.parse(raw):
  path==='accept'?OperationSchema.parse(raw):path==='dispatch'?MaterialTradeIntent.parse(raw):Settlement.parse(raw);
 const commitment='receipt' in body?body.receipt.commitment_id:body.commitment_id;
 const plan=await readDynamicDeliveryPlan(getDb(),commitment,now);
 if('terms' in body&&payloadHash(body.terms)!==payloadHash(plan.terms))throw new WorkConflict('dynamic delivery terms changed');
 if('receipt' in body&&(body.receipt.item_id!==plan.terms.item_id||body.receipt.stack_guid!==plan.terms.stack_guid||
  body.receipt.count!==plan.terms.count))throw new WorkConflict('dynamic delivery receipt changed');
 return materialTradeRequest(path,body,getDb,cohort,plan.trade_commitment_id,charactersSchema,now);
}
