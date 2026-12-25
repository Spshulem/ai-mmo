import '../test-env.ts';
import {expect,test} from 'bun:test';
import {digest} from './authority.ts';
import {EarnedAuctionIntent} from '../owned-auction-receipt.ts';
import {joinAuctionSettlements,type SettlementStages} from './auction-settlement.ts';
import {AUTHORITY_COVERAGE_SQL,DUEL_COVERAGE_SQL,inspectGameplayCoverage,summarizeGameplayCoverage} from './gameplay-coverage.ts';

function fixture(){
  const boot=crypto.randomUUID(),listingId=crypto.randomUUID(),purchaseId=crypto.randomUUID(),
    pickupId=crypto.randomUUID(),collectionId=crypto.randomUUID();
  const body={boot_id:boot,native_generation:7,actor_generation:3};
  const lw={...body,format:'native-auction-listing-v1' as const,evidence_source:'native_auction_sell_item' as const,
    character_guid:101,observed_at_ms:1100500,auction_id:30,item_guid:20,item_id:2589 as const,quantity:2,
    bid_copper:40,buyout_copper:80,deposit_copper:10,wallet_before_copper:2000,wallet_after_copper:1990,
    durability_verified:false as const};
  const j={decision_id:listingId,source:'native_loot_event',owner:101,item:20,entry:2589,count:2,bid:40,buyout:80,
    observed_at:1000,attempt_at:1100,money_before:2000,
    native_origin:{...body,source:'native_loot_body',character_guid:101,observed_at_ms:1000000}};
  const q={decision_id:listingId,character_guid:101,player_guid:101,channel:'activity',
    snapshot:'101|20|2|255|23|1000|40|80|2000|90|scope',
    economic_observation:{source:'native_loot_and_inventory',item_id:2589,stack_count:2,wallet_copper:2000,retained_count:40}};
  const po={...body,source:'native_recipe_deficit_and_auction' as const,listing_decision_id:listingId,character_guid:102,
    observed_at_ms:1110000,native_snapshot:'purchase',auctioneer_guid:'900',seller_character_guid:101,
    auction_id:30,item_guid:20,item_id:2589 as const,quantity:2,buyout_copper:80,wallet_copper:2000,
    reserve_copper:1000 as const,recipe_spell_id:3275 as const,output_item_id:1251 as const,
    required_reagent_count:1,carried_reagent_count:0,carried_output_count:0 as const,deficit_count:1,excess_quantity:1};
  const pw={...po,format:'native-auction-purchase-v1' as const,purchase_decision_id:purchaseId,
    observed_at_ms:1110500,wallet_after_copper:1920,durability_verified:false as const};
  const ko={...body,source:'native_auction_item_mail' as const,listing_decision_id:listingId,character_guid:102,
    observed_at_ms:1120000,native_snapshot:'pickup',mailbox_guid:'901',seller_character_guid:101,mail_id:40,
    auction_id:30,item_guid:20,item_id:2589 as const,quantity:2,buyout_copper:80,wallet_copper:1920,
    carried_before:0,bag_guid:0,slot:23};
  const kw={...ko,format:'native-auction-pickup-v1' as const,pickup_decision_id:pickupId,
    observed_at_ms:1120500,carried_after:2,durability_verified:false as const};
  const co={...body,source:'native_auction_mail',listing_decision_id:listingId,character_guid:101,
    observed_at_ms:1130000,native_snapshot:'collection',mailbox_guid:'902',mail_id:41,auction_id:30,
    item_id:2589,quantity:2,buyer_character_guid:102,sale_copper:80,buyout_copper:80,
    deposit_returned_copper:10,fee_copper:4,collect_copper:86,wallet_copper:1990};
  const cw={...body,format:'native-auction-collection-v1' as const,evidence_source:'native_mail_take_money' as const,
    character_guid:101,observed_at_ms:1130500,mail_id:41,auction_id:30,item_id:2589 as const,quantity:2,
    buyer_character_guid:102,sale_copper:80,buyout_copper:80,deposit_returned_copper:10,fee_copper:4,
    collected_copper:86,wallet_before_copper:1990,wallet_after_copper:2076,durability_verified:false as const,
    collection_decision_id:collectionId,collection_snapshot:'collection'};
  const choice=(id:string,soul:number,action:string,key:string,o:any,witnessKey:string,w:any)=>{
    const request={decision_id:id,character_guid:o.character_guid,player_guid:o.character_guid,channel:'activity',
      snapshot:`${o.native_snapshot}|${o.actor_generation}`,options:[{action}],[key]:o};
    return {decision_id:id,soul_id:soul,character_guid:o.character_guid,player_guid:o.character_guid,state:'observed',
      created_ms:o.observed_at_ms+1,deadline_ms:o.observed_at_ms+15000,snapshot_hash:digest(request.snapshot),
      request_json:request,result_json:{choice:'accept',action,dispatch_outcome:'issued',[witnessKey]:w},
      terminal_projected:1,reassessed:1};
  };
  const p=choice(purchaseId,2,'buy_auction','purchase_observation',po,'native_purchase',pw);
  Object.assign(p.result_json,{purchase_phase:'buyer_paid_mail_delivered',purchase_mail_id:40});
  const k=choice(pickupId,2,'take_auction_item','pickup_observation',ko,'native_pickup',kw);
  Object.assign(k.result_json,{pickup_phase:'buyer_usable_inventory'});
  const c=choice(collectionId,1,'collect_auction','collection_observation',co,'native_collection',cw);
  const sale={seller_mail_id:41,buyer_character_guid:102,sale_copper:80,deposit_returned_copper:10,
    fee_copper:4,seller_mail_copper:86};
  const l={decision_id:listingId,soul_id:1,character_guid:101,player_guid:101,state:'observed',created_seconds:1100,
    snapshot_hash:digest(q.snapshot),request_json:q,choice:'accept',action:'list_auction',dispatch:'issued',
    listed:1,intent_hash:digest(EarnedAuctionIntent.parse(j)),phase:'seller_wallet_collected',native_listing_projected:1,
    listing_reassessed:1,collection_event:1,collection_witness_projected:1,collection_reassessed:1,
    native_collection:cw,collection_choice:c,result_json:{choice:'accept',action:'list_auction',dispatch_outcome:'issued',
      auction_native_listing:lw,auction_listing_journal:j,auction_sale_receipt:sale,
      auction_listing_receipt:{source:'native_listing_snapshot',auction:30,owner:101,item:20,entry:2589,count:2,
        bid:40,buyout:80,deposit:10,observed_at:1101}}};
  const stages:SettlementStages={listings:[{id:listingId,soul:1,w:lw,reassessed:true}],
    collections:[{listingId,soul:1,w:cw,reassessed:true,choiceReassessed:true,sale}],
    purchases:[{soul:2,w:pw,mailId:40,reassessed:true}],pickups:[{soul:2,w:kw,reassessed:true}]};
  return {stages,input:{window:{fromMs:1000000,toMs:1200000,bootId:boot,cohort:Array.from({length:100},(_,i)=>i+1)},
    duels:[],battlegrounds:[],auctions:[l],purchases:[p],pickups:[k]}};
}

