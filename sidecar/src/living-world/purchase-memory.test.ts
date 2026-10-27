import {expect,test} from 'bun:test';
import type {Pool} from 'mysql2/promise';
import {payloadHash} from './actions.ts';
import {purchaseMemory} from './purchase-memory.ts';
const id='11111111-1111-4111-8111-111111111111';
const source='22222222-2222-4222-8222-222222222222';
function fixture(){
  const identity={operation_id:id,commitment_id:id,boot_id:id,expected_version:1,soul_id:7,
    character_guid:70,generation:1,vendor_guid:100,vendor_slot:0,spell_id:2331,item_id:3371};
  const intent={...identity,issued_ms:10000,expires_ms:20000,quoted_cost:100,max_cost:100,
    reserve_gold:50,buy_count:1,owned_before:0,needed_count:1};
  const receipt={...identity,format:'native-reagent-purchase-v1',observed_ms:11000,attempted:true,
    quoted_cost:100,buy_count:1,owned_before:0,owned_after:1,money_before:200,money_after:100};
  const proposal={commitment_id:id,source_event_id:source,participants:[7],deadline_ms:20000,
    terms:{kind:'reagent_purchase',spell_id:2331,item_id:3371,buy_count:1,needed_count:1,max_cost:100,reserve_gold:50}};
  const settlement={kind:'reagent_purchase_settlement',receipt};
  const dispatch={kind:'reagent_purchase_dispatch',intent};
  const native={kind:'reagent_purchase_result',event_id:id,receipt};
  return {commitment_id:id,proposal_json:proposal,proposal_hash:payloadHash(proposal),state:'fulfilled',version:3,
    soul_id:7,accepted:1,settlement_id:source,settlement_json:settlement,settlement_hash:payloadHash(settlement),
    settlement_state:'fulfilled',settlement_version:3,settled_ms:11001,dispatch_id:id,dispatch_json:dispatch,
    dispatch_hash:payloadHash(dispatch),dispatch_state:'indeterminate',dispatch_version:2,
    native_id:id,native_soul_id:7,native_ms:11000,native_json:native,native_hash:payloadHash(native)};
}
function db(rows:unknown[]){return {execute:async(sql:string,args:number[])=>{
  expect(sql).toContain('p.soul_id=? AND p.accepted=TRUE');
  expect(sql).toContain('w.actor_soul_id=p.soul_id');expect(sql).toContain('LIMIT 3');expect(args).toEqual([7]);
  return [rows];
}} as unknown as Pick<Pool,'execute'>;}
test('historical own purchase survives a later session without becoming current activity',async()=>{
  const result=await purchaseMemory(db([fixture()]),7,86400000);
  expect(result).toContain('"received_count":1');expect(result).toContain('"spent_copper":100');
  expect(result).toContain('1970-01-01T00:00:11.000Z');expect(result).toContain('not another player');
  expect(result).toContain('do not establish current inventory');expect(result).not.toContain(id);
});
test('database JSON strings produce the same historical projection',async()=>{
  const row=fixture();
  const encoded={...row,proposal_json:JSON.stringify(row.proposal_json),dispatch_json:JSON.stringify(row.dispatch_json),
    settlement_json:JSON.stringify(row.settlement_json),native_json:JSON.stringify(row.native_json)};
  expect(await purchaseMemory(db([encoded]),7,86400000)).toBe(await purchaseMemory(db([row]),7,86400000));
});
test('wrong actor, state, version, date and missing consent cannot become recall',async()=>{
  for(const change of [{soul_id:8},{native_soul_id:8},{accepted:0},{state:'indeterminate'},
    {settlement_state:'indeterminate'},{dispatch_state:'accepted'},{version:4},{settlement_version:4},
    {dispatch_version:3},{settled_ms:9999},{settled_ms:20000},{settled_ms:90000000},
    {native_ms:10000},{native_id:source},{dispatch_id:source}])
    expect(await purchaseMemory(db([{...fixture(),...change}]),7,86400000)).toBe('');
});
test('all four durable payloads require matching hashes',async()=>{
  for(const key of ['proposal_hash','settlement_hash','dispatch_hash','native_hash'])
    expect(await purchaseMemory(db([{...fixture(),[key]:'wrong'}]),7,86400000)).toBe('');
});
test('matching hashes alone cannot certify payment or native receipt identity',async()=>{
  for(const change of [{money_after:200},{owned_after:0},{attempted:false},{soul_id:8},{generation:2}]){
    const row=fixture();Object.assign(row.settlement_json.receipt,change);
    row.settlement_hash=payloadHash(row.settlement_json);row.native_hash=payloadHash(row.native_json);
    expect(await purchaseMemory(db([row]),7,86400000)).toBe('');
  }
  const row=fixture();row.proposal_json.terms.max_cost=200;row.proposal_hash=payloadHash(row.proposal_json);
  expect(await purchaseMemory(db([row]),7,86400000)).toBe('');
});
test('native evidence must match the settlement and decoding is bounded',async()=>{
  const row=fixture();row.native_json={...row.native_json,receipt:{...row.native_json.receipt,vendor_guid:999}};
  row.native_hash=payloadHash(row.native_json);
  expect(await purchaseMemory(db([row]),7,86400000)).toBe('');
  const result=await purchaseMemory(db([fixture(),fixture(),fixture(),fixture()]),7,86400000);
  expect(result.match(/"received_count"/g)).toHaveLength(1);
});
test('missing, invalid and unavailable optional history never blocks delivery',async()=>{
  expect(await purchaseMemory(db([]),7)).toBe('');
  expect(await purchaseMemory({} as Pick<Pool,'execute'>,0)).toBe('');
  expect(await purchaseMemory({execute:async()=>{throw Error('database offline');}} as unknown as Pick<Pool,'execute'>,7)).toBe('');
  expect(await purchaseMemory(db([{...fixture(),native_json:'not JSON'}]),7)).toBe('');
});
