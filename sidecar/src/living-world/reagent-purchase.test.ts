import {expect,test} from 'bun:test';
import {ReagentPurchaseIntent,validateReagentPurchase} from './reagent-purchase.ts';
const uuid='11111111-1111-4111-8111-111111111111',other='22222222-2222-4222-8222-222222222222';
const identity={operation_id:uuid,commitment_id:uuid,boot_id:uuid,expected_version:1,soul_id:7,character_guid:70,
  generation:1,vendor_guid:100,vendor_slot:0,spell_id:2331,item_id:3371};
const intent={...identity,issued_ms:10000,expires_ms:20000,quoted_cost:100,max_cost:100,reserve_gold:50,
  buy_count:1,owned_before:0,needed_count:1};
const receipt={...identity,format:'native-reagent-purchase-v1',observed_ms:11000,attempted:true,
  quoted_cost:100,buy_count:1,owned_before:0,owned_after:1,money_before:200,money_after:100};
test('exact paid inventory delta is evidence, never command authorization or certification',()=>{
  expect(validateReagentPurchase(intent,receipt,11000)).toEqual({acknowledged:true,item_id:3371,received_count:1,
    spent_copper:100,command_authorized:false,completion_certified:false});
});
test('all actor, vendor, recipe and dispatch identities are bound',()=>{
  for(const [key,value] of Object.entries(identity))expect(validateReagentPurchase(intent,
    {...receipt,[key]:typeof value==='number'?value+1:other},11000).acknowledged).toBe(false);
});
test('unfunded, overbought, unchanged, consumed and mismatched receipts fail closed',()=>{
  for(const change of [{attempted:false},{owned_after:0},{owned_after:2},{owned_before:1},{buy_count:2},
    {money_after:200},{money_after:49},{money_after:99},{quoted_cost:99},{money_before:201},
    {owned_after:-1},{money_after:0.5},{success:true}])
    expect(validateReagentPurchase(intent,{...receipt,...change},11000).acknowledged).toBe(false);
  for(const change of [{needed_count:0},{owned_before:1},{buy_count:21},{max_cost:99},{expires_ms:10000},{expires_ms:40001}])
    expect(ReagentPurchaseIntent.safeParse({...intent,...change}).success).toBe(false);
});
test('late, future and reordered evidence cannot settle',()=>{
  for(const now of [9999,20000,NaN,-1,16001])expect(validateReagentPurchase(intent,receipt,now).acknowledged).toBe(false);
  for(const observed_ms of [9999,11001])expect(validateReagentPurchase(intent,{...receipt,observed_ms},11000).acknowledged).toBe(false);
});
