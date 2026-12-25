import {z} from 'zod';
import type {PoolConnection,RowDataPacket} from 'mysql2/promise';
import {NativeListingReceipt} from '../owned-auction-receipt.ts';

const uint=z.number().int().min(0).max(0xffffffff),id=uint.refine(n=>n>0);
const clock=z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const shape={
  source:z.literal('native_recipe_deficit_and_auction'),listing_decision_id:z.string().uuid(),
  boot_id:z.string().uuid(),character_guid:id,native_generation:clock,
  actor_generation:z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),observed_at_ms:clock,
  native_snapshot:z.string().min(1).max(1000),auctioneer_guid:z.string().regex(/^[1-9]\d{0,19}$/),
  seller_character_guid:id,auction_id:id,item_guid:id,item_id:z.literal(2589),
  quantity:z.number().int().min(1).max(20),buyout_copper:z.number().int().min(1).max(10000),
  wallet_copper:uint,reserve_copper:z.literal(1000),recipe_spell_id:z.union([z.literal(3275),z.literal(3276)]),output_item_id:z.union([z.literal(1251),z.literal(2581)]),
  required_reagent_count:z.number().int().min(1).max(20),carried_reagent_count:uint,carried_output_count:z.literal(0),
  deficit_count:z.number().int().min(1).max(20),excess_quantity:z.number().int().min(0).max(19),
};
const offerObject=z.object(shape).strict();
type Facts=z.infer<typeof offerObject>;
const consistent=(o:Facts)=>o.character_guid!==o.seller_character_guid&&
  ((o.recipe_spell_id===3275&&o.output_item_id===1251&&o.required_reagent_count===1)||
   (o.recipe_spell_id===3276&&o.output_item_id===2581&&o.required_reagent_count===2))&&
  o.wallet_copper-o.buyout_copper>=o.reserve_copper&&
  o.required_reagent_count-o.carried_reagent_count===o.deficit_count&&
  o.quantity-o.deficit_count===o.excess_quantity;
export const AuctionPurchaseOfferSchema=offerObject.refine(consistent,'invalid exact buyer opportunity');
export const AuctionPurchaseWitnessSchema=z.object({...shape,format:z.literal('native-auction-purchase-v1'),
  purchase_decision_id:z.string().uuid(),wallet_after_copper:uint,durability_verified:z.literal(false),
}).strict().refine(w=>consistent(w)&&w.wallet_copper-w.buyout_copper===w.wallet_after_copper,'invalid native payment');
export type AuctionPurchaseOffer=z.infer<typeof AuctionPurchaseOfferSchema>;
export type AuctionPurchaseWitness=z.infer<typeof AuctionPurchaseWitnessSchema>;
const decode=(v:any):any=>typeof v==='string'?JSON.parse(v):v;

