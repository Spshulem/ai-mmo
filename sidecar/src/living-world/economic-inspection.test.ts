import {test,expect} from 'bun:test';
import {economicInspection} from './economic-inspection.ts';
import {payloadHash} from './actions.ts';
const id='11111111-1111-4111-8111-111111111111';
const identity={operation_id:id,commitment_id:id,boot_id:id,expected_version:2};
const actor={soul_id:7,character_guid:70,generation:1};
const craft={...identity,...actor,spell_id:2331,skill_id:171,issued_ms:1000,expires_ms:20000,
 demand_id:id,demand_version:1,inputs:[{item_id:765,count:1,reserve:0}],output:{item_id:2455,count:1}};
const production={...identity,...actor,spell_id:2331,skill_id:171,format:'native-craft-production-v1',
 observed_ms:1500,attempted:true,cast_succeeded:true,inputs:[{item_id:765,before:1,after:0}],
 output:{item_id:2455,before:0,after:1},skill_before:25,skill_after:26};
const trade={...identity,supplier:actor,recipient:{...actor,soul_id:8,character_guid:80},issued_ms:1000,expires_ms:20000,
 terms:{kind:'material_trade',supplier_soul_id:7,recipient_soul_id:8,demand_id:id,demand_version:1,
 item_id:2455,stack_guid:100,count:1,price_copper:20,supplier_reserve:0,recipient_gold_reserve:0}};
const transfer={...identity,supplier:trade.supplier,recipient:trade.recipient,format:'native-material-trade-v1',
 item_id:2455,stack_guid:100,count:1,observed_ms:1500,attempted:true,native_trade_completed:true,persistence:'committed',
 supplier_inventory:{before:1,after:0},recipient_inventory:{before:0,after:1},
 supplier_money:{before:0,after:20},recipient_money:{before:20,after:0}};
function row(kind:string,intent:unknown,receipt?:unknown){
 const dispatch={kind:kind+'_dispatch',intent},event=receipt?{kind:kind+'_settlement',receipt}:dispatch;
 return {commitment_id:id,state:receipt?'fulfilled':'indeterminate',version:receipt?4:3,
  economy_json:event,economy_hash:payloadHash(event),economy_state:receipt?'fulfilled':'indeterminate',economy_version:receipt?4:3,
  dispatch_json:dispatch,dispatch_hash:payloadHash(dispatch),dispatch_state:'indeterminate',dispatch_version:3};
}
test('economic stages distinguish dispatch, production and transfer without certifying earning',()=>{
 for(const [r,stage] of [[row('craft_production',craft),'dispatch_unresolved'],
  [row('craft_production',craft,production),'production_recorded'],
  [row('material_trade',trade),'dispatch_unresolved'],[row('material_trade',trade,transfer),'transfer_settled']] as const){
  expect(economicInspection(r)).toMatchObject({stage,item_id:2455,count:1,historical:true,
   current_inventory_verified:false,earned_provenance_verified:false,craft_delivery_certified:false,completion_certified:false});
  for(const field of ['character_guid','boot_id','generation','receipt','intent'])expect(JSON.stringify(economicInspection(r))).not.toContain(field);
 }
});
test('quarantine is visible as permanently unknown and never as production credit',()=>{
 const dispatch={kind:'craft_production_dispatch',intent:craft};
 const reconciliation={kind:'craft_production_reconciliation',outcome:'quarantined_unknown',reconciliation_id:id,
  operation_id:id,commitment_id:id,request_hash:'a'.repeat(64),dispatch_hash:payloadHash(dispatch),observed_ms:20000,
  native_receipt_present:false,production_credited:false,delivery_credited:false,replay_authorized:false};
 const source={commitment_id:id,state:'quarantined',version:4,economy_json:reconciliation,
  economy_hash:payloadHash(reconciliation),economy_state:'quarantined',economy_version:4,dispatch_json:dispatch,
  dispatch_hash:payloadHash(dispatch),dispatch_state:'indeterminate',dispatch_version:3,
  craft_operation_id:id,craft_intent_hash:payloadHash(craft),craft_commitment_id:id,craft_demand_id:id,
  craft_demand_version:1,craft_item_id:2455,craft_output_count:1,craft_delivery_state:'reserved',delivery_operation_id:null,delivered_ms:null,
  craft_reconciliation_id:id,craft_reconciliation_outcome:'quarantined_unknown',craft_reconciliation_json:reconciliation,
  craft_reconciliation_hash:payloadHash(reconciliation)};
 const projection=economicInspection(source);
 expect(projection).toMatchObject({stage:'production_quarantined_unknown',completion_certified:false,
  craft_obligation:{status:'quarantined_unknown',production_recorded:false,replay_authorized:false}});
 expect(economicInspection({...source,economy_json:{...reconciliation,production_credited:true}})).toBeNull();
});
test('malformed, altered, cross-commitment and uncommitted receipts cannot project a settled transfer',()=>{
 const valid=row('material_trade',trade,transfer);
 for(const change of [{economy_json:'bad'},{economy_hash:'bad'},{dispatch_hash:'bad'},{state:'indeterminate'},
  {version:5},{economy_version:5},{dispatch_version:4},{dispatch_state:'fulfilled'},
  {commitment_id:'22222222-2222-4222-8222-222222222222'}])expect(economicInspection({...valid,...change})).toBeNull();
 for(const change of [{persistence:'pending'},{observed_ms:20000},{supplier_money:{before:0,after:0}},
  {recipient:{...trade.recipient,generation:2}}])expect(economicInspection(row('material_trade',trade,{...transfer,...change}))).toBeNull();
 expect(economicInspection(row('craft_production',craft,{...production,cast_succeeded:false}))).toBeNull();
 expect(economicInspection({})).toBeNull();
});
