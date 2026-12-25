import { z } from 'zod';
import type { AuctionCollectionWitness } from './auction-collection.ts';

const uint=z.number().int().min(0).max(0xffffffff), id=uint.refine(v=>v>0);
const clock=z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
export const AuctionCollectionOfferSchema=z.object({
  source:z.literal('native_auction_mail'), listing_decision_id:z.string().uuid(),
  boot_id:z.string().uuid(), character_guid:id, native_generation:clock,
  actor_generation:z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  observed_at_ms:clock, native_snapshot:z.string().min(1).max(1000),
  mailbox_guid:z.string().regex(/^[1-9]\d{0,19}$/), mail_id:id, auction_id:id,
  item_id:z.literal(2589), quantity:z.number().int().min(1).max(20), buyer_character_guid:id,
  sale_copper:id, buyout_copper:id, deposit_returned_copper:uint, fee_copper:uint,
  collect_copper:id, wallet_copper:uint,
}).strict().refine(o=>o.character_guid!==o.buyer_character_guid&&o.sale_copper<=o.buyout_copper&&
  o.buyout_copper<=10000&&o.deposit_returned_copper<=1000&&o.fee_copper<=o.sale_copper&&
  o.collect_copper===o.sale_copper+o.deposit_returned_copper-o.fee_copper&&
  o.wallet_copper+o.collect_copper<=0x7fffffff,'invalid collection quote');
export type AuctionCollectionOffer=z.infer<typeof AuctionCollectionOfferSchema>;

export function collectionMatchesSale(o:AuctionCollectionOffer,row:Record<string,any>):boolean {
  try {
    const r=typeof row.result_json==='string'?JSON.parse(row.result_json):row.result_json;
    const listing=r.auction_listing_receipt,sale=r.auction_sale_receipt;
    return row.decision_id===o.listing_decision_id&&Number(row.character_guid)===o.character_guid&&
      Number(row.player_guid)===o.character_guid&&r.choice==='accept'&&r.action==='list_auction'&&
      r.auction_phase==='sale_mail_verified'&&['issued','unknown'].includes(r.dispatch_outcome)&&
      listing?.auction===o.auction_id&&listing.owner===o.character_guid&&listing.entry===o.item_id&&
      listing.count===o.quantity&&listing.buyout===o.buyout_copper&&listing.deposit===o.deposit_returned_copper&&
      sale?.seller_mail_id===o.mail_id&&sale.buyer_character_guid===o.buyer_character_guid&&
      sale.sale_copper===o.sale_copper&&sale.fee_copper===o.fee_copper&&sale.seller_mail_copper===o.collect_copper;
  } catch { return false; }
}
export function collectionMatchesConsent(w:AuctionCollectionWitness,listingId:string,row:Record<string,any>):boolean {
  try {
    const q=typeof row.request_json==='string'?JSON.parse(row.request_json):row.request_json;
    const r=typeof row.result_json==='string'?JSON.parse(row.result_json):row.result_json;
    const o=AuctionCollectionOfferSchema.parse(q.collection_observation);
    return row.decision_id===w.collection_decision_id&&q.decision_id===row.decision_id&&
      q.channel==='activity'&&q.character_guid===w.character_guid&&q.player_guid===w.character_guid&&
      Number(row.character_guid)===w.character_guid&&Number(row.player_guid)===w.character_guid&&
      ['claimed','observed'].includes(row.state)&&r.choice==='accept'&&r.action==='collect_auction'&&
      !['rejected'].includes(r.dispatch_outcome)&&q.options.length===1&&q.options[0].action==='collect_auction'&&
      q.snapshot===`${o.native_snapshot}|${o.actor_generation}`&&o.native_snapshot===w.collection_snapshot&&
      o.listing_decision_id===listingId&&o.boot_id===w.boot_id&&o.character_guid===w.character_guid&&
      o.native_generation===w.native_generation&&o.actor_generation===w.actor_generation&&
      o.auction_id===w.auction_id&&o.mail_id===w.mail_id&&o.item_id===w.item_id&&o.quantity===w.quantity&&
      o.buyer_character_guid===w.buyer_character_guid&&o.sale_copper===w.sale_copper&&o.buyout_copper===w.buyout_copper&&
      o.deposit_returned_copper===w.deposit_returned_copper&&o.fee_copper===w.fee_copper&&
      o.collect_copper===w.collected_copper&&o.wallet_copper===w.wallet_before_copper&&
      w.observed_at_ms>=o.observed_at_ms&&w.observed_at_ms<o.observed_at_ms+60000&&
      w.observed_at_ms>=Number(row.created_ms)&&w.observed_at_ms<Number(row.deadline_ms);
  } catch { return false; }
}