export function purchaseMatchesListing(o:AuctionPurchaseOffer,row:Record<string,any>,requireUnsold=true):boolean {
  try{
    const result=decode(row.result_json),r=NativeListingReceipt.parse(result.auction_listing_receipt);
    return row.decision_id===o.listing_decision_id&&Number(row.character_guid)===o.seller_character_guid&&
      Number(row.player_guid)===o.seller_character_guid&&['claimed','observed'].includes(row.state)&&
      result.choice==='accept'&&result.action==='list_auction'&&['issued','unknown'].includes(result.dispatch_outcome)&&
      Boolean(result.auction_intent_hash)&&(requireUnsold?result.auction_phase==='listing_verified':
        ['listing_verified','sale_mail_verified','seller_wallet_collected'].includes(result.auction_phase))&&
      r.owner===o.seller_character_guid&&r.auction===o.auction_id&&r.item===o.item_guid&&
      r.entry===o.item_id&&r.count===o.quantity&&r.buyout===o.buyout_copper;
  }catch{return false;}
}
export function purchaseMatchesConsent(w:AuctionPurchaseWitness,row:Record<string,any>):boolean {
  try{
    const q=decode(row.request_json),r=decode(row.result_json),o=AuctionPurchaseOfferSchema.parse(q.purchase_observation);
    return row.decision_id===w.purchase_decision_id&&q.decision_id===row.decision_id&&
      q.channel==='activity'&&q.character_guid===w.character_guid&&q.player_guid===w.character_guid&&
      Number(row.character_guid)===w.character_guid&&Number(row.player_guid)===w.character_guid&&
      ['claimed','observed'].includes(row.state)&&r.choice==='accept'&&r.action==='buy_auction'&&
      r.dispatch_outcome!=='rejected'&&q.options.length===1&&q.options[0].action==='buy_auction'&&
      q.snapshot===`${o.native_snapshot}|${o.actor_generation}`&&
      Object.entries(o).every(([key,value])=>key==='observed_at_ms'||w[key as keyof typeof w]===value)&&
      w.observed_at_ms>=o.observed_at_ms&&w.observed_at_ms<o.observed_at_ms+60000&&
      w.observed_at_ms>=Number(row.created_ms)&&w.observed_at_ms<Number(row.deadline_ms);
  }catch{return false;}
}
export interface PurchaseSnapshot {
  nowMs:number;auctions:Record<string,any>[];items:Record<string,any>[];wallets:Record<string,any>[];
  inventory:Record<string,any>[];mails:Record<string,any>[];attachments:Record<string,any>[];
}
/** Narrow native DB reads; never a purchase, mail pickup or model call. */
export async function readPurchaseSnapshot(db:Pick<PoolConnection,'execute'>,o:AuctionPurchaseOffer):Promise<PurchaseSnapshot>{
  const query=async(sql:string,args:(string|number)[]=[]) => (await db.execute<RowDataPacket[]>(sql,args))[0];
  const clock=await query('SELECT CAST(UNIX_TIMESTAMP(NOW(3))*1000 AS UNSIGNED) now_ms');
  const auctions=await query('SELECT id,itemguid,itemowner,buyoutprice,buyguid,lastbid,time FROM acore_characters.auctionhouse WHERE id=? OR itemguid=? LIMIT 3',[o.auction_id,o.item_guid]);
  const items=await query('SELECT guid,owner_guid,itemEntry,count FROM acore_characters.item_instance WHERE guid=?',[o.item_guid]);
  const wallets=await query('SELECT guid,money FROM acore_characters.characters WHERE guid=?',[o.character_guid]);
  const inventory=await query('SELECT guid FROM acore_characters.character_inventory WHERE item=? LIMIT 2',[o.item_guid]);
  const mails=await query('SELECT id,messageType,receiver,subject,body,money,cod,deliver_time,expire_time FROM acore_characters.mail WHERE messageType=2 AND receiver=? AND subject=? LIMIT 2',
    [o.character_guid,`${o.item_id}:0:1:${o.auction_id}:${o.quantity}`]);
  const attachments=await query('SELECT mail_id,receiver,item_guid FROM acore_characters.mail_items WHERE item_guid=? LIMIT 2',[o.item_guid]);
  return {nowMs:Number(clock[0]?.now_ms),auctions,items,wallets,inventory,mails,attachments};
}
export function purchaseListingCurrent(o:AuctionPurchaseOffer,s:PurchaseSnapshot):boolean {
  const [a]=s.auctions,[i]=s.items,[wallet]=s.wallets;
  return Number.isSafeInteger(s.nowMs)&&s.auctions.length===1&&s.items.length===1&&s.wallets.length===1&&
    a.id===o.auction_id&&a.itemguid===o.item_guid&&a.itemowner===o.seller_character_guid&&
    a.buyoutprice===o.buyout_copper&&a.buyguid===0&&a.lastbid===0&&a.time*1000>s.nowMs+60000&&
    i.guid===o.item_guid&&i.owner_guid===o.seller_character_guid&&i.itemEntry===o.item_id&&i.count===o.quantity&&
    wallet.guid===o.character_guid&&wallet.money===o.wallet_copper&&
    s.inventory.length===0&&s.mails.length===0&&s.attachments.length===0;
}
export function reconcilePurchase(w:AuctionPurchaseWitness,s:PurchaseSnapshot){
  if(!Number.isSafeInteger(s.nowMs)||s.nowMs<w.observed_at_ms||s.nowMs-w.observed_at_ms>300000)
    return {phase:'purchase_evidence_stale' as const};
  const [item]=s.items,[wallet]=s.wallets,[mail]=s.mails,[attachment]=s.attachments;
  // Do not infer delivery from an absent auction or a matching wallet alone.
  if(s.auctions.length||s.items.length!==1||s.wallets.length!==1||s.inventory.length||
    s.mails.length!==1||s.attachments.length!==1)return {phase:'purchase_persistence_unconfirmed' as const};
  const fields=String(mail.body??'').split(':');
  if(fields.length!==7||!/^[\da-fA-F]{1,16}$/.test(fields[0].trim())||
      fields.slice(1).some(x=>!/^\d{1,10}$/.test(x)))return {phase:'purchase_evidence_conflict' as const};
  const values=fields.slice(1).map(Number);
  if(Number(BigInt(`0x${fields[0].trim()}`))!==w.seller_character_guid||values.some(v=>v>0xffffffff)||
    values[0]!==w.buyout_copper||values[1]!==w.buyout_copper||
    mail.messageType!==2||mail.receiver!==w.character_guid||
    mail.subject!==`${w.item_id}:0:1:${w.auction_id}:${w.quantity}`||mail.money!==0||mail.cod!==0||
    mail.deliver_time*1000>s.nowMs||mail.expire_time*1000<=s.nowMs||
    item.guid!==w.item_guid||item.itemEntry!==w.item_id||item.count!==w.quantity||item.owner_guid!==w.character_guid||
    attachment.mail_id!==mail.id||attachment.receiver!==w.character_guid||attachment.item_guid!==w.item_guid)
    return {phase:'purchase_evidence_conflict' as const};
  if(wallet.guid!==w.character_guid||wallet.money!==w.wallet_after_copper)
    return {phase:'purchase_persistence_unconfirmed' as const};
  return {phase:'buyer_paid_mail_delivered' as const,mail_id:Number(mail.id),
    native_payment_and_mail_verified:true,usable_inventory_verified:false,full_lifecycle_certified:false};
}
