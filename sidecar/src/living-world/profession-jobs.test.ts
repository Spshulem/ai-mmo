import {expect,test} from "bun:test";
import {planProfessionJob} from "./profession-jobs.ts";
const demand=[{demand_id:"11111111-1111-4111-8111-111111111111",item_id:100,remaining:9,expires_ms:50000}];
const base=()=>({observed_ms:10000,skills:[{skill_id:164,rank:25}],
  recipes:[{spell_id:200,skill_id:164,required_rank:20,output:{item_id:100,count:2},reagents:[{item_id:300,count:3}]}],
  inventory:[{item_id:300,count:20}],reserves:[{item_id:300,count:11}]});
test('existing output creates bounded supply work without a recipe or transfer authority',()=>{
  const s=base();s.recipes=[];s.inventory.push({item_id:100,count:7});s.reserves.push({item_id:100,count:2});
  expect(planProfessionJob(s,demand,[164],11000)).toMatchObject({available:false,
    supply_candidates:[{kind:'supply',demand_id:demand[0]!.demand_id,item_id:100,count:5,
      valid_until_ms:40000,command_authorized:false,completion_certified:false}]});
});
test('supply planning never allocates the same stock twice and is input-order independent',()=>{
  const s=base();s.inventory.push({item_id:100,count:7});
  const first={...demand[0]!,remaining:5,expires_ms:20000};
  const second={...demand[0]!,demand_id:'22222222-2222-4222-8222-222222222222',remaining:5};
  const a=planProfessionJob(s,[second,first],[],11000);
  const b=planProfessionJob(s,[first,second],[],11000);
  expect('supply_candidates' in a && a.supply_candidates).toEqual('supply_candidates' in b && b.supply_candidates);
  expect(a).toMatchObject({supply_candidates:[{demand_id:first.demand_id,count:5},{demand_id:second.demand_id,count:2}]});
});
test('self replenishment, expired demand, stale stock and reserves cannot authorize supply',()=>{
  const s=base();s.inventory.push({item_id:100,count:7});
  expect(planProfessionJob(s,[{...demand[0]!,inventory_already_credited:true}],[],11000)).toMatchObject({supply_candidates:[]});
  expect(planProfessionJob(s,[{...demand[0]!,expires_ms:11000}],[],11000)).toMatchObject({supply_candidates:[]});
  expect(planProfessionJob(s,demand,[],41000)).not.toHaveProperty('supply_candidates');
  s.reserves.push({item_id:100,count:8});
  expect(planProfessionJob(s,demand,[],11000)).toMatchObject({supply_candidates:[]});
});
test('large shortages produce native-sized offers and leave stock for other recipients',()=>{
  const s=base();s.recipes=[];s.inventory.push({item_id:100,count:65});s.reserves.push({item_id:100,count:20});
  const needs=Array.from({length:3},(_,i)=>({...demand[0]!,remaining:100,
    demand_id:`${i+1}1111111-1111-4111-8111-111111111111`,expires_ms:50000+i}));
  const original=structuredClone(needs);
  const result=planProfessionJob(s,needs,[],11000);
  expect(result).toMatchObject({supply_candidates:[{count:20},{count:20},{count:5}]});
  expect(needs).toEqual(original); // Planning cannot settle or mutate demand.
  expect(result.command_authorized).toBe(false);
  // After an actual twenty-unit inventory loss, a fresh plan still protects
  // reserves and offers only what remains. This is not a delivery receipt.
  s.inventory[1]!.count-=20;
  expect(planProfessionJob(s,needs,[],11000)).toMatchObject({supply_candidates:[{count:20},{count:5}]});
});
test("plans only known, skill-supported crafts within reserves and real demand",()=>{
  const job=planProfessionJob(base(),demand,[164],11000);
  expect(job).toMatchObject({available:true,kind:"craft",batches:3,consumes:[{item_id:300,count:9}],
    expected_output:{item_id:100,count:6},command_authorized:false,completion_certified:false,valid_until_ms:40000});
});
test('existing free output reduces production without claiming delivery',()=>{
  const s=base();s.inventory.push({item_id:100,count:5});
  expect(planProfessionJob(s,demand,[164],11000)).toMatchObject({available:true,batches:2,
    consumes:[{item_id:300,count:6}],expected_output:{item_id:100,count:4},
    command_authorized:false,completion_certified:false});
  s.inventory[1]!.count=18;
  expect(planProfessionJob(s,demand,[164],11000)).toMatchObject({available:false,command_authorized:false,
    blocked_by:[{reason:'existing_output_available',available_count:9}]});
  s.recipes=[];
  expect(planProfessionJob(s,demand,[164],11000)).toMatchObject({available:false,
    blocked_by:[{reason:'existing_output_available',available_count:9}]});
});
test('protected output cannot cover demand and residual demand cannot overproduce',()=>{
  const s=base();s.inventory.push({item_id:100,count:9});s.reserves.push({item_id:100,count:8});
  expect(planProfessionJob(s,demand,[164],11000)).toMatchObject({available:true,batches:3});
  s.reserves[1]!.count=1;
  expect(planProfessionJob(s,demand,[164],11000)).toMatchObject({available:false,
    blocked_by:[{reason:'native_batch_exceeds_demand'}]});
  s.reserves[1]!.count=20;
  expect(planProfessionJob(s,demand,[164],11000)).toMatchObject({available:true,batches:3});
});
test('self-replenishment does not deduct the same inventory twice',()=>{
  const s=base();s.inventory.push({item_id:100,count:9});
  expect(planProfessionJob(s,[{...demand[0]!,remaining:4,inventory_already_credited:true}],[164],11000))
    .toMatchObject({available:true,batches:2,expected_output:{item_id:100,count:4}});
});
test("unknown recipe, insufficient skill, protected materials and absent demand produce no job",()=>{
  for(const mutate of [(s:ReturnType<typeof base>)=>{s.recipes=[];},(s:ReturnType<typeof base>)=>{s.skills[0]!.rank=1;},
    (s:ReturnType<typeof base>)=>{s.reserves[0]!.count=20;},(s:ReturnType<typeof base>)=>{s.inventory=[];}]){
    const s=base();mutate(s);expect(planProfessionJob(s,demand,[164],11000).available).toBe(false);
  }
  for(const d of [[],[{...demand[0]!,remaining:1}],[{...demand[0]!,expires_ms:11000}]])
    expect(planProfessionJob(base(),d,[164],11000).available).toBe(false);
});
test("stale or ambiguous native evidence cannot fund jobs",()=>{
  expect(planProfessionJob(base(),demand,[],41000).available).toBe(false);
  expect(planProfessionJob(base(),demand,[],4000).available).toBe(false);
  const s=base();s.inventory.push({...s.inventory[0]!});expect(()=>planProfessionJob(s,demand,[],11000)).toThrow();
  const t=base();t.recipes[0]!.reagents.push({...t.recipes[0]!.reagents[0]!});expect(()=>planProfessionJob(t,demand,[],11000)).toThrow();
});
test("personal skill preference changes choices without granting a new skill",()=>{
  const s=base();s.skills.push({skill_id:165,rank:25});s.recipes.push({...s.recipes[0]!,spell_id:201,skill_id:165});
  expect(planProfessionJob(s,demand,[165],11000)).toMatchObject({spell_id:201});
  expect(planProfessionJob(s,demand,[164],11000)).toMatchObject({spell_id:200});
  expect(planProfessionJob(s,demand,[999],11000)).toMatchObject({spell_id:200});
});
test('blocked work identifies bounded native prerequisites without fabricating training or stock',()=>{
  const s=base();s.recipes=[];
  expect(planProfessionJob(s,demand,[164],11000)).toMatchObject({available:false,command_authorized:false,
    blocked_by:[{demand_id:demand[0]!.demand_id,item_id:100,reason:'recipe_not_observed'}]});
  const low=base();low.skills[0]!.rank=1;
  expect(planProfessionJob(low,demand,[164],11000)).toMatchObject({blocked_by:[{
    reason:'insufficient_observed_skill',skill_id:164,required_rank:20}]});
  const reserved=base();reserved.reserves[0]!.count=19;
  expect(planProfessionJob(reserved,demand,[164],11000)).toMatchObject({blocked_by:[{
    reason:'missing_materials',spell_id:200,materials:[{item_id:300,count:2}]}]});
  expect(planProfessionJob(base(),[{...demand[0]!,remaining:1}],[164],11000)).toMatchObject({
    blocked_by:[{reason:'native_batch_exceeds_demand'}]});
  expect(planProfessionJob(base(),[{...demand[0]!,expires_ms:11000}],[164],11000)).toMatchObject({blocked_by:[]});
});
