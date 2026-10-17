import '../test-env.ts';
import {describe,expect,test} from 'bun:test';
import {AuctionPickupOfferSchema,AuctionPickupWitnessSchema,pickupMatchesPurchase,pickupMatchesConsent,
  pickupMailCurrent,reconcilePickup,type PickupSnapshot} from './auction-pickup.ts';
import {AuthorityRequestSchema,digest} from './authority.ts';
import {activityAdmission} from './activity-admission.ts';
import {authorityJudgment} from './judgment.ts';
import {summarizeGameplayCoverage} from './gameplay-coverage.ts';
const listing=crypto.randomUUID(),purchaseId=crypto.randomUUID(),id=crypto.randomUUID(),boot=crypto.randomUUID();
export const pickupOffer=()=>({source:'native_auction_item_mail' as const,listing_decision_id:listing,boot_id:boot,
  character_guid:101,native_generation:7,actor_generation:3,observed_at_ms:102000,native_snapshot:'exact-pickup',
  mailbox_guid:'900',seller_character_guid:102,mail_id:40,auction_id:30,item_guid:20,item_id:2589 as const,
  quantity:2,buyout_copper:80,wallet_copper:1920,carried_before:0,bag_guid:0,slot:23});
const o=pickupOffer(),w={...o,format:'native-auction-pickup-v1' as const,pickup_decision_id:id,
  observed_at_ms:102500,carried_after:2,durability_verified:false as const};
const q={decision_id:id,character_guid:101,player_guid:101,channel:'activity' as const,message:'Choose exact pickup',
  context:'',snapshot:'exact-pickup|3',pickup_observation:o,
  options:[{action:'take_auction_item' as const,description:'Take exactly this already-paid item once'}]};
const row={decision_id:id,soul_id:1,character_guid:101,player_guid:101,state:'observed',created_ms:102001,deadline_ms:115000,
  snapshot_hash:digest(q.snapshot),request_json:q,result_json:{choice:'accept',action:'take_auction_item',dispatch_outcome:'issued'}};
const state=():PickupSnapshot=>({nowMs:103000,items:[{guid:20,owner_guid:101,itemEntry:2589,count:2}],inventory:[],
  mails:[{id:40,messageType:2,receiver:101,subject:'2589:0:1:30:2',body:' 66:80:80:0:0:0:0',money:0,cod:0,deliver_time:100,expire_time:999}],
  attachments:[{mail_id:40,receiver:101,item_guid:20}],wallets:[{guid:101,money:1920}],carriedCount:0});