test('one exact earned lot joins native deposit, funded use, custody, seller net and all own reassessments',()=>{
  const f=fixture(),s=summarizeGameplayCoverage(f.input);
  expect(s.auction_settlement.joined_native_settlements).toBe(1);
  expect(s.auction_settlement.joined_settlements_all_reassessed).toBe(1);
  expect(s.auction_settlement.status).toBe('native_lifecycle_observed');
  expect(s.auction_settlement.missing_witnesses).toEqual([]);
  expect(s.auction_settlement.settlement_evidence[0]).toMatchObject({sale_copper:80,fee_copper:4,
    seller_net_earned_copper:76,quantity:2,all_reassessed:true});
  expect(s.exact_head_gameplay_certified).toBe(false);
  expect(s.auction_settlement.exact_head_certified).toBe(false);
});
test('missing, duplicate or unrelated stages never add up to a settlement',()=>{
  for(const name of ['listings','collections','purchases','pickups'] as const){
    const {stages}=fixture();stages[name]=[];
    expect(joinAuctionSettlements(stages).joined_native_settlements).toBe(0);
    const duplicate=fixture().stages;(duplicate[name] as any[]).push(structuredClone(duplicate[name][0]));
    expect(joinAuctionSettlements(duplicate).joined_native_settlements).toBe(0);
  }
  const {stages}=fixture();stages.pickups[0]!.w.listing_decision_id=crypto.randomUUID();
  expect(joinAuctionSettlements(stages).joined_native_settlements).toBe(0);
});
test('every chain binding and sale amount is required even after individual stages validate',()=>{
  const changes:((s:SettlementStages)=>void)[]=[
    s=>s.collections[0]!.soul=2,s=>s.purchases[0]!.soul=1,s=>s.pickups[0]!.soul=3,
    s=>s.collections[0]!.w.collection_decision_id=s.listings[0]!.id,
    s=>s.purchases[0]!.w.boot_id=crypto.randomUUID(),s=>s.pickups[0]!.w.boot_id=crypto.randomUUID(),
    s=>s.collections[0]!.w.boot_id=crypto.randomUUID(),s=>s.purchases[0]!.w.item_guid=21,
    s=>s.pickups[0]!.w.item_guid=21,s=>s.pickups[0]!.w.character_guid=103,
    s=>s.purchases[0]!.w.seller_character_guid=103,s=>s.collections[0]!.w.buyer_character_guid=103,
    s=>s.pickups[0]!.w.mail_id=42,s=>s.purchases[0]!.mailId=41,
    s=>s.collections[0]!.w.auction_id=31,s=>s.pickups[0]!.w.quantity=3,
    s=>s.purchases[0]!.w.observed_at_ms=1100000,s=>s.pickups[0]!.w.observed_at_ms=1110000,
    s=>s.collections[0]!.w.observed_at_ms=1110000,s=>s.collections[0]!.w.sale_copper=79,
    s=>s.collections[0]!.w.deposit_returned_copper=11,s=>s.collections[0]!.sale.fee_copper=5,
    s=>s.collections[0]!.sale.seller_mail_id=42,s=>s.collections[0]!.sale.buyer_character_guid=103,
    s=>s.collections[0]!.sale.seller_mail_copper=85,
  ];
  for(const change of changes){const {stages}=fixture();change(stages);
    expect(joinAuctionSettlements(stages).joined_native_settlements).toBe(0);}
});
test('every own committed reassessment remains a separate acceptance gate',()=>{
  for(const change of [s=>s.listings[0].reassessed=false,s=>s.collections[0].reassessed=false,
    s=>s.collections[0].choiceReassessed=false,s=>s.purchases[0].reassessed=false,s=>s.pickups[0].reassessed=false] as
      ((s:SettlementStages)=>void)[]){
    const {stages}=fixture();change(stages);const result=joinAuctionSettlements(stages);
    expect(result.joined_native_settlements).toBe(1);expect(result.joined_settlements_all_reassessed).toBe(0);
  }
});
test('unprojected or invalid individual evidence cannot enter the join through the coverage reader',()=>{
  for(const change of [f=>f.auctions[0].native_listing_projected=0,f=>f.auctions[0].collection_witness_projected=0,
    f=>f.auctions[0].collection_choice.terminal_projected=0,f=>f.purchases[0].terminal_projected=0,
    f=>f.pickups[0].terminal_projected=0,f=>f.auctions[0].snapshot_hash='changed',
    f=>f.purchases[0].snapshot_hash='changed',f=>f.pickups[0].snapshot_hash='changed',
    f=>f.auctions[0].result_json.auction_listing_journal.native_origin.native_generation=8,
    f=>f.auctions[0].collection_choice.result_json.choice='decline'] as ((f:any)=>void)[]){
    const {input}=fixture();change(input);
    expect(summarizeGameplayCoverage(input).auction_settlement.joined_native_settlements).toBe(0);
  }
});
test('auction and duel projections require explicit terminal evidence in a committed Luna reassessment',async()=>{
  for(const sql of [AUTHORITY_COVERAGE_SQL,DUEL_COVERAGE_SQL]){
    expect(sql).toContain("r.model='gpt-5.6-luna'");
    expect(sql).toContain("JSON_CONTAINS(JSON_EXTRACT(r.result_json,'$.evidence'),JSON_QUOTE(e.event_id))");
  }
  const queries:string[]=[];
  const db={query:async(sql:string)=>{queries.push(sql);
    return [sql.startsWith('SELECT boot_id')?[{boot_id:crypto.randomUUID(),now_ms:100000000}]:[]];}};
  await inspectGameplayCoverage(db as any,{mode:'hybrid',samplePercent:0,minimumConfidence:.9,
    cohort:Array.from({length:100},(_,i)=>i+1)});
  const independent=queries.filter(s=>s.includes('authority.auction_purchase')||s.includes('authority.auction_pickup'));
  expect(independent).toHaveLength(2);
  for(const sql of independent){
    expect(sql).toContain("r.model='gpt-5.6-luna'");
    expect(sql).toContain("JSON_CONTAINS(JSON_EXTRACT(r.result_json,'$.evidence'),JSON_QUOTE(e.event_id))");
  }
});
