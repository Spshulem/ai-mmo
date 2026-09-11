import {test,expect} from 'bun:test';
import {craftObligationInspection,craftObligationJoins} from './craft-obligation-inspection.ts';
import {payloadHash} from './actions.ts';
const id='11111111-1111-4111-8111-111111111111',tradeId='22222222-2222-4222-8222-222222222222';
const craft={operation_id:id,commitment_id:id,boot_id:id,soul_id:7,character_guid:70,generation:1,expected_version:1,
 spell_id:2331,skill_id:171,issued_ms:1000,expires_ms:20000,demand_id:id,demand_version:1,
 inputs:[{item_id:765,count:1,reserve:0}],output:{item_id:2455,count:1}};
const supplier={soul_id:7,character_guid:70,generation:2},recipient={soul_id:8,character_guid:80,generation:1};
const identity={operation_id:tradeId,commitment_id:tradeId,boot_id:tradeId,expected_version:2,supplier,recipient};
const trade={...identity,issued_ms:30000,expires_ms:40000,terms:{kind:'material_trade',craft_operation_id:id,
 supplier_soul_id:7,recipient_soul_id:8,demand_id:id,demand_version:2,item_id:2455,stack_guid:100,count:1,
 price_copper:20,supplier_reserve:0,recipient_gold_reserve:0}};
const receipt={...identity,format:'native-material-trade-v1',observed_ms:31000,attempted:true,native_trade_completed:true,
 persistence:'committed',item_id:2455,stack_guid:100,count:1,supplier_inventory:{before:1,after:0},recipient_inventory:{before:0,after:1},
 supplier_money:{before:0,after:20},recipient_money:{before:20,after:0}};
const dispatch={kind:'material_trade_dispatch',intent:trade},settlement={kind:'material_trade_settlement',receipt};
const base={craft_operation_id:id,craft_intent_hash:payloadHash(craft),craft_commitment_id:id,craft_demand_id:id,
 craft_demand_version:1,craft_item_id:2455,craft_output_count:1,craft_delivery_state:'produced',delivery_operation_id:null,delivered_ms:null};
const delivered={...base,craft_delivery_state:'delivered',delivery_operation_id:tradeId,delivered_ms:31000,demand_owner:8,demand_item:2455,
 delivery_dispatch_json:dispatch,delivery_dispatch_hash:payloadHash(dispatch),delivery_dispatch_state:'indeterminate',delivery_dispatch_version:3,
 delivery_settlement_json:settlement,delivery_settlement_hash:payloadHash(settlement),delivery_settlement_state:'fulfilled',delivery_settlement_version:4,
 delivery_settled_ms:31001};
const quarantine={kind:'craft_production_reconciliation',outcome:'quarantined_unknown',reconciliation_id:tradeId,
 operation_id:id,commitment_id:id,request_hash:'a'.repeat(64),dispatch_hash:'b'.repeat(64),observed_ms:40000,
 native_receipt_present:false,production_credited:false,delivery_credited:false,replay_authorized:false};
const quarantined={...base,craft_delivery_state:'reserved',craft_reconciliation_id:tradeId,
 craft_reconciliation_outcome:'quarantined_unknown',craft_reconciliation_json:quarantine,craft_reconciliation_hash:payloadHash(quarantine)};
test('distinguishes produced obligations, reserved delivery and corroborated delivery',()=>{
 expect(craftObligationInspection(base,craft)).toEqual({status:'awaiting_delivery',delivery_recorded:false});
 expect(craftObligationInspection({...base,delivery_operation_id:tradeId},craft)).toEqual({status:'delivery_reserved_unconfirmed',delivery_recorded:false});
 expect(craftObligationInspection(delivered,craft)).toEqual({status:'delivery_recorded',delivery_recorded:true});
 expect(craftObligationInspection(quarantined,craft)).toEqual({status:'quarantined_unknown',delivery_recorded:false,production_recorded:false,replay_authorized:false});
 expect(craftObligationJoins('d')).toContain('cr.operation_id=d.operation_id');
});
test('a ledger flag or changed journal cannot certify a delivery',()=>{
 for(const change of [{craft_delivery_state:'delivered'},{craft_intent_hash:'bad'},{craft_item_id:999},{craft_output_count:2},
  {craft_demand_version:2},{craft_operation_id:tradeId},{delivered_ms:1000}])expect(craftObligationInspection({...base,...change},craft)).toBeNull();
 for(const change of [{demand_owner:9},{delivery_operation_id:id},{delivery_dispatch_hash:'bad'},
  {delivery_settlement_hash:'bad'},{delivery_dispatch_version:4},{delivery_settlement_state:'indeterminate'},
  {delivery_settlement_version:5},{delivery_settled_ms:40000},{delivered_ms:30999}])expect(craftObligationInspection({...delivered,...change},craft)).toBeNull();
 const forged={...settlement,receipt:{...receipt,persistence:'pending'}};
 expect(craftObligationInspection({...delivered,delivery_settlement_json:forged,delivery_settlement_hash:payloadHash(forged)},craft)).toBeNull();
 expect(craftObligationInspection({...quarantined,craft_reconciliation_hash:'bad'},craft)).toBeNull();
});
