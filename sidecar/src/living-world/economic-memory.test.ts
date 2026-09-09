import {test,expect} from 'bun:test';
import {economicMemory} from './economic-memory.ts';
import {payloadHash} from './actions.ts';
const id='11111111-1111-4111-8111-111111111111';
function fixture(craft=false){
 const identity={operation_id:id,commitment_id:id,boot_id:id,expected_version:2};
 const supplier={soul_id:7,character_guid:70,generation:1},recipient={soul_id:8,character_guid:80,generation:1};
 const terms=craft?{kind:'craft_production',spell_id:999,skill_id:197,demand_id:id,demand_version:1,
  inputs:[{item_id:33470,count:5,reserve:0}],output:{item_id:41510,count:1}}:
  {kind:'material_trade',supplier_soul_id:7,recipient_soul_id:8,demand_id:id,demand_version:1,
   item_id:41510,stack_guid:42,count:1,price_copper:20,supplier_reserve:0,recipient_gold_reserve:0};
 const {kind,...craftFields}=terms;
 const intent={...identity,issued_ms:1000,expires_ms:20000,...(craft?{...supplier,...craftFields}:{supplier,recipient,terms})};
 const receipt={...identity,observed_ms:1500,attempted:true,...(craft?{...supplier,spell_id:999,skill_id:197,
  format:'native-craft-production-v1',cast_succeeded:true,inputs:[{item_id:33470,before:5,after:0}],
  output:{item_id:41510,before:0,after:1},skill_before:400,skill_after:400}:
  {format:'native-material-trade-v1',supplier,recipient,item_id:41510,stack_guid:42,count:1,
   native_trade_completed:true,persistence:'committed',supplier_inventory:{before:1,after:0},recipient_inventory:{before:0,after:1},
   supplier_money:{before:0,after:20},recipient_money:{before:20,after:0}})};
 const proposal={commitment_id:id,source_event_id:id,participants:craft?[7]:[7,8],deadline_ms:20000,terms};
 const prefix=craft?'craft_production':'material_trade';
 const dispatch={kind:prefix+'_dispatch',intent},settlement={kind:prefix+'_settlement',receipt},native={kind:prefix+'_result',event_id:id,receipt};
 return {commitment_id:id,state:'fulfilled',version:4,soul_id:7,accepted:1,proposal_json:proposal,proposal_hash:payloadHash(proposal),
  economy_json:settlement,economy_hash:payloadHash(settlement),economy_state:'fulfilled',economy_version:4,settled_ms:1501,
  dispatch_id:id,dispatch_json:dispatch,dispatch_hash:payloadHash(dispatch),dispatch_state:'indeterminate',dispatch_version:3,
  native_id:id,native_soul_id:7,native_ms:1500,native_json:native,native_hash:payloadHash(native)};
}
function db(rows:unknown[],soul=7){return {execute:async(sql:string,args:number[])=>{
 expect(sql).toContain('p.soul_id=? AND p.accepted=TRUE');expect(sql).toContain('LIMIT 3');expect(args).toEqual([soul]);return [rows,[]];
}} as any;}
test('a supplier recalls its unresolved delivery obligation without a new travel promise',async()=>{
 const row=fixture(true),intent=row.dispatch_json.intent as any;
 const obligation={craft_operation_id:id,craft_intent_hash:payloadHash(intent),craft_commitment_id:id,craft_demand_id:id,
  craft_demand_version:1,craft_item_id:41510,craft_output_count:1,craft_delivery_state:'produced',delivery_operation_id:null,delivered_ms:null};
 const text=await economicMemory(db([{...row,...obligation}]),7,86400000);
 expect(text).toContain('"delivery_obligation":"awaiting_delivery"');
 expect(text).toContain('not a current travel order');
 expect(text).not.toContain(id);
 const other=await economicMemory(db([{...row,...obligation,soul_id:8}],8),8,86400000);
 expect(other).toBe('');
});
test('own historical production and both sides of a settled trade survive a later session',async()=>{
 expect(await economicMemory(db([fixture(true)]),7,86400000)).toContain('"action":"produced"');
 const supplied=await economicMemory(db([fixture()]),7,86400000);
 expect(supplied).toContain('"action":"supplied"');expect(supplied).toContain('"payment_copper":20');
 expect(supplied).toContain('do not prove current stock');
 const received=await economicMemory(db([{...fixture(),soul_id:8}],8),8,86400000);
 expect(received).toContain('"action":"received"');
 for(const value of [id,'character_guid','generation','supplier_money'])expect(supplied).not.toContain(value);
});
test('cross-soul, pending, uncorroborated or changed historical records are not recalled',async()=>{
 for(const change of [{soul_id:8},{accepted:0},{native_soul_id:8},{native_ms:1499},{dispatch_id:'bad'},
  {native_id:'bad'},{native_hash:'bad'},{proposal_hash:'bad'},{state:'indeterminate'},
  {settled_ms:1000},{settled_ms:20000},{settled_ms:90000000},{economy_hash:'bad'},{dispatch_hash:'bad'}])
  expect(await economicMemory(db([{...fixture(),...change}]),7,86400000)).toBe('');
 const row=fixture();row.native_json={...row.native_json,event_id:'22222222-2222-4222-8222-222222222222'};
 row.native_hash=payloadHash(row.native_json);expect(await economicMemory(db([row]),7,86400000)).toBe('');
 expect(await economicMemory(db([{...fixture(true),soul_id:8}],8),8,86400000)).toBe('');
});
test('recall is bounded, deduplicated, optional and private-channel only',async()=>{
 const text=await economicMemory(db([fixture(),fixture(),fixture(),fixture()]),7,86400000);
 expect(text.match(/"action"/g)).toHaveLength(1);
 expect(await economicMemory(db([]),7)).toBe('');
 expect(await economicMemory({execute:async()=>{throw Error('private');}} as any,7)).toBe('');
 const source=await Bun.file(new URL('../routes/playerbot.ts',import.meta.url)).text();
 const call=source.indexOf('economicMemory(db,soul.id)');
 expect(call).toBeGreaterThan(source.indexOf("if (req.channel === 'whisper'"));
});
