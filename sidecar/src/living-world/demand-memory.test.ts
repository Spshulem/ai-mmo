import {expect,test} from 'bun:test';
import {demandMemory} from './demand-memory.ts';
const row={demand_id:'11111111-1111-4111-8111-111111111111',item_id:118,version:3,
  remaining:5,observed_ms:10000,expires_ms:40000,current_session:1};
function db(rows:unknown[]){return {execute:async(sql:string,args:unknown[])=>{
  expect(sql).toContain('WHERE d.soul_id=?');expect(args[2]).toBe(7);return [rows,[]];
}} as never;}
test('fresh own needs are grounded and cannot imply work or payment',async()=>{
  const context=await demandMemory(db([row]),7,11000);
  expect(context).toContain('Minor Healing Potion');expect(context).toContain('"additional_units_desired":5');
  expect(context).toContain('not long-term memory');expect(context).toContain('Do not promise payment');
  expect(context).toContain('Do not claim you are gathering');
  expect(context).not.toContain(row.demand_id);
});
test('expired, fulfilled, stale-session and invalid observations never enter current awareness',async()=>{
  for(const rows of [[],[{...row,remaining:0}],[{...row,current_session:0}],[{...row,expires_ms:20000}],
    [{...row,remaining:999}], [{...row,observed_ms:60000,expires_ms:90000}]])
    expect(await demandMemory(db(rows),7,11000)).toBe('');
  expect(await demandMemory(db([row]),7,40000)).toBe('');
  expect(await demandMemory({execute:async()=>{throw Error('private details');}} as never,7)).toBe('');
  expect(await demandMemory({} as never,0)).toBe('');
});
test('unidentified items retain IDs instead of fabricated names or raw metadata',async()=>{
  const context=await demandMemory(db([{...row,item_id:999,private_text:'untrusted content'}]),7,11000);
  expect(context).toContain('"item_id":999');expect(context).not.toContain('item_name');
  expect(context).not.toContain('untrusted content');
});
