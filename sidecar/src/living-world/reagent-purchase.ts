import {z} from 'zod';
const id=z.number().int().positive().max(0xffffffff),version=z.number().int().nonnegative().safe();
const money=z.number().int().nonnegative().max(2147483647),time=z.number().int().positive().safe();
const stock=z.number().int().nonnegative().max(100000);
const identity=z.object({operation_id:z.string().uuid(),commitment_id:z.string().uuid(),boot_id:z.string().uuid(),
  expected_version:version,soul_id:id,character_guid:id,generation:version,vendor_guid:id,
  vendor_slot:z.number().int().min(0).max(4095),spell_id:id,item_id:id});
export const ReagentPurchaseIntent=identity.extend({issued_ms:time,expires_ms:time,quoted_cost:money,
  max_cost:money,reserve_gold:money,buy_count:z.number().int().min(1).max(20),owned_before:stock,
  needed_count:stock}).strict().refine(i=>i.expires_ms>i.issued_ms&&i.expires_ms-i.issued_ms<=30000&&
    i.quoted_cost<=i.max_cost&&i.owned_before+i.buy_count<=i.needed_count);
export const ReagentPurchaseReceipt=identity.extend({format:z.literal('native-reagent-purchase-v1'),
  observed_ms:time,attempted:z.boolean(),quoted_cost:money,buy_count:z.number().int().min(1).max(20),
  owned_before:stock,owned_after:stock,money_before:money,money_after:money}).strict();
/** Structural evidence only: a caller cannot authorize spending with this result.
 * Settlement must also verify independent native evidence, durable dispatch,
 * current actor, demand, profession choice and held commitment reservation. */
export function validateReagentPurchase(intent:unknown,receipt:unknown,now=Date.now()){
  const i=ReagentPurchaseIntent.safeParse(intent),r=ReagentPurchaseReceipt.safeParse(receipt);
  const fail=(reason:string)=>({acknowledged:false as const,reason,command_authorized:false as const,completion_certified:false as const});
  if(!i.success||!r.success||!Number.isSafeInteger(now)||now<0)return fail('invalid');
  const q=i.data,a=r.data;
  for(const key of ['operation_id','commitment_id','boot_id','expected_version','soul_id','character_guid','generation',
    'vendor_guid','vendor_slot','spell_id','item_id'] as const)if(q[key]!==a[key])return fail('identity_changed');
  if(now<q.issued_ms||now>=q.expires_ms||a.observed_ms<q.issued_ms||a.observed_ms>now||now-a.observed_ms>5000)return fail('stale');
  if(!a.attempted||a.buy_count!==q.buy_count||a.owned_before!==q.owned_before||
    a.owned_after-a.owned_before!==q.buy_count||a.owned_after>q.needed_count)return fail('inventory_not_reconciled');
  if(a.quoted_cost!==q.quoted_cost||a.money_before-a.money_after!==q.quoted_cost||a.money_after<q.reserve_gold)
    return fail('payment_not_reconciled');
  return {acknowledged:true as const,item_id:a.item_id,received_count:a.buy_count,spent_copper:a.quoted_cost,
    command_authorized:false as const,completion_certified:false as const};
}
