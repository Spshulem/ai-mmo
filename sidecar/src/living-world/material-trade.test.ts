import {test,expect} from 'bun:test';
import {MaterialTradeIntent,validateMaterialTrade} from './material-trade.ts';
import {ProposalSchema} from './commitments.ts';
const uuid='11111111-1111-4111-8111-111111111111';
const intent={operation_id:uuid,commitment_id:uuid,boot_id:uuid,expected_version:2,
 supplier:{soul_id:1,character_guid:10,generation:1},recipient:{soul_id:2,character_guid:20,generation:2},
 issued_ms:10000,expires_ms:40000,terms:{kind:'material_trade',supplier_soul_id:1,recipient_soul_id:2,
 demand_id:uuid,demand_version:1,item_id:2589,stack_guid:100,count:5,price_copper:20,supplier_reserve:2,recipient_gold_reserve:100}};
const receipt={format:'native-material-trade-v1',operation_id:uuid,commitment_id:uuid,boot_id:uuid,expected_version:2,
 supplier:intent.supplier,recipient:intent.recipient,item_id:2589,stack_guid:100,count:5,observed_ms:12000,
 attempted:true,native_trade_completed:true,persistence:'committed',supplier_inventory:{before:7,after:2},recipient_inventory:{before:1,after:6},
 supplier_money:{before:100,after:120},recipient_money:{before:120,after:100}};
test('trade commitments require exactly the named independent participants',()=>{
 const proposal={commitment_id:uuid,source_event_id:uuid,participants:[1,2],terms:intent.terms,deadline_ms:40000};
 expect(ProposalSchema.safeParse(proposal).success).toBe(true);
 for(const participants of [[1],[1,3],[1,2,3]])expect(ProposalSchema.safeParse({...proposal,participants}).success).toBe(false);
 expect(ProposalSchema.safeParse({...proposal,terms:{...intent.terms,recipient_soul_id:1}}).success).toBe(false);
});
test('both inventories and wallets reconcile without claiming earning or completion',()=>{
 expect(validateMaterialTrade(intent,receipt,13000)).toEqual({acknowledged:true,transfer_kind:'paid_trade',
  transferred_count:5,paid_copper:20,earned_provenance_verified:false,completion_certified:false});
});
test('a gift cannot be counted as a paid trade',()=>{
 const i={...intent,terms:{...intent.terms,price_copper:0}};
 const r={...receipt,supplier_money:{before:100,after:100},recipient_money:{before:120,after:120}};
 expect(validateMaterialTrade(i,r,13000)).toMatchObject({acknowledged:true,transfer_kind:'gift',paid_copper:0});
 expect(validateMaterialTrade(i,receipt,13000).acknowledged).toBe(false);
});
test('rejects ambiguous execution, changed identities, creation and incomplete payment',()=>{
 for(const patch of [{attempted:false},{native_trade_completed:false},{stack_guid:101},{count:4},
  {expected_version:3},{supplier:{...receipt.supplier,generation:2}},{recipient:receipt.supplier},
  {supplier_inventory:{before:7,after:7}},{recipient_inventory:{before:1,after:7}},
  {supplier_money:{before:100,after:119}},{recipient_money:{before:120,after:120}}])
  expect(validateMaterialTrade(intent,{...receipt,...patch},13000).acknowledged).toBe(false);
});
test('preserves reserves and bounded fresh observations',()=>{
 for(const terms of [{...intent.terms,supplier_reserve:3},{...intent.terms,recipient_gold_reserve:101}])
  expect(validateMaterialTrade({...intent,terms},receipt,13000).acknowledged).toBe(false);
 for(const now of [11000,18000,40000,NaN])expect(validateMaterialTrade(intent,receipt,now).acknowledged).toBe(false);
 expect(MaterialTradeIntent.safeParse({...intent,recipient:intent.supplier}).success).toBe(false);
 expect(MaterialTradeIntent.safeParse({...intent,expires_ms:40001}).success).toBe(false);
});
test('client completion and correct deltas never substitute for persisted completion',()=>{
 for(const persistence of ['pending','unconfirmed','failed'])
  expect(validateMaterialTrade(intent,{...receipt,persistence},13000)).toMatchObject({acknowledged:false,reason:'persistence_unconfirmed'});
 const {persistence,...legacy}=receipt;
 expect(validateMaterialTrade(intent,legacy,13000)).toMatchObject({acknowledged:false,reason:'invalid'});
});
