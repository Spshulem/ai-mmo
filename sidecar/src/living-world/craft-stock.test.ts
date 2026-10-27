import {test,expect} from 'bun:test';
import {reconcileCraftStock} from './craft-stock.ts';
const id='11111111-1111-4111-8111-111111111111';
const identity={operation_id:id,commitment_id:id,boot_id:id,soul_id:1,character_guid:10,generation:1,expected_version:1,spell_id:2331,skill_id:171};
const i={...identity,issued_ms:1000,expires_ms:20000,demand_id:id,demand_version:1,
 inputs:[{item_id:765,count:5,reserve:5}],output:{item_id:2455,count:1}};
const r={...identity,format:'native-craft-production-v1',observed_ms:1500,attempted:true,cast_succeeded:true,
 inputs:[{item_id:765,before:42,after:37}],output:{item_id:2455,before:0,after:1},skill_before:25,skill_after:25};
const stock=[{guid:100,item_id:765,count:37,owner_guid:10},{guid:101,item_id:2455,count:1,owner_guid:10}];
test('saved stock corroborates a cast without certifying persistence or delivery',()=>{
 expect(reconcileCraftStock(i,r,1600,stock)).toMatchObject({saved_stock_status:'matches_receipt',completion_certified:false});
 expect(reconcileCraftStock(i,r,1600,[{...stock[0],count:42}]).saved_stock_status).toBe('differs_from_receipt');
 expect(reconcileCraftStock(i,r,1600,[]).saved_stock_status).toBe('differs_from_receipt');
 expect(reconcileCraftStock(i,r,1600,[{...stock[0],count:20},{...stock[0],guid:102,count:17},stock[1]!]).saved_stock_status).toBe('matches_receipt');
});
test('reject changed custody, duplicate rows, invalid counts and unauthenticatable receipts',()=>{
 for(const change of [{owner_guid:11},{count:0},{count:-1},{count:1.5},{count:100001},{guid:0},{item_id:999}])
  expect(()=>reconcileCraftStock(i,r,1600,[{...stock[0],...change}])).toThrow();
 expect(()=>reconcileCraftStock(i,r,1600,[...stock,stock[0]!])).toThrow();
 expect(()=>reconcileCraftStock(i,{...r,cast_succeeded:false},1600,stock)).toThrow();
 expect(()=>reconcileCraftStock(i,r,20000,stock)).toThrow();
});
