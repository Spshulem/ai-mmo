import {z} from 'zod';
import type {PoolConnection,RowDataPacket} from 'mysql2/promise';
import {AuctionPurchaseWitnessSchema,purchaseMatchesConsent,purchaseMailSubject} from './auction-purchase.ts';
import {resolveCoreDialect,type CoreDialectConfig,type InventoryLayout} from '../core-dialect.ts';
import {carriedUnitsSql,parseAuctionMailBody} from './auction-dialect.ts';

const uint=z.number().int().min(0).max(0xffffffff),id=uint.refine(n=>n>0);
const clock=z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
/** Offer/witness schemas for one inventory layout (slot = bag-0 backpack slot or a slot inside a bag). */
export function auctionPickupSchemas(layout:InventoryLayout){
const shape={source:z.literal('native_auction_item_mail'),listing_decision_id:z.string().uuid(),
  boot_id:z.string().uuid(),character_guid:id,native_generation:clock,
  actor_generation:z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),observed_at_ms:clock,
  native_snapshot:z.string().min(1).max(1000),mailbox_guid:z.string().regex(/^[1-9]\d{0,19}$/),
  seller_character_guid:id,mail_id:id,auction_id:id,item_guid:id,item_id:z.literal(2589),
  quantity:z.number().int().min(1).max(20),buyout_copper:z.number().int().min(1).max(10000),
  wallet_copper:uint,carried_before:uint,bag_guid:uint,slot:z.number().int().min(0).max(layout.backpackEnd-1)};
const object=z.object(shape).strict();
const valid=(o:z.infer<typeof object>)=>o.character_guid!==o.seller_character_guid&&
  o.carried_before+o.quantity<=0xffffffff&&(o.bag_guid!==0||(o.slot>=layout.backpackStart&&o.slot<layout.backpackEnd));
return {offer:object.refine(valid,'invalid exact pickup opportunity'),
  witness:z.object({...shape,format:z.literal('native-auction-pickup-v1'),
  pickup_decision_id:z.string().uuid(),carried_after:uint,durability_verified:z.literal(false),
}).strict().refine(w=>valid(w)&&w.carried_after===w.carried_before+w.quantity,'invalid native inventory gain')};
}
const PROCESS_PICKUP_SCHEMAS=auctionPickupSchemas(resolveCoreDialect().inventory);
export const AuctionPickupOfferSchema=PROCESS_PICKUP_SCHEMAS.offer;
export const AuctionPickupWitnessSchema=PROCESS_PICKUP_SCHEMAS.witness;
export type AuctionPickupOffer=z.infer<typeof AuctionPickupOfferSchema>;
export type AuctionPickupWitness=z.infer<typeof AuctionPickupWitnessSchema>;
const decode=(v:any):any=>typeof v==='string'?JSON.parse(v):v;

