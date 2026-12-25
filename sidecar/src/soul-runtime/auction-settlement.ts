import type {AuctionListingWitness} from './auction-listing.ts';
import type {AuctionCollectionWitness} from './auction-collection.ts';
import type {AuctionPurchaseWitness} from './auction-purchase.ts';
import type {AuctionPickupWitness} from './auction-pickup.ts';
import {lifeDigest} from './continuous-life.ts';

/** Inputs are independently validated by the coverage reader: original consent,
 * native body/scope/window, persisted projection and own committed reassessment.
 * This join adds no authority and does not turn stage counters into success. */
export interface SettlementStages {
  listings: {id:string;soul:number;w:AuctionListingWitness;reassessed:boolean}[];
  collections: {listingId:string;soul:number;w:AuctionCollectionWitness;reassessed:boolean;
    choiceReassessed:boolean;sale:Record<string,unknown>}[];
  purchases: {soul:number;w:AuctionPurchaseWitness;mailId:number;reassessed:boolean}[];
  pickups: {soul:number;w:AuctionPickupWitness;reassessed:boolean}[];
}

const once=<T>(rows:T[],predicate:(r:T)=>boolean):T|undefined=>{
  const matches=rows.filter(predicate);
  return matches.length===1?matches[0]:undefined;
};

export function joinAuctionSettlements(stages:SettlementStages){
  const evidence:{chain_sha256:string;all_reassessed:boolean;sale_copper:number;fee_copper:number;
    seller_net_earned_copper:number;quantity:number}[]=[];
  for(const l of stages.listings){
    // A repeated or contradictory stage is ambiguous, not a second sale.
    if(!once(stages.listings,x=>x.id===l.id)||
      !once(stages.listings,x=>x.w.auction_id===l.w.auction_id)||
      !once(stages.listings,x=>x.w.item_guid===l.w.item_guid))continue;
    const c=once(stages.collections,x=>x.listingId===l.id);
    const p=once(stages.purchases,x=>x.w.listing_decision_id===l.id);
    const k=once(stages.pickups,x=>x.w.listing_decision_id===l.id);
    if(!c||!p||!k||c.soul!==l.soul||p.soul===l.soul||k.soul!==p.soul||
      !c.w.collection_decision_id||
      new Set([l.id,c.w.collection_decision_id,p.w.purchase_decision_id,k.w.pickup_decision_id]).size!==4)continue;
    if([c.w,p.w,k.w].some(w=>w.boot_id!==l.w.boot_id||w.auction_id!==l.w.auction_id||
      w.item_id!==l.w.item_id||w.quantity!==l.w.quantity||w.buyout_copper!==l.w.buyout_copper)||
      c.w.character_guid!==l.w.character_guid||p.w.seller_character_guid!==l.w.character_guid||
      k.w.seller_character_guid!==l.w.character_guid||p.w.character_guid!==k.w.character_guid||
      p.w.character_guid!==c.w.buyer_character_guid||p.w.character_guid===l.w.character_guid||
      p.w.item_guid!==l.w.item_guid||k.w.item_guid!==l.w.item_guid||
      k.w.mail_id!==p.mailId||!Number.isSafeInteger(p.mailId)||p.mailId<1||
      c.w.mail_id===p.mailId)continue;
    // Native payment, custody and seller collection can arrive in either order
    // after the purchase. Wallet equality across separate actions is NOT assumed.
    if(p.w.observed_at_ms<l.w.observed_at_ms||k.w.observed_at_ms<p.w.observed_at_ms||
      c.w.observed_at_ms<p.w.observed_at_ms||c.w.sale_copper!==p.w.buyout_copper||
      c.w.deposit_returned_copper!==l.w.deposit_copper||c.sale.seller_mail_id!==c.w.mail_id||
      c.sale.buyer_character_guid!==p.w.character_guid||c.sale.sale_copper!==c.w.sale_copper||
      c.sale.deposit_returned_copper!==l.w.deposit_copper||c.sale.fee_copper!==c.w.fee_copper||
      c.sale.seller_mail_copper!==c.w.collected_copper)continue;
    evidence.push({chain_sha256:lifeDigest({listing:l.id,listing_witness:l.w,collection:c.w,
      purchase:p.w,buyer_mail:p.mailId,pickup:k.w}),
      all_reassessed:l.reassessed&&c.reassessed&&c.choiceReassessed&&p.reassessed&&k.reassessed,
      sale_copper:c.w.sale_copper,fee_copper:c.w.fee_copper,
      seller_net_earned_copper:c.w.collected_copper-l.w.deposit_copper,quantity:l.w.quantity});
  }
  return {joined_native_settlements:evidence.length,
    joined_settlements_all_reassessed:evidence.filter(e=>e.all_reassessed).length,
    settlement_evidence:evidence,exact_head_certified:false as const};
}
