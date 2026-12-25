import '../test-env.ts';
import { expect, test } from 'bun:test';
import { AuthorityRequestSchema } from './authority.ts';
import { AuctionCollectionOfferSchema, collectionMatchesSale, collectionMatchesConsent } from './auction-collection-choice.ts';
import { AuctionCollectionWitnessSchema } from './auction-collection.ts';
import { authorityJudgment } from './judgment.ts';
import { activityAdmission, activityFingerprint } from './activity-admission.ts';

const listing=crypto.randomUUID(),decision=crypto.randomUUID(),boot=crypto.randomUUID();
const offer={source:'native_auction_mail' as const,listing_decision_id:listing,boot_id:boot,
  character_guid:10,native_generation:7,actor_generation:3,observed_at_ms:100000,
  native_snapshot:'exact-native-body-mailbox-mail-wallet',mailbox_guid:'123',mail_id:41,auction_id:30,
  item_id:2589 as const,quantity:2,buyer_character_guid:11,sale_copper:80,buyout_copper:80,
  deposit_returned_copper:10,fee_copper:4,collect_copper:86,wallet_copper:1000};
const request={decision_id:decision,character_guid:10,player_guid:10,channel:'activity' as const,
  message:'Consider this payment independently',snapshot:offer.native_snapshot+'|3',context:'Current task unknown',
  collection_observation:offer,options:[{action:'collect_auction' as const,description:'Take exactly this available mail payment'}]};
const result={choice:'accept',action:'collect_auction',dispatch_outcome:'issued'};
const consent={decision_id:decision,character_guid:10,player_guid:10,state:'observed',created_ms:100000,deadline_ms:155000,
  request_json:request,result_json:result};
const witness={format:'native-auction-collection-v1',evidence_source:'native_mail_take_money',boot_id:boot,
  character_guid:10,actor_generation:3,native_generation:7,observed_at_ms:110000,mail_id:41,auction_id:30,
  item_id:2589,quantity:2,buyer_character_guid:11,sale_copper:80,buyout_copper:80,deposit_returned_copper:10,
  fee_copper:4,collected_copper:86,wallet_before_copper:1000,wallet_after_copper:1086,durability_verified:false,
  collection_decision_id:decision,collection_snapshot:offer.native_snapshot};
const row={decision_id:listing,character_guid:10,player_guid:10,result_json:{choice:'accept',action:'list_auction',
  dispatch_outcome:'issued',auction_phase:'sale_mail_verified',auction_listing_receipt:{auction:30,owner:10,entry:2589,
    count:2,buyout:80,deposit:10},auction_sale_receipt:{seller_mail_id:41,buyer_character_guid:11,sale_copper:80,
    fee_copper:4,seller_mail_copper:86}}};
test('seller collection is independently generative, owner-only and exactly offered',()=>{
  const q=AuthorityRequestSchema.parse(request);
  expect(authorityJudgment(q,1,{persistent_motivation:{summary:'Trade'}})).toBeNull();
  for(const delta of [{channel:'whisper'},{player_guid:11},{character_guid:11},{snapshot:'stale'},
    {collection_observation:undefined},{options:[{action:'list_auction',description:'sell'}]},
    {options:[...request.options,{action:'list_auction',description:'sell'}]}])
    expect(AuthorityRequestSchema.safeParse({...request,...delta}).success).toBe(false);
  for(const delta of [{collect_copper:85},{fee_copper:81},{buyer_character_guid:10},{wallet_copper:0x7fffffff},
    {mailbox_guid:'0'},{mailbox_guid:'self'},{native_generation:0}])
    expect(AuctionCollectionOfferSchema.safeParse({...offer,...delta}).success).toBe(false);
});
test('new timestamp does not repeatedly spend on the same opportunity; changed value is distinct',()=>{
  const q=AuthorityRequestSchema.parse(request);
  const later={...q,decision_id:crypto.randomUUID(),collection_observation:{...offer,observed_at_ms:110000}};
  expect(activityFingerprint(q)).toBe(activityFingerprint(later));
  expect(activityAdmission(later,[{request_json:q,age_seconds:100}])).toBe('activity_already_considered');
  expect(activityFingerprint({...later,collection_observation:{...offer,wallet_copper:900}})).not.toBe(activityFingerprint(q));
});
test('native collection opportunity must match the originally verified sale',()=>{
  expect(collectionMatchesSale(offer,row)).toBe(true);
  for(const [field,value] of Object.entries({listing_decision_id:decision,character_guid:11,mail_id:42,auction_id:31,
    quantity:3,buyer_character_guid:12,sale_copper:79,buyout_copper:81,deposit_returned_copper:11,fee_copper:3,collect_copper:87}))
    expect(collectionMatchesSale({...offer,[field]:value},row)).toBe(false);
  expect(collectionMatchesSale(offer,{...row,result_json:{...row.result_json,auction_phase:'listing_verified'}})).toBe(false);
});
test('collection witness binds the separately claimed consent and deadline, not merely a listing',()=>{
  const w=AuctionCollectionWitnessSchema.parse(witness);
  expect(collectionMatchesConsent(w,listing,consent)).toBe(true);
  for(const [field,value] of Object.entries({collection_decision_id:listing,collection_snapshot:'changed',boot_id:decision,
    character_guid:11,actor_generation:4,native_generation:8,observed_at_ms:160000,mail_id:42,auction_id:31,
    quantity:3,buyer_character_guid:12,sale_copper:79,buyout_copper:81,deposit_returned_copper:11,fee_copper:3,
    collected_copper:87,wallet_before_copper:900}))
    expect(collectionMatchesConsent({...w,[field]:value},listing,consent)).toBe(false);
  for(const delta of [{state:'ready'},{deadline_ms:110000},{created_ms:120000},
    {result_json:{...result,choice:'decline'}},{result_json:{...result,dispatch_outcome:'rejected'}},
    {request_json:{...request,snapshot:'stale'}},{request_json:'invalid'}])
    expect(collectionMatchesConsent(w,listing,{...consent,...delta})).toBe(false);
  expect(AuctionCollectionWitnessSchema.safeParse({...w,collection_snapshot:undefined}).success).toBe(false);
  // Old evidence-only receipts remain evidence, never retroactive consent.
  expect(AuctionCollectionWitnessSchema.safeParse({...w,collection_snapshot:undefined,collection_decision_id:undefined}).success).toBe(true);
});