describe('independent buyer mailbox custody',()=>{
  test('requires a new owner-only generative choice with strict native scope',()=>{
    expect(AuctionPickupOfferSchema.parse(o)).toEqual(o);expect(AuctionPickupWitnessSchema.parse(w)).toEqual(w);
    expect(AuthorityRequestSchema.safeParse(q).success).toBe(true);
    for(const change of [{character_guid:102},{quantity:0},{quantity:21},{slot:0},{carried_before:0xffffffff},
      {force:true}])expect(AuctionPickupOfferSchema.safeParse({...o,...change}).success).toBe(false);
    for(const change of [{channel:'whisper'},{player_guid:202},{snapshot:'different'},
      {pickup_observation:undefined},{options:[{action:'buy_auction',description:'buy instead'}]}])
      expect(AuthorityRequestSchema.safeParse({...q,...change}).success).toBe(false);
    expect(AuctionPickupWitnessSchema.safeParse({...w,carried_after:3}).success).toBe(false);
    expect(authorityJudgment(AuthorityRequestSchema.parse(q),1,{})).toBeNull();
    expect(activityAdmission({...q,decision_id:crypto.randomUUID(),pickup_observation:{...o,observed_at_ms:102900}},
      [{request_json:q,age_seconds:61}])).toBe('activity_already_considered');
  });
  test('new consent binds exact mail, empty slot, body, boot, claim and original purchased lot',()=>{
    expect(pickupMatchesConsent(w,row)).toBe(true);
    for(const change of [{boot_id:crypto.randomUUID()},{actor_generation:4},{native_generation:8},{mail_id:41},
      {item_guid:21},{bag_guid:12},{slot:24},{pickup_decision_id:crypto.randomUUID()},{observed_at_ms:115000}])
      expect(pickupMatchesConsent({...w,...change},row)).toBe(false);
    expect(pickupMatchesConsent(w,{...row,result_json:{...row.result_json,choice:'decline'}})).toBe(false);
    const po={source:'native_recipe_deficit_and_auction',listing_decision_id:listing,boot_id:boot,character_guid:101,
      native_generation:7,actor_generation:3,observed_at_ms:100000,native_snapshot:'purchase',auctioneer_guid:'800',
      seller_character_guid:102,auction_id:30,item_guid:20,item_id:2589,quantity:2,buyout_copper:80,wallet_copper:2000,
      reserve_copper:1000,recipe_spell_id:3275,output_item_id:1251,required_reagent_count:1,carried_reagent_count:0,
      carried_output_count:0,deficit_count:1,excess_quantity:1};
    const native={...po,format:'native-auction-purchase-v1',purchase_decision_id:purchaseId,
      observed_at_ms:100500,wallet_after_copper:1920,durability_verified:false};
    const purchase={...row,decision_id:purchaseId,created_ms:100001,
      request_json:{...q,decision_id:purchaseId,snapshot:'purchase|3',purchase_observation:po,
        options:[{action:'buy_auction'}]},
      result_json:{choice:'accept',action:'buy_auction',dispatch_outcome:'issued',purchase_phase:'buyer_paid_mail_delivered',
        purchase_mail_id:40,native_purchase:native}};
    expect(pickupMatchesPurchase(o,purchase)).toBe(true);
    for(const change of [{mail_id:41},{item_guid:21},{quantity:3},{seller_character_guid:103},
      {listing_decision_id:crypto.randomUUID()},{character_guid:103}])expect(pickupMatchesPurchase({...o,...change},purchase)).toBe(false);
    expect(pickupMatchesPurchase(o,{...purchase,result_json:{...purchase.result_json,purchase_phase:'issued'}})).toBe(false);
  });
  test('requires persisted inventory, exact original item and removed attachment; money and aggregate gains alone are insufficient',()=>{
    const before=state();expect(pickupMailCurrent(o,before)).toBe(true);
    expect(reconcilePickup(w,before).phase).toBe('pickup_custody_unconfirmed');
    const after={...state(),attachments:[],inventory:[{guid:101,item:20,bag:0,slot:23}],carriedCount:2};
    expect(reconcilePickup(w,after)).toEqual({phase:'buyer_usable_inventory',usable_inventory_verified:true,full_lifecycle_certified:false});
    for(const change of [{attachments:before.attachments},{inventory:[]},{carriedCount:3},{nowMs:500000},
      {items:[{...after.items[0],guid:21}]},{wallets:[{guid:101,money:1919}]},
      {inventory:[{guid:101,item:20,bag:0,slot:39}]},{inventory:[{guid:102,item:20,bag:0,slot:23}]}])
      expect(reconcilePickup(w,{...after,...change}).phase).toBe('pickup_custody_unconfirmed');
    for(const change of [{receiver:102},{cod:1},{money:1},{id:41},{deliver_time:104},{expire_time:103},
      {subject:'2589:0:1:31:2'},{body:'67:80:80:0:0:0:0'}])
      expect(pickupMailCurrent(o,{...before,mails:[{...before.mails[0],...change}]})).toBe(false);
    const bagged={...w,bag_guid:99,slot:2},stored={...after,inventory:[{guid:101,item:20,bag:99,slot:2,bag_owner:101,parent_bag:0,bag_slot:19}]};
    expect(reconcilePickup(bagged,stored).phase).toBe('buyer_usable_inventory');
    for(const change of [{bag_owner:102},{parent_bag:100},{bag_slot:23}])
      expect(reconcilePickup(bagged,{...stored,inventory:[{...stored.inventory[0],...change}]}).phase).toBe('pickup_custody_unconfirmed');
  });
  test('coverage separates pickup choices, real custody and reassessment without claiming whole settlement',()=>{
    const input={window:{fromMs:100000,toMs:104000,bootId:boot,cohort:Array.from({length:100},(_,i)=>i+1)},
      duels:[],battlegrounds:[],auctions:[],pickups:[row]};
    expect(summarizeGameplayCoverage(input).auction_settlement.native_usable_inventory_pickups).toBe(0);
    const complete={...row,terminal_projected:1,reassessed:0,result_json:{...row.result_json,pickup_phase:'buyer_usable_inventory',native_pickup:w}};
    const summary=summarizeGameplayCoverage({...input,pickups:[complete]});
    expect(summary.auction_settlement.native_usable_inventory_pickups).toBe(1);
    expect(summary.auction_settlement.pickup_reassessed).toBe(0);
    expect(summary.auction_settlement.missing_witnesses).toContain('buyer_pickup_reassessment');
    expect(summary.auction_settlement.status).toBe('coverage_gap');
    expect(summary.exact_head_gameplay_certified).toBe(false);
    expect(summarizeGameplayCoverage({...input,pickups:[{...complete,reassessed:1}]}).auction_settlement.pickup_reassessed).toBe(1);
    expect(summarizeGameplayCoverage({...input,pickups:[{...complete,terminal_projected:0}]}).auction_settlement.rejected_pickup_witnesses).toBe(1);
  });
});
