import '../test-env.ts';
import {describe,expect,test} from 'bun:test';
import {AuctionPurchaseOfferSchema,AuctionPurchaseWitnessSchema,purchaseMatchesListing,purchaseMatchesConsent,
  purchaseListingCurrent,reconcilePurchase,type PurchaseSnapshot} from './auction-purchase.ts';
import {AuthorityRequestSchema} from './authority.ts';
import {activityAdmission} from './activity-admission.ts';
import {authorityJudgment} from './judgment.ts';

export const purchaseOffer=()=>({source:'native_recipe_deficit_and_auction' as const,listing_decision_id:crypto.randomUUID(),
  boot_id:crypto.randomUUID(),character_guid:101,native_generation:7,actor_generation:3,observed_at_ms:100000,
  native_snapshot:'exact-fixture',auctioneer_guid:'900',seller_character_guid:102,auction_id:30,item_guid:20,
  item_id:2589 as const,quantity:2,buyout_copper:80,wallet_copper:2000,reserve_copper:1000 as const,
  recipe_spell_id:3275 as const,output_item_id:1251 as const,required_reagent_count:1,carried_reagent_count:0,
  carried_output_count:0 as const,deficit_count:1,excess_quantity:1});
const offer=purchaseOffer();
const witness={...offer,format:'native-auction-purchase-v1' as const,purchase_decision_id:crypto.randomUUID(),
  observed_at_ms:100500,wallet_after_copper:1920,durability_verified:false as const};
const request={decision_id:witness.purchase_decision_id,character_guid:101,player_guid:101,channel:'activity' as const,
  message:'Consider this exact lot',context:'',snapshot:'exact-fixture|3',purchase_observation:offer,
  options:[{action:'buy_auction' as const,description:'Consider the entire two-unit lot; one unit is excess.'}]};
const choice={decision_id:witness.purchase_decision_id,character_guid:101,player_guid:101,state:'observed',
  created_ms:100001,deadline_ms:115000,request_json:request,result_json:{choice:'accept',action:'buy_auction',dispatch_outcome:'issued'}};
const listing={decision_id:offer.listing_decision_id,character_guid:102,player_guid:102,state:'observed',
  result_json:{choice:'accept',action:'list_auction',dispatch_outcome:'issued',auction_intent_hash:'fixture',
    auction_phase:'listing_verified',auction_listing_receipt:{source:'native_listing_snapshot',auction:30,owner:102,
      item:20,entry:2589,count:2,bid:40,buyout:80,deposit:10,observed_at:99}}};
const snapshot=():PurchaseSnapshot=>({nowMs:101000,auctions:[],items:[{guid:20,owner_guid:101,itemEntry:2589,count:2}],
  wallets:[{guid:101,money:1920}],inventory:[],mails:[{id:40,messageType:2,receiver:101,subject:'2589:0:1:30:2',
    body:'      66:80:80:0:0:0:0',money:0,cod:0,deliver_time:100,expire_time:999}],
  attachments:[{mail_id:40,receiver:101,item_guid:20}]});
