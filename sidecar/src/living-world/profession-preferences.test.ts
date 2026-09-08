import {expect,test} from "bun:test";
import {ProfessionPreferenceStore,ProfessionPreferenceSchema} from "./profession-preferences.ts";
const uuid="11111111-1111-4111-8111-111111111111";
const input={event_id:uuid,boot_id:uuid,soul_id:7,character_guid:70,generation:2,expected_version:0,observed_ms:10000,preferred_skills:[164]};
function fixture(){
  let state:any=null,event:any=null,learned=true,actorBoot=uuid,writes=0;
  const execute=async(sql:string,args:any[]=[])=>{
    if(sql.startsWith('SELECT boot_id'))return [[{boot_id:uuid}],[]];
    if(sql.startsWith('SELECT character_guid'))return [[{character_guid:70}],[]];
    if(sql.includes('SELECT payload_hash'))return [event?[event]:[],[]];
    if(sql.includes('SELECT * FROM soul_native_actor_session'))return [[{online:1,observed_ms:10000,boot_id:actorBoot,character_guid:70,generation:2}],[]];
    if(sql.startsWith('SELECT skill'))return [learned?[{skill:164}]:[],[]];
    if(sql.startsWith('SELECT version'))return [state?[state]:[],[]];
    if(sql.startsWith('INSERT INTO soul_profession_preference(')){writes++;state={version:args[1],skills_json:args[2],updated_ms:args[3]};return [[],[]];}
    if(sql.startsWith('INSERT INTO soul_profession_preference_event')){writes++;event={payload_hash:args[2],resulting_version:args[3]};return [[],[]];}
    throw Error('unexpected query');
  };
  const db={execute,getConnection:async()=>({execute,beginTransaction:async()=>{},commit:async()=>{},rollback:async()=>{},release:()=>{}})};
  return {store:new ProfessionPreferenceStore(db as never,new Set([7]),()=>11000),
    unknownSkill:()=>{learned=false;},oldBoot:()=>{actorBoot="22222222-2222-4222-8222-222222222222";},writes:()=>writes};
}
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