export function pickupMatchesPurchase(o:AuctionPickupOffer,row:Record<string,any>):boolean{
  try{
    const r=decode(row.result_json),w=AuctionPurchaseWitnessSchema.parse(r.native_purchase);
    return r.purchase_phase==='buyer_paid_mail_delivered'&&r.purchase_mail_id===o.mail_id&&
      purchaseMatchesConsent(w,row)&&w.character_guid===o.character_guid&&
      w.listing_decision_id===o.listing_decision_id&&w.seller_character_guid===o.seller_character_guid&&
      w.auction_id===o.auction_id&&w.item_guid===o.item_guid&&w.item_id===o.item_id&&
      w.quantity===o.quantity&&w.buyout_copper===o.buyout_copper&&w.observed_at_ms<=o.observed_at_ms;
  }catch{return false;}
}
export function pickupMatchesConsent(w:AuctionPickupWitness,row:Record<string,any>):boolean{
  try{
    const q=decode(row.request_json),r=decode(row.result_json),o=AuctionPickupOfferSchema.parse(q.pickup_observation);
    return row.decision_id===w.pickup_decision_id&&q.decision_id===row.decision_id&&q.channel==='activity'&&
      q.character_guid===w.character_guid&&q.player_guid===w.character_guid&&
      Number(row.character_guid)===w.character_guid&&Number(row.player_guid)===w.character_guid&&
      ['claimed','observed'].includes(row.state)&&r.choice==='accept'&&r.action==='take_auction_item'&&
      r.dispatch_outcome!=='rejected'&&q.options.length===1&&q.options[0].action==='take_auction_item'&&
      q.snapshot===`${o.native_snapshot}|${o.actor_generation}`&&
      Object.entries(o).every(([k,v])=>k==='observed_at_ms'||w[k as keyof typeof w]===v)&&
      w.observed_at_ms>=o.observed_at_ms&&w.observed_at_ms<o.observed_at_ms+60000&&
      w.observed_at_ms>=Number(row.created_ms)&&w.observed_at_ms<Number(row.deadline_ms);
  }catch{return false;}
}
export interface PickupSnapshot {
  nowMs:number;items:Record<string,any>[];inventory:Record<string,any>[];mails:Record<string,any>[];
  attachments:Record<string,any>[];wallets:Record<string,any>[];carriedCount:number;
}
export async function readPickupSnapshot(db:Pick<PoolConnection,'execute'>,o:AuctionPickupOffer,
  d:CoreDialectConfig=resolveCoreDialect()):Promise<PickupSnapshot>{
  const c=d.schemas.characters;
  const query=async(sql:string,args:(string|number)[]=[]) => (await db.execute<RowDataPacket[]>(sql,args))[0];
  const clock=await query('SELECT CAST(UNIX_TIMESTAMP(NOW(3))*1000 AS UNSIGNED) now_ms');
  const items=await query(`SELECT guid,owner_guid,itemEntry,count FROM ${c}.item_instance WHERE guid=?`,[o.item_guid]);
  const inventory=await query(`SELECT i.guid,i.bag,i.slot,i.item,b.guid bag_owner,b.bag parent_bag,b.slot bag_slot
    FROM ${c}.character_inventory i LEFT JOIN ${c}.character_inventory b ON b.item=i.bag
    WHERE i.item=? LIMIT 3`,[o.item_guid]);
  const mails=await query(`SELECT id,messageType,receiver,subject,body,money,cod,deliver_time,expire_time FROM ${c}.mail WHERE id=?`,[o.mail_id]);
  const attachments=await query(`SELECT mail_id,receiver,item_guid FROM ${c}.mail_items WHERE mail_id=? OR item_guid=? LIMIT 3`,[o.mail_id,o.item_guid]);
  const wallets=await query(`SELECT guid,money FROM ${c}.characters WHERE guid=?`,[o.character_guid]);
  const counts=await query(carriedUnitsSql(d),[o.character_guid]);
  return {nowMs:Number(clock[0]?.now_ms),items,inventory,mails,attachments,wallets,carriedCount:Number(counts[0]?.carried_count)};
}
function exactMail(o:AuctionPickupOffer,s:PickupSnapshot,d:CoreDialectConfig):boolean{
  if(s.mails.length!==1)return false;
  const m=s.mails[0],body=parseAuctionMailBody(d,'won',String(m.body??''),o.item_id,10);
  return !!body&&body.other===o.seller_character_guid&&
    body.bid===o.buyout_copper&&body.buyout===o.buyout_copper&&(body.quantity===undefined||body.quantity===o.quantity)&&
    m.id===o.mail_id&&m.messageType===2&&
    m.receiver===o.character_guid&&m.subject===purchaseMailSubject(d,o)&&
    m.money===0&&m.cod===0&&m.deliver_time*1000<=s.nowMs&&m.expire_time*1000>s.nowMs;
}
function common(o:AuctionPickupOffer,s:PickupSnapshot,d:CoreDialectConfig):boolean{
  return Number.isSafeInteger(s.nowMs)&&s.nowMs>=o.observed_at_ms&&s.nowMs-o.observed_at_ms<=300000&&
    s.items.length===1&&s.items[0].guid===o.item_guid&&s.items[0].owner_guid===o.character_guid&&
    s.items[0].itemEntry===o.item_id&&s.items[0].count===o.quantity&&s.wallets.length===1&&
    s.wallets[0].guid===o.character_guid&&s.wallets[0].money===o.wallet_copper&&exactMail(o,s,d);
}
export function pickupMailCurrent(o:AuctionPickupOffer,s:PickupSnapshot,d:CoreDialectConfig=resolveCoreDialect()):boolean{
  const [a]=s.attachments;
  return common(o,s,d)&&s.inventory.length===0&&s.carriedCount===o.carried_before&&s.attachments.length===1&&
    a.mail_id===o.mail_id&&a.item_guid===o.item_guid&&a.receiver===o.character_guid;
}
export function reconcilePickup(w:AuctionPickupWitness,s:PickupSnapshot,d:CoreDialectConfig=resolveCoreDialect()){
  const l=d.inventory;
  const [i]=s.inventory;
  if(!common(w,s,d)||s.attachments.length||s.inventory.length!==1||s.carriedCount!==w.carried_after||
    i.guid!==w.character_guid||i.item!==w.item_guid||i.bag!==w.bag_guid||i.slot!==w.slot||
    (i.bag!==0&&(i.bag_owner!==w.character_guid||i.parent_bag!==0||i.bag_slot<l.bagSlotStart||i.bag_slot>=l.bagSlotEnd)))
    return {phase:'pickup_custody_unconfirmed' as const};
  return {phase:'buyer_usable_inventory' as const,usable_inventory_verified:true,full_lifecycle_certified:false};
}
