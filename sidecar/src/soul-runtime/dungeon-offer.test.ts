import "../test-env.ts";
import { expect, test } from "bun:test";
import { SoulLifeEventSchema, SoulLifeDecisionSchema, validateDecisionCapabilities } from "./continuous-life.ts";
import { buildDungeonPreparationOffer, hydrateDungeonPreparationOffer, validateDungeonPreparationScope,
  dungeonPreparationOfferingEnabled } from "./dungeon-offer.ts";
import { createContinuousLifeRoute } from "./continuous-life-route.ts";
import { lifeJudgment } from "./judgment.ts";

function fixture() {
  const now=1_000_000, boot=crypto.randomUUID(), cohort=new Set(Array.from({length:100},(_,i)=>i+1));
  const events=["tank","healer","damage","damage","damage"].map((role,i)=>SoulLifeEventSchema.parse({
    event_id:crypto.randomUUID(),soul_id:i+1,source:{kind:"native",identity:"worldserver.quest",boot_id:boot},
    dedupe_key:crypto.randomUUID(),kind:"quest.snapshot",actor_soul_id:i+1,actor_generation:7,
    occurred_at_ms:now-100,observed_at_ms:now-90,audience:"self",authority:"observed",payload_version:1,
    payload:{ dungeon_observation:{character_guid:101+i,native_generation:22+i,actor_generation:7,
      dungeon_id:6,dungeon_map_id:36,level:20,minimum_level:15,maximum_level:25,team_id:0,talent_points:11,
      native_role:role,level_in_catalog_range:true,native_lock_present:false,idle_for_lfg:true,
      execution_available:false,evidence_source:"native_lfg_readiness"} } }));
  const candidates=events.map(event=>({event,characterGuid:Number((event.payload.dungeon_observation as any).character_guid)}));
  const offer=buildDungeonPreparationOffer(events[0]!,candidates,cohort,now)!;
  return {now,boot,cohort,events,candidates,offer};
}
function choice(f:ReturnType<typeof fixture>) {
  const event={...f.events[0]!,payload:{...f.events[0]!.payload,available_adapters:["dungeon"],dungeon_preparation_offer:f.offer}};
  const decision=SoulLifeDecisionSchema.parse({decision_id:crypto.randomUUID(),disposition:"commit",
    motivation:{change:"retain",evidence:[event.event_id]},relationships:[],speech:null,
    activity:{activity_id:crypto.randomUUID(),adapter:"dungeon",purpose:"Independently choose finite preparation",
      scope:{objective:"Prepare for one exact roster",target_ids:[6],participant_soul_ids:[2,3,4,5],
        item_id:null,quantity:null,max_price_copper:null,constraints:[`dungeon_run:${f.offer.run_id}`]},
      review_after_ms:5000,expires_after_ms:10000},attention:{routine_event_kinds:[],review_after_ms:5000},
    rationale:"My own choice, not their approval",evidence:[event.event_id]});
  return {event,decision};
}

test("five self observations share a deterministic finite role roster, never consent or execution",()=>{
  const f=fixture();expect(f.offer.members.map(m=>m.soul_id)).toEqual([1,2,3,4,5]);
  expect(f.offer.execution_available).toBe(false);expect(f.offer.expires_at_ms-f.offer.window_start_ms).toBe(300000);
  for(const event of f.events) expect(buildDungeonPreparationOffer(event,f.candidates.slice().reverse(),f.cohort,f.now)).toEqual(f.offer);
  expect(buildDungeonPreparationOffer(f.events[0]!,f.candidates,f.cohort,f.offer.expires_at_ms)).toBeNull();
  const next=structuredClone(f.candidates);for(const c of next){c.event.occurred_at_ms+=300000;c.event.observed_at_ms+=300000;}
  expect(buildDungeonPreparationOffer(next[0]!.event,next,f.cohort,f.now+300000)?.run_id).not.toBe(f.offer.run_id);
});

test("missing role, changed body, ambiguity, outside cohort and stale/foreign evidence never form a roster",()=>{
  const f=fixture();
  expect(buildDungeonPreparationOffer(f.events[0]!,f.candidates.slice(0,4),f.cohort,f.now)).toBeNull();
  expect(buildDungeonPreparationOffer(f.events[0]!,[...f.candidates,f.candidates[0]!],f.cohort,f.now)).toBeNull();
  expect(buildDungeonPreparationOffer(f.events[0]!,f.candidates,new Set([...f.cohort].slice(1)),f.now)).toBeNull();
  for(const patch of [{native_generation:0},{actor_generation:8},{native_role:"unknown"},{native_role:"tank"},
    {team_id:1},{talent_points:0},{native_lock_present:true},{idle_for_lfg:false},{character_guid:101},{execution_available:true}]){
    const c=structuredClone(f.candidates);Object.assign(c[2]!.event.payload.dungeon_observation as object,patch);
    expect(buildDungeonPreparationOffer(c[0]!.event,c,f.cohort,f.now)).toBeNull();
  }
  for(const patch of [{observed_at_ms:f.now+1},{occurred_at_ms:1},{audience:"public"},{authority:"claimed"},
    {source:{kind:"native",identity:"worldserver.quest",boot_id:crypto.randomUUID()}},{actor_soul_id:1}]){
    const c=structuredClone(f.candidates);Object.assign(c[2]!.event,patch);
    expect(buildDungeonPreparationOffer(c[0]!.event,c,f.cohort,f.now)).toBeNull();
  }
  const c=structuredClone(f.candidates);c[2]!.characterGuid=999;
  expect(buildDungeonPreparationOffer(c[0]!.event,c,f.cohort,f.now)).toBeNull();
});

