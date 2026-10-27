import {test,expect} from 'bun:test';
import {validateTradeConsent} from './native-material-trade-authority.ts';
const uuid='11111111-1111-4111-8111-111111111111';
const terms={kind:'material_trade',supplier_soul_id:1,recipient_soul_id:2,demand_id:uuid,demand_version:1,
 item_id:2589,stack_guid:100,count:5,price_copper:20,supplier_reserve:2,recipient_gold_reserve:100} as const;
const offer={kind:'material_trade_offer',event_id:uuid,commitment_id:uuid,decision:'trade',role:'supplier',
 boot_id:uuid,soul_id:1,character_guid:10,generation:1,observed_ms:10000,terms,
 own_item_count:7,own_money:100,offered_stack_count:5,peer_character_guid:20,peer_generation:1,
 peer_nearby:true,can_trade:true,attempted:false} as const;
const buyer={...offer,role:'recipient',soul_id:2,character_guid:20,peer_character_guid:10,
 own_item_count:1,own_money:120,offered_stack_count:0} as const;
test('consent is role-specific and spends only available stock or money',()=>{
 expect(validateTradeConsent(offer,10000)).toEqual(offer);
 expect(validateTradeConsent(buyer,10000)).toEqual(buyer);
 for(const patch of [{own_item_count:6},{offered_stack_count:4},{offered_stack_count:6},
  {own_money:2147483640},{soul_id:2},{peer_character_guid:10},{attempted:true},
  {peer_nearby:false},{can_trade:false}])expect(()=>validateTradeConsent({...offer,...patch},10000)).toThrow();
 for(const patch of [{own_money:119},{offered_stack_count:1},{soul_id:1}])
  expect(()=>validateTradeConsent({...buyer,...patch},10000)).toThrow();
});
test('consent rejects future or stale observations and invalid clocks',()=>{
 for(const now of [9999,15001,NaN,Infinity,10000.5])expect(()=>validateTradeConsent(offer,now)).toThrow();
 expect(validateTradeConsent(offer,15000)).toEqual(offer);
});
test('a gift still protects personal reserves and requires distinct actors',()=>{
 const gift={...terms,price_copper:0};
 expect(validateTradeConsent({...buyer,terms:gift,own_money:100},10000).terms.price_copper).toBe(0);
 expect(()=>validateTradeConsent({...buyer,terms:gift,own_money:99},10000)).toThrow();
 expect(()=>validateTradeConsent({...offer,terms:{...gift,recipient_soul_id:1}},10000)).toThrow();
});
