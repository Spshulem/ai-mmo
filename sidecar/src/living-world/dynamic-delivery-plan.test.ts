import {expect,test} from 'bun:test';
import {DynamicDeliveryPrepare,dynamicDeliveryPayment,projectDynamicDeliveryPlan} from './dynamic-delivery-plan.ts';
import {payloadHash} from './actions.ts';

const id=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const terms={kind:'material_trade' as const,supplier_soul_id:7,recipient_soul_id:8,craft_operation_id:id(3),
 demand_id:id(4),demand_version:2,item_id:41510,stack_guid:42,count:1,price_copper:0,supplier_reserve:3,
 recipient_gold_reserve:100};
const row={meeting_commitment_id:id(1),trade_commitment_id:id(2),meeting_operation_id:id(5),meeting_event_id:id(6),
 craft_operation_id:id(3),demand_id:id(4),terms_exact_text:JSON.stringify(terms),terms_hash:payloadHash(terms),
 created_ms:10000,expires_ms:40000};

test('dynamic delivery projection is immutable, bounded and expires without rearming',()=>{
 expect(projectDynamicDeliveryPlan(row,10000)).toMatchObject({state:'current',terms,trade_commitment_id:id(2)});
 expect(projectDynamicDeliveryPlan(row,40000).state).toBe('expired');
 for(const patch of [{terms_hash:'changed'},{craft_operation_id:id(9)},{demand_id:id(9)},
  {expires_ms:40001},{created_ms:0},{terms_exact_text:'{}'}])expect(()=>projectDynamicDeliveryPlan({...row,...patch},10000)).toThrow();
});

test('dynamic preparation accepts measurements, never caller-defined terms or price',()=>{
 expect(DynamicDeliveryPrepare.parse({meeting_operation_id:id(5),meeting_event_id:id(6),stack_guid:42,stack_count:1,
  supplier_item_count:4,recipient_item_count:0,supplier_money:0,recipient_money:100})).toBeDefined();
 expect(()=>DynamicDeliveryPrepare.parse({meeting_operation_id:id(5),meeting_event_id:id(6),stack_guid:42,stack_count:1,
  supplier_item_count:4,recipient_item_count:0,supplier_money:0,recipient_money:100,price_copper:1})).toThrow();
});

test('dynamic payment is server-controlled, exact and balance bounded',()=>{
 expect(dynamicDeliveryPayment(100,500,1000)).toEqual({price_copper:100,recipient_gold_reserve:900});
 expect(dynamicDeliveryPayment(0,500,1000)).toEqual({price_copper:0,recipient_gold_reserve:1000});
 for(const [price,supplier,recipient] of [[1001,500,1000],[1,2147483647,1000],[-1,500,1000],[1.5,500,1000]] as const)
  expect(()=>dynamicDeliveryPayment(price,supplier,recipient)).toThrow();
});
