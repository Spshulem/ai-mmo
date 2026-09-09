import {expect,test} from "bun:test";
import {ProfessionPreferenceStore,ProfessionPreferenceSchema} from "./profession-preferences.ts";
const uuid="11111111-1111-4111-8111-111111111111";
const input={event_id:uuid,boot_id:uuid,soul_id:7,character_guid:70,generation:2,expected_version:0,observed_ms:10000,preferred_skills:[164]};
function fixture(){
  let state:any=null,event:any=null,learned=true,actorBoot=uuid,writes=0,demands:any[]=[];
  const execute=async(sql:string,args:any[]=[])=>{
    if(sql.includes('FROM soul_item_demand d JOIN'))return [demands,[]];
    if(sql.startsWith('SELECT boot_id'))return [[{boot_id:uuid}],[]];
    if(sql.startsWith('SELECT character_guid'))return [[{character_guid:70}],[]];
    if(sql.includes('SELECT payload_hash'))return [event?.event_id===args[0]?[event]:[],[]];
    if(sql.includes('SELECT * FROM soul_native_actor_session'))return [[{online:1,observed_ms:10000,boot_id:actorBoot,character_guid:70,generation:2}],[]];
    if(sql.startsWith('SELECT skill'))return [learned?[{skill:164}]:[],[]];
    if(sql.startsWith('SELECT version'))return [state?[state]:[],[]];
    if(sql.startsWith('INSERT INTO soul_profession_preference(')){writes++;state={version:args[1],skills_json:args[2],updated_ms:args[3]};return [[],[]];}
    if(sql.startsWith('INSERT INTO soul_profession_preference_event')){writes++;event={event_id:args[0],payload_hash:args[2],resulting_version:args[3]};return [[],[]];}
    throw Error('unexpected query');
  };
  const db={execute,getConnection:async()=>({execute,beginTransaction:async()=>{},commit:async()=>{},rollback:async()=>{},release:()=>{}})};
  return {store:new ProfessionPreferenceStore(db as never,new Set([7]),()=>11000),
    demands:(rows:any[])=>{demands=rows;},
    unknownSkill:()=>{learned=false;},oldBoot:()=>{actorBoot="22222222-2222-4222-8222-222222222222";},writes:()=>writes};
}
test('current demand retains self-shortage semantics and external recipient revisions',async()=>{
  const f=fixture();await f.store.update(input);
  const own={demand_id:uuid,soul_id:7,item_id:2853,version:2,remaining:2,expires_ms:20000};
  const other={...own,demand_id:'22222222-2222-4222-8222-222222222222',soul_id:8,version:3};
  const q={boot_id:uuid,soul_id:7,character_guid:70,generation:2,expected_version:1,
    snapshot:{observed_ms:10000,skills:[{skill_id:164,rank:25}],
      recipes:[{spell_id:2663,skill_id:164,required_rank:1,output:{item_id:2853,count:1},reagents:[{item_id:2840,count:2}]}],
      inventory:[{item_id:2840,count:4},{item_id:2853,count:2}],reserves:[]}};
  f.demands([own]);
  expect(await f.store.planNative(q,true)).toMatchObject({available:true,batches:2,supply_candidates:[],
    demand_revision:{soul_id:7,version:2}});
  f.demands([other]);
  expect(await f.store.planNative(q,true)).toMatchObject({available:false,
    supply_candidates:[{count:2,demand_revision:{soul_id:8,version:3,demand_id:other.demand_id}}]});
  expect(f.writes()).toBe(2);
});
test('preferences round-trip storage and exact retries do not write again',async()=>{
  const f=fixture();expect(await f.store.update(input)).toEqual({version:1,duplicate:false,command_authorized:false});
  expect(await f.store.read(7)).toMatchObject({preferred_skills:[164],version:1,command_authorized:false});
  f.oldBoot();expect(await f.store.update(input)).toMatchObject({duplicate:true,version:1});expect(f.writes()).toBe(2);
  await expect(f.store.update({...input,preferred_skills:[]})).rejects.toThrow('identity reused');
});
test('unknown professions, stale actors, wrong body and version cannot create preferences',async()=>{
  for(const kind of ['skill','boot','body','version','stale','cohort']){
    const f=fixture();if(kind==='skill')f.unknownSkill();if(kind==='boot')f.oldBoot();
    const q={...input,...(kind==='body'?{character_guid:71}:{}),...(kind==='version'?{expected_version:1}:{}),
      ...(kind==='stale'?{observed_ms:999999}:{}),...(kind==='cohort'?{soul_id:8}:{})};
    await expect(f.store.update(q)).rejects.toThrow();expect(f.writes()).toBe(0);
  }
});
test('empty preference permits declining profession work; duplicates and non-profession skills are rejected',async()=>{
  const f=fixture();expect(await f.store.update({...input,preferred_skills:[]})).toMatchObject({version:1});
  for(const values of [[164,164],[164,165,171],[999]])expect(ProfessionPreferenceSchema.safeParse({...input,preferred_skills:values}).success).toBe(false);
});
test('live planning uses stored preferences and preserves an explicit refusal to work',async()=>{
  const f=fixture();
  expect(await f.store.plan(7,{},[])).toMatchObject({available:false,reason:'preference_not_initialized'});
  await f.store.update(input);
  const snapshot={observed_ms:10000,skills:[{skill_id:164,rank:25},{skill_id:165,rank:25}],
    recipes:[164,165].map(skill_id=>({skill_id,spell_id:skill_id,required_rank:1,
      output:{item_id:100,count:1},reagents:[{item_id:200,count:1}]})),inventory:[{item_id:200,count:3}],reserves:[]};
  const demand=[{demand_id:uuid,item_id:100,remaining:2,expires_ms:20000}];
  expect(await f.store.plan(7,snapshot,demand)).toMatchObject({available:true,skill_id:164,preference_version:1,command_authorized:false});
  await f.store.update({...input,event_id:'22222222-2222-4222-8222-222222222222',expected_version:1,preferred_skills:[]});
  expect(await f.store.plan(7,snapshot,demand)).toMatchObject({available:false,reason:'profession_work_declined',preference_version:2});
});
test('native planning binds observations to the current actor and preference revision',async()=>{
  const f=fixture();await f.store.update(input);
  const q={boot_id:uuid,soul_id:7,character_guid:70,generation:2,expected_version:1,
    snapshot:{observed_ms:10000,skills:[{skill_id:164,rank:25}],
      recipes:[{spell_id:2663,skill_id:164,required_rank:1,output:{item_id:2853,count:1},reagents:[{item_id:2840,count:2}]}],
      inventory:[{item_id:2840,count:10}],reserves:[{item_id:2840,count:4}]},
    demand:[{demand_id:uuid,item_id:2853,remaining:2,expires_ms:20000}]};
  expect(await f.store.planNative(q)).toMatchObject({available:true,batches:2,soul_id:7,generation:2,
    preference_version:1,command_authorized:false,completion_certified:false});
  const supplied=await f.store.planNative({...q,snapshot:{...q.snapshot,recipes:[],
    inventory:[{item_id:2853,count:2}],reserves:[]}});
  expect(supplied).toMatchObject({available:false,soul_id:7,boot_id:uuid,generation:2,
    supply_candidates:[{kind:'supply',demand_id:uuid,item_id:2853,count:2,command_authorized:false}]});
  for(const change of [{generation:3},{character_guid:71},{expected_version:0},{soul_id:8}])
    await expect(f.store.planNative({...q,...change})).rejects.toThrow();
  expect(await f.store.planNative({...q,snapshot:{...q.snapshot,observed_ms:100000}})).toMatchObject({available:false,reason:'stale_capabilities'});
  f.oldBoot();await expect(f.store.planNative(q)).rejects.toThrow('stale profession actor');
  // Planning never reserves materials or issues commands.
  expect(f.writes()).toBe(2);
});