test("a preparation decision cannot change peers, content, native identity, deadline or grant loot authority",()=>{
  const f=fixture(),{event,decision}=choice(f);
  expect(validateDungeonPreparationScope(decision,event,f.now)).toEqual(f.offer);
  for(const patch of [{target_ids:[7]},{participant_soul_ids:[2,3,4,4]},{participant_soul_ids:[2,3,4,6]},
    {item_id:6948},{quantity:1},{max_price_copper:1},{constraints:[`dungeon_run:${crypto.randomUUID()}`]},
    {constraints:[`dungeon_run:${f.offer.run_id}`,"encounter_permission"]}]){
    const d=structuredClone(decision);Object.assign(d.activity!.scope,patch);
    expect(()=>validateDungeonPreparationScope(d,event,f.now)).toThrow();
  }
  const d=structuredClone(decision);d.activity!.expires_after_ms=300000;
  expect(()=>validateDungeonPreparationScope(d,event,f.now)).toThrow();
  expect(()=>validateDungeonPreparationScope(decision,event,f.offer.expires_at_ms)).toThrow();
  for(const patch of [{actor_generation:8},{audience:"public"},{authority:"claimed"},{source:{...event.source,boot_id:crypto.randomUUID()}}]){
    expect(()=>validateDungeonPreparationScope(decision,{...event,...patch} as any,f.now)).toThrow();
  }
  const current=Date.now(), live={...event,occurred_at_ms:current,observed_at_ms:current,
    payload:{...event.payload,dungeon_preparation_offer:{...f.offer,window_start_ms:current,expires_at_ms:current+300000}}};
  expect(()=>validateDecisionCapabilities(decision,live)).not.toThrow();
  expect(()=>validateDecisionCapabilities(decision,{...live,payload:{...live.payload,dungeon_preparation_offer:null}})).toThrow();
});

test("Luna independently appraises preparation even when existing solo tasks and motivations are available",()=>{
  const f=fixture(),{event}=choice(f);
  expect(lifeJudgment({event,expected_motivation_version:1,awareness:{motivation:{summary:"Travel"},
    self_assessment_required:false,current_activity:null}} as any,crypto.randomUUID(),crypto.randomUUID())).toBeNull();
});

test("disabled offering does not query; enabled hydration uses only bounded persisted online cohort mappings",async()=>{
  const f=fixture();let calls=0;
  const db={query:async(sql:string,args:unknown[])=>{calls++;expect(sql).toContain("LIMIT 100");
    expect(sql).toContain("c.online=1");expect(sql).toContain("a.adapter='dungeon'");
    expect(sql).toContain("latest.observed_at_ms>=?");
    expect(sql).toContain("latest.occurred_at_ms>=?");
    expect(sql).toContain("ORDER BY latest.occurred_at_ms DESC,latest.observed_at_ms DESC,latest.event_id DESC LIMIT 1");
    const start=Math.floor(f.events[0]!.occurred_at_ms/300000)*300000;
    expect(args).toEqual([f.boot,start,start,[...f.cohort]]);
    return [f.candidates.map(c=>({soul_id:c.event.soul_id,character_guid:c.characterGuid,event_id:c.event.event_id,
      source_boot_id:c.event.source.boot_id,actor_generation:c.event.actor_generation,occurred_at_ms:c.event.occurred_at_ms,
      observed_at_ms:c.event.observed_at_ms,payload_json:JSON.stringify(c.event.payload)}))];}} as any;
  expect(await hydrateDungeonPreparationOffer(db,f.events[0]!,101,f.cohort,false,f.now)).toBeNull();expect(calls).toBe(0);
  expect(await hydrateDungeonPreparationOffer(db,f.events[0]!,101,f.cohort,true,f.now)).toEqual(f.offer);
  expect(await hydrateDungeonPreparationOffer(db,f.events[0]!,999,f.cohort,true,f.now)).toBeNull();
});

test("expired or invalid preparation windows do not scan history while draining native observations",async()=>{
  const f=fixture();let calls=0;
  const db={query:async()=>{calls++;return [[]];}} as any;
  const event=f.events[0]!,end=Math.floor(event.occurred_at_ms/300000)*300000+290000;
  for(const [candidate,now,cohort] of [
    [event,end,f.cohort],
    [event,end+3600000,f.cohort],
    [{...event,observed_at_ms:f.now+1},f.now,f.cohort],
    [{...event,source:{...event.source,kind:"model"}},f.now,f.cohort],
    [{...event,authority:"claimed"},f.now,f.cohort],
    [{...event,actor_soul_id:2},f.now,f.cohort],
    [event,f.now,new Set([...f.cohort].slice(1))],
    [event,f.now,new Set([0,...[...f.cohort].slice(1)])],
  ] as const) {
    expect(await hydrateDungeonPreparationOffer(db,candidate as any,101,cohort,true,now)).toBeNull();
  }
  expect(calls).toBe(0);
  // Exact boundary: a still-open finite window performs the same guarded lookup.
  await hydrateDungeonPreparationOffer(db,event,101,f.cohort,true,end-1);
  expect(calls).toBe(1);
});

