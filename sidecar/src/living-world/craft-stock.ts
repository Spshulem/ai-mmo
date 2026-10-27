import {CraftProductionIntent,CraftProductionReceipt,validateCraftProduction} from './craft-production.ts';

/** Caller supplies authenticated historical evidence and one consistent saved
 * inventory snapshot, excluding bank/mail/auction custody. Never authorizes a
 * replay, releases a demand reservation or certifies a production transaction. */
export function reconcileCraftStock(rawIntent:unknown,rawReceipt:unknown,settledMs:number,rows:ReadonlyArray<Record<string,unknown>>){
 const i=CraftProductionIntent.parse(rawIntent),r=CraftProductionReceipt.parse(rawReceipt);
 if(!validateCraftProduction(i,r,settledMs).acknowledged)throw new Error('invalid craft evidence');
 const expected=[...r.inputs,r.output],counts=new Map(expected.map(v=>[v.item_id,0])),seen=new Set<number>();
 for(const row of rows){
  const guid=Number(row.guid),item=Number(row.item_id),count=Number(row.count);
  if(!Number.isSafeInteger(guid)||guid<=0||seen.has(guid)||Number(row.owner_guid)!==i.character_guid
   ||!counts.has(item)||!Number.isSafeInteger(count)||count<=0||count>100000)throw new Error('invalid saved custody');
  seen.add(guid);const total=counts.get(item)!+count;
  if(!Number.isSafeInteger(total)||total>100000)throw new Error('invalid saved count');
  counts.set(item,total);
 }
 const inventory=expected.map(v=>({item_id:v.item_id,receipt_after:v.after,saved_count:counts.get(v.item_id)!}));
 return {saved_stock_status:inventory.every(v=>v.receipt_after===v.saved_count)?'matches_receipt':'differs_from_receipt',
  inventory,completion_certified:false as const};
}