describe('independent exact auction purchase',()=>{
  test('measured use, exact whole lot and excess are strict facts, never implicit consent',()=>{
    expect(AuctionPurchaseOfferSchema.parse(offer)).toEqual(offer);
    const heavyOffer={...offer,recipe_spell_id:3276 as const,output_item_id:2581 as const,required_reagent_count:2,deficit_count:2,excess_quantity:0};
    expect(AuctionPurchaseOfferSchema.parse(heavyOffer)).toEqual(heavyOffer);
    expect(AuctionPurchaseWitnessSchema.parse(witness)).toEqual(witness);
    expect(AuthorityRequestSchema.safeParse(request).success).toBe(true);
    for(const changed of [{character_guid:102},{required_reagent_count:0},{deficit_count:2},
      {excess_quantity:0},{carried_output_count:1},{carried_reagent_count:1},{wallet_copper:1079},
      {quantity:21},{buyout_copper:10001},{recipe_spell_id:3276},{desired_inventory:20}])
      expect(AuctionPurchaseOfferSchema.safeParse({...offer,...changed}).success).toBe(false);
    for(const changed of [{channel:'whisper'},{player_guid:202},{purchase_observation:undefined},
      {snapshot:'different'},{options:[{action:'collect_auction',description:'Not a purchase'}]}])
      expect(AuthorityRequestSchema.safeParse({...request,...changed}).success).toBe(false);
    expect(AuctionPurchaseWitnessSchema.safeParse({...witness,wallet_after_copper:2000}).success).toBe(false);
    expect(authorityJudgment(AuthorityRequestSchema.parse(request),1,{})).toBeNull();
  });
  test('observation time does not buy another inference for the same opportunity',()=>{
    const q=AuthorityRequestSchema.parse(request);
    expect(activityAdmission({...q,decision_id:crypto.randomUUID(),purchase_observation:{...offer,observed_at_ms:100900}},
      [{request_json:q,age_seconds:61}])).toBe('activity_already_considered');
  });
  test('ties exact earned listing, independent choice, native scope and bounded claim',()=>{
    expect(purchaseMatchesListing(offer,listing)).toBe(true);
    expect(purchaseMatchesConsent(witness,choice)).toBe(true);
    for(const changed of [{seller_character_guid:103},{auction_id:31},{item_guid:21},{quantity:1},{buyout_copper:79}])
      expect(purchaseMatchesListing({...offer,...changed},listing)).toBe(false);
    expect(purchaseMatchesListing(offer,{...listing,result_json:{...listing.result_json,auction_phase:'sale_mail_verified'}})).toBe(false);
    expect(purchaseMatchesListing(offer,{...listing,result_json:{...listing.result_json,auction_phase:'sale_mail_verified'}},false)).toBe(true);
    for(const changed of [{boot_id:crypto.randomUUID()},{actor_generation:4},{native_generation:8},{native_snapshot:'other'},
      {listing_decision_id:crypto.randomUUID()},{purchase_decision_id:crypto.randomUUID()},{observed_at_ms:100000},
      {observed_at_ms:115000},{wallet_copper:1999},{excess_quantity:0}])
      expect(purchaseMatchesConsent({...witness,...changed},choice)).toBe(false);
    for(const changed of [{state:'ready'},{character_guid:102},{player_guid:202},
      {result_json:{choice:'decline',action:null}},{result_json:{choice:'accept',action:'buy_auction',dispatch_outcome:'rejected'}}])
      expect(purchaseMatchesConsent(witness,{...choice,...changed})).toBe(false);
  });
  test('admission verifies exact current native listing and wallet, not authority history alone',()=>{
    const s={...snapshot(),items:[{guid:20,owner_guid:102,itemEntry:2589,count:2}],wallets:[{guid:101,money:2000}],
      mails:[],attachments:[],auctions:[{id:30,itemguid:20,itemowner:102,buyoutprice:80,buyguid:0,lastbid:0,time:999}]};
    expect(purchaseListingCurrent(offer,s)).toBe(true);
    for(const changed of [{wallets:[{guid:101,money:1999}]},{inventory:[{guid:102}]},
      {auctions:[{...s.auctions[0],buyguid:103}]},{auctions:[{...s.auctions[0],time:161}]},
      {items:[{...s.items[0],owner_guid:101}]}])expect(purchaseListingCurrent(offer,{...s,...changed})).toBe(false);
  });
  test('payment plus exact delivered mail is NOT usable inventory or complete economy',()=>{
    expect(reconcilePurchase(witness,snapshot())).toEqual({phase:'buyer_paid_mail_delivered',mail_id:40,
      native_payment_and_mail_verified:true,usable_inventory_verified:false,full_lifecycle_certified:false});
    for(const change of [{mails:[]},{attachments:[]},{auctions:[{id:30}]},{wallets:[{guid:101,money:2000}]},
      {inventory:[{guid:101}]}])expect(reconcilePurchase(witness,{...snapshot(),...change}).phase).toBe('purchase_persistence_unconfirmed');
    for(const change of [{receiver:102},{cod:1},{money:1},{subject:'2589:0:1:31:2'},{deliver_time:102},
      {expire_time:101},{body:'66:79:80:0:0:0:0'},{body:'67:80:80:0:0:0:0'}]){
      const s=snapshot();s.mails=[{...s.mails[0],...change}];
      expect(reconcilePurchase(witness,s).phase).toBe('purchase_evidence_conflict');
    }
    expect(reconcilePurchase(witness,{...snapshot(),nowMs:401000}).phase).toBe('purchase_evidence_stale');
  });
});