test("consent-only staging permits fresh offers without enabling execution or widening the cohort",async()=>{
  const f=fixture(),config={mode:"hybrid",samplePercent:0,cohort:[...f.cohort]};
  const flags={AI_MMO_SOUL_DUNGEON_ENABLED:"0",AI_MMO_SOUL_DUNGEON_CONSENT_ENABLED:"1",
    AI_MMO_SOUL_DUNGEON_MOTOR_ENABLED:"0"};
  expect(dungeonPreparationOfferingEnabled(config,flags)).toBe(true);
  expect(dungeonPreparationOfferingEnabled(config,{})).toBe(false);
  expect(dungeonPreparationOfferingEnabled(config,{...flags,AI_MMO_SOUL_DUNGEON_CONSENT_ENABLED:"true"})).toBe(false);
  expect(dungeonPreparationOfferingEnabled(config,{AI_MMO_SOUL_DUNGEON_ENABLED:"1"})).toBe(true);
  for(const change of [{mode:"off"},{mode:"shadow"},{samplePercent:1},{cohort:[...f.cohort].slice(1)},
    {cohort:Array(100).fill(1)},{cohort:[0,...[...f.cohort].slice(1)]}])
    expect(dungeonPreparationOfferingEnabled({...config,...change},flags)).toBe(false);
  const db={query:async()=>[f.candidates.map(c=>({soul_id:c.event.soul_id,character_guid:c.characterGuid,
    event_id:c.event.event_id,source_boot_id:f.boot,actor_generation:c.event.actor_generation,
    occurred_at_ms:c.event.occurred_at_ms,observed_at_ms:c.event.observed_at_ms,payload_json:c.event.payload}))]} as any;
  const offer=await hydrateDungeonPreparationOffer(db,f.events[0]!,101,f.cohort,
    dungeonPreparationOfferingEnabled(config,flags),f.now);
  expect(offer).toEqual(f.offer);expect(offer?.execution_available).toBe(false);
  const {event}=choice(f);
  expect(lifeJudgment({event,expected_motivation_version:1,awareness:{motivation:{summary:"Explore"},
    self_assessment_required:false,current_activity:null}} as any,crypto.randomUUID(),crypto.randomUUID())).toBeNull();
  expect(flags.AI_MMO_SOUL_DUNGEON_ENABLED).toBe("0");
  expect(flags.AI_MMO_SOUL_DUNGEON_MOTOR_ENABLED).toBe("0");
});

test("consent-only HTTP mode cannot claim, dispatch, expose queue candidates or assert currency",async()=>{
  const f=fixture(),settings={AI_MMO_SOUL_DUNGEON_ENABLED:"0",AI_MMO_SOUL_DUNGEON_CONSENT_ENABLED:"1",
    AI_MMO_SOUL_DUNGEON_MOTOR_ENABLED:"0",SOUL_JEV_MODE:"hybrid",SOUL_JEV_SAMPLE_PERCENT:"0",
    SOUL_JEV_COHORT:[...f.cohort].join(",")};
  const old=Object.fromEntries(Object.keys(settings).map(key=>[key,process.env[key]]));let calls=0;
  try{
    Object.assign(process.env,settings);
    const app=createContinuousLifeRoute(()=>{calls++;throw new Error("consent_only_must_not_touch_execution_store");},
      (async()=>{throw new Error("execution_endpoints_must_not_infer")}) as any);
    const post=(path:string,body:unknown)=>app.request(path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
    const claim={boot_id:f.boot,fresh_event_ids:f.events.map(e=>e.event_id)},constraint=`dungeon_run:${f.offer.run_id}`;
    expect(await (await app.request(`/dungeon-preparations/candidates?boot_id=${f.boot}`)).json()).toMatchObject({candidates:[]});
    expect((await post("/dungeon-preparations/claim",claim)).status).toBe(404);
    expect((await post("/dungeon-preparations/native-claim",{boot_id:f.boot,run_constraint:constraint,events:f.events})).status).toBe(404);
    expect((await post("/dungeon-preparations/dispatch",{...claim,run_constraint:constraint})).status).toBe(404);
    expect(await (await post("/dungeon-preparations/current",{boot_id:f.boot,run_id:f.offer.run_id,
      dispatch_id:crypto.randomUUID(),lease_ids:f.events.map(e=>e.event_id)})).json()).toMatchObject({current:false});
    expect(calls).toBe(0);
  }finally{for(const [key,value] of Object.entries(old)){if(value===undefined)delete process.env[key];else process.env[key]=value;}}
});
