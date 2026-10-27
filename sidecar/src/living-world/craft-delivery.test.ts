import {test,expect} from 'bun:test';
import {craftObligationOutstanding,validateCraftDeliveryBinding} from './craft-delivery.ts';
import {MaterialTradeIntent} from './material-trade.ts';
const id='11111111-1111-4111-8111-111111111111';
const other='22222222-2222-4222-8222-222222222222';
const craft={operation_id:id,commitment_id:id,boot_id:id,soul_id:7,character_guid:70,generation:1,expected_version:1,
 spell_id:2331,skill_id:171,issued_ms:1000,expires_ms:20000,demand_id:id,demand_version:1,
 inputs:[{item_id:765,count:1,reserve:0}],output:{item_id:2455,count:1}};
const trade=MaterialTradeIntent.parse({operation_id:other,commitment_id:other,boot_id:other,expected_version:2,
 supplier:{soul_id:7,character_guid:70,generation:2},recipient:{soul_id:8,character_guid:80,generation:1},issued_ms:30000,expires_ms:40000,
 terms:{kind:'material_trade',craft_operation_id:id,supplier_soul_id:7,recipient_soul_id:8,demand_id:id,demand_version:2,
 item_id:2455,stack_guid:100,count:1,price_copper:20,supplier_reserve:0,recipient_gold_reserve:0}});
const demand={soul_id:8,item_id:2455};
test('links the full obligation to its producer and intended buyer across refreshed sessions',()=>{
 expect(validateCraftDeliveryBinding(craft,trade,demand)).toEqual(craft);
 for(const change of [{soul_id:9},{character_guid:71},{demand_id:other},{operation_id:other},
  {output:{item_id:2456,count:1}},{output:{item_id:2455,count:2}}])
  expect(()=>validateCraftDeliveryBinding({...craft,...change},trade,demand)).toThrow();
 expect(()=>validateCraftDeliveryBinding(craft,trade,{...demand,soul_id:9})).toThrow();
 expect(()=>validateCraftDeliveryBinding(craft,trade,{...demand,item_id:2456})).toThrow();
 expect(()=>validateCraftDeliveryBinding(craft,{...trade,terms:{...trade.terms,craft_operation_id:undefined}},demand)).toThrow();
});
test('only a post-delivery native demand observation can free production capacity',()=>{
 expect(craftObligationOutstanding({state:'delivered',delivered_ms:1000},1001)).toBe(false);
 for(const state of ['reserved','produced','unknown'])expect(craftObligationOutstanding({state,delivered_ms:1000},1001)).toBe(true);
 for(const delivered_ms of [null,undefined,0,-1,'bad',NaN,Infinity,1.5])
  expect(craftObligationOutstanding({state:'delivered',delivered_ms},1001)).toBe(true);
 for(const observed of [999,1000,NaN,Infinity])expect(craftObligationOutstanding({state:'delivered',delivered_ms:1000},observed)).toBe(true);
});
