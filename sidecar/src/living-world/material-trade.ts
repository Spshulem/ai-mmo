import {z} from 'zod';

const id=z.number().int().positive().max(0xffffffff);
const count=z.number().int().nonnegative().max(100000);
const copper=z.number().int().nonnegative().max(2147483647);
const revision=z.number().int().nonnegative().safe();
const time=z.number().int().positive().safe();
const actor=z.object({soul_id:id,character_guid:id,generation:revision}).strict();
export const MaterialTradeTerms=z.object({kind:z.literal('material_trade'),supplier_soul_id:id,recipient_soul_id:id,
  craft_operation_id:z.string().uuid().optional(),
  demand_id:z.string().uuid(),demand_version:revision.refine(n=>n>0),
  item_id:id,stack_guid:id,count:count.refine(n=>n>0),price_copper:copper,
  supplier_reserve:count,recipient_gold_reserve:copper}).strict();
export const MaterialTradeIntent=z.object({operation_id:z.string().uuid(),commitment_id:z.string().uuid(),
  boot_id:z.string().uuid(),expected_version:revision,supplier:actor,recipient:actor,
  terms:MaterialTradeTerms,issued_ms:time,expires_ms:time}).strict().refine(i=>
  i.supplier.soul_id!==i.recipient.soul_id&&i.supplier.character_guid!==i.recipient.character_guid&&
  i.terms.supplier_soul_id===i.supplier.soul_id&&i.terms.recipient_soul_id===i.recipient.soul_id&&
  i.expires_ms>i.issued_ms&&i.expires_ms-i.issued_ms<=30000);
const balance=z.object({before:copper,after:copper}).strict();
const inventory=z.object({before:count,after:count}).strict();
export const MaterialTradeReceipt=z.object({format:z.literal('native-material-trade-v1'),
  operation_id:z.string().uuid(),commitment_id:z.string().uuid(),boot_id:z.string().uuid(),expected_version:revision,
  supplier:actor,recipient:actor,item_id:id,stack_guid:id,count:count.refine(n=>n>0),observed_ms:time,
  attempted:z.boolean(),native_trade_completed:z.boolean(),
  persistence:z.enum(['unconfirmed','pending','committed','failed']),
  supplier_inventory:inventory,recipient_inventory:inventory,supplier_money:balance,recipient_money:balance,
}).strict();

/** Reconciliation only. Mandatory recorded native authority and bilateral
 * consent must surround this check before settlement. Deltas do not authorize
 * a trade, prove earning, or provide knowledge of another soul's inventory. */
export function validateMaterialTrade(rawIntent:unknown,rawReceipt:unknown,now=Date.now()){
  const fail=(reason:string)=>({acknowledged:false as const,reason,completion_certified:false as const});
  const intent=MaterialTradeIntent.safeParse(rawIntent),receipt=MaterialTradeReceipt.safeParse(rawReceipt);
  if(!intent.success||!receipt.success||!Number.isSafeInteger(now)||now<=0)return fail('invalid');
  const i=intent.data,r=receipt.data,t=i.terms;
  for(const k of ['operation_id','commitment_id','boot_id','expected_version'] as const)
    if(i[k]!==r[k])return fail('identity_changed');
  for(const role of ['supplier','recipient'] as const)
    for(const k of ['soul_id','character_guid','generation'] as const)
      if(i[role][k]!==r[role][k])return fail('identity_changed');
  if(t.item_id!==r.item_id||t.stack_guid!==r.stack_guid||t.count!==r.count)return fail('item_changed');
  if(now<i.issued_ms||now>=i.expires_ms||r.observed_ms<i.issued_ms||r.observed_ms>now||now-r.observed_ms>5000)
    return fail('stale');
  if(!r.attempted||!r.native_trade_completed)return fail('native_trade_unconfirmed');
  if(r.persistence!=='committed')return fail('persistence_unconfirmed');
  if(r.supplier_inventory.before-r.supplier_inventory.after!==t.count||r.supplier_inventory.after<t.supplier_reserve||
    r.recipient_inventory.after-r.recipient_inventory.before!==t.count)return fail('custody_unreconciled');
  if(r.supplier_money.after-r.supplier_money.before!==t.price_copper||
    r.recipient_money.before-r.recipient_money.after!==t.price_copper||
    r.recipient_money.after<t.recipient_gold_reserve)return fail('payment_unreconciled');
  return {acknowledged:true as const,transfer_kind:t.price_copper===0?'gift' as const:'paid_trade' as const,
    transferred_count:t.count,paid_copper:t.price_copper,earned_provenance_verified:false as const,
    completion_certified:false as const};
}
