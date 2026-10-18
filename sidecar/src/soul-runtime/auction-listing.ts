import {z} from 'zod';
import type {AuctionJournal} from './auction-reconciliation.ts';
import type {ListingReceipt} from '../owned-auction-receipt.ts';

const uint=z.number().int().min(0).max(0xffffffff),id=uint.refine(n=>n>0);
const clock=z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const body={boot_id:z.string().uuid(),character_guid:id,native_generation:clock,
  actor_generation:z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),observed_at_ms:clock};
export const AuctionListingOriginSchema=z.object({...body,source:z.literal('native_loot_body')}).strict();
export const AuctionListingWitnessSchema=z.object({...body,format:z.literal('native-auction-listing-v1'),
  evidence_source:z.literal('native_auction_sell_item'),auction_id:id,item_guid:id,item_id:z.literal(2589),
  quantity:z.number().int().min(1).max(20),bid_copper:id,buyout_copper:id,deposit_copper:uint,
  wallet_before_copper:uint,wallet_after_copper:uint,durability_verified:z.literal(false),
}).strict().refine(w=>w.bid_copper<=w.buyout_copper&&w.buyout_copper<=10000&&w.deposit_copper<=1000&&
  w.wallet_after_copper>=100&&w.wallet_after_copper+w.deposit_copper===w.wallet_before_copper);
export type AuctionListingWitness=z.infer<typeof AuctionListingWitnessSchema>;

/** Require the saved pre-dispatch loot/body origin and matching persisted
 * listing. Legacy journals cannot acquire a retrospective native identity. */
export function listingMatchesOrigin(w:AuctionListingWitness,j:AuctionJournal,r:ListingReceipt):boolean{
  const o=j.native_origin;
  return !!o&&o.boot_id===w.boot_id&&o.character_guid===j.owner&&o.character_guid===w.character_guid&&
    o.actor_generation===w.actor_generation&&o.native_generation===w.native_generation&&
    o.observed_at_ms===j.observed_at*1000&&o.observed_at_ms<=w.observed_at_ms&&
    w.observed_at_ms>=j.attempt_at*1000&&w.observed_at_ms<j.attempt_at*1000+60000&&
    w.item_guid===j.item&&w.item_id===j.entry&&w.quantity===j.count&&
    w.bid_copper===j.bid&&w.buyout_copper===j.buyout&&w.wallet_before_copper===j.money_before&&
    r.auction===w.auction_id&&r.owner===w.character_guid&&r.item===w.item_guid&&r.entry===w.item_id&&
    r.count===w.quantity&&r.bid===w.bid_copper&&r.buyout===w.buyout_copper&&r.deposit===w.deposit_copper;
}
export function validateListingContext(w:AuctionListingWitness,actor:{boot_id:string;generation:number;
  native_generation:number;online:number;observed_ms:number;now_ms:number}|null){
  if(!actor||actor.boot_id!==w.boot_id||actor.generation!==w.actor_generation||
    actor.native_generation!==w.native_generation||actor.online!==1||
    !Number.isSafeInteger(actor.now_ms)||!Number.isSafeInteger(actor.observed_ms)||
    actor.observed_ms>actor.now_ms||actor.now_ms-actor.observed_ms>120000||
    w.observed_at_ms>actor.now_ms||actor.now_ms-w.observed_at_ms>300000)
    throw Error('auction_listing_actor_not_current');
}
