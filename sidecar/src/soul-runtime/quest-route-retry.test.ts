import "../test-env.ts";
import { expect, test } from "bun:test";
import { QUEST_ROUTE_RETRY_MS, deferUnavailableQuestRoutes, unchangedUnavailableRoute } from "./quest-route-retry.ts";
import { hydrateNativeQuestTargets } from "./continuous-life-route.ts";
import { validateDecisionCapabilities, type SoulLifeEvent } from "./continuous-life.ts";
const now=1_800_000_000_000;
const location={map:1,zone:141,x:10,y:20,z:30,source:"persisted_character_position"};
const quest={id:45,stage:"objectives_incomplete",progress:[{kind:"item",slot:1,current:0,required:1}],
  objective_route_hint:null,minimum_reward_poi_distance_yards:null};
const row=()=>({target_id:45,state:"failed",reason:"native_lease_retired",retirement:"objective_poi_unavailable",
  issued_at_ms:now-10_000,expires_at_ms:now+290_000,terminal_at_ms:now-1000,clear_at_ms:now-1500,
  quests:[quest],location});
const event=():SoulLifeEvent=>({event_id:crypto.randomUUID(),soul_id:7,actor_soul_id:7,actor_generation:1,
  source:{kind:"native",identity:"worldserver.quest",boot_id:"boot-1"},kind:"quest.snapshot",
  audience:"self",authority:"observed",dedupe_key:crypto.randomUUID(),payload_version:1,
  occurred_at_ms:now,observed_at_ms:now,payload:{eligible_target_ids:[45],eligible_quests:[quest],
    character_location:location,available_adapters:["quest","gather"]}});

test("native route failures are deferred only with unchanged position and quest facts",()=>{
  for(const reason of ["objective_poi_unavailable","objective_spawn_unavailable","reward_poi_unavailable"])
    expect(unchangedUnavailableRoute({...row(),retirement:reason},quest,location,now)).toBe(true);
  for(const change of [{stage:"ready_for_turn_in"},{progress:[{kind:"item",slot:1,current:1,required:1}]},
    {objective_route_hint:{nearest_known_spawn_yards:50}},{minimum_reward_poi_distance_yards:10}])
    expect(unchangedUnavailableRoute(row(),{...quest,...change},location,now)).toBe(false);
  for(const change of [{map:0},{zone:142},{x:35},{z:55}])
    expect(unchangedUnavailableRoute(row(),quest,{...location,...change},now)).toBe(false);
  expect(unchangedUnavailableRoute(row(),quest,{...location,x:34},now)).toBe(true);
  expect(unchangedUnavailableRoute(row(),quest,location,now-1000+QUEST_ROUTE_RETRY_MS)).toBe(false);
});

test("expiry, unknown progress, old position and invalid temporal evidence never blacklist quests",()=>{
  for(const change of [{state:"expired"},{state:"completed"},{reason:"lease_expired"},{retirement:"native_ineligible"},
    {terminal_at_ms:now+1},{clear_at_ms:now+300_000},{clear_at_ms:null},{issued_at_ms:undefined},
    {location:{map:1,zone:141,source:"persisted_character_position"}},{quests:"invalid"},
    {quests:[{...quest,progress:null}]},{target_id:46}])
    expect(unchangedUnavailableRoute({...row(),...change},quest,location,now)).toBe(false);
});

test("nine failed quests cannot rotate out of a six-attempt memory; other choices and facts survive",async()=>{
  const e=event();
  const quests=Array.from({length:9},(_,i)=>({...quest,id:45+i}));
  const acquisition={...quest,id:99,stage:"available_to_accept"};
  e.payload.eligible_quests=[...quests,acquisition];e.payload.eligible_target_ids=[...quests.map(q=>q.id),99];
  const db={execute:async(sql:string,args:unknown[])=>{
    expect(sql).toContain("PARTITION BY target_id");expect(sql).toContain("l.ordinal=1 LIMIT 20");
    expect(sql).toContain("e.actor_generation=l.actor_generation");
    expect(sql).toContain("'$.activity_version')=l.activity_version");
    expect(args.slice(0,4)).toEqual([7,101,"boot-1",1]);expect(args.slice(5)).toEqual(quests.map(q=>q.id));
    return [quests.map(q=>({...row(),target_id:q.id,quests:[q]})),[]];
  }} as never;
  const result=await deferUnavailableQuestRoutes(db,e,101,now);
  expect(result.payload.eligible_target_ids).toEqual([99]);
  expect(result.payload.available_adapters).toEqual(["quest","gather"]);
  expect(result.payload.eligible_quests).toEqual(e.payload.eligible_quests);
  expect(result.payload.quest_route_deferrals).toHaveLength(9);
  expect(e.payload.eligible_target_ids).toHaveLength(10);
});

test("withdrawing failed eligibility prevents both typed and Luna commits without removing other adapters",async()=>{
  const e=await deferUnavailableQuestRoutes({execute:async()=>[[row()],[]]} as never,event(),101,now);
  expect(e.payload.available_adapters).toEqual(["gather"]);
  expect(e.payload.eligible_target_ids).toEqual([]);
  expect(()=>validateDecisionCapabilities({disposition:"commit",activity:{adapter:"quest",scope:{target_ids:[45]}}} as never,e))
    .toThrow("activity_adapter_not_offered");
});

test("hydration applies the negative capability to native outcomes as well as snapshots",async()=>{
  const clock=Date.now(),e=event();e.kind="quest.execution.failed";
  const failed={...row(),issued_at_ms:clock-10_000,expires_at_ms:clock+290_000,terminal_at_ms:clock-1000,clear_at_ms:clock-1500};
  const db={execute:async(sql:string)=>{
    if(sql.includes("SELECT p.soul_id"))return [[{character_guid:101,character_map:1,character_zone:141,
      position_x:10,position_y:20,position_z:30}],[]];
    if(sql.includes("SELECT q.*"))return [[{quest:45,status:3,itemcount1:0,RequiredItemCount1:1}],[]];
    expect(sql).toContain("PARTITION BY target_id");return [[failed],[]];
  }} as never;
  const result=await hydrateNativeQuestTargets(db,e);
  expect(result.payload.eligible_target_ids).toEqual([]);
  expect(result.payload.eligible_quests).toHaveLength(1);
  expect(result.payload.quest_route_deferrals).toHaveLength(1);
});

test("old payloads and nonnative events add no queries or synthetic evidence",async()=>{
  const db={execute:async()=>{throw Error("unexpected query");}} as never;
  for(const e of [{...event(),source:{kind:"human" as const,identity:"human",boot_id:"boot"}},
    {...event(),payload:{...event().payload,character_location:{map:1,zone:141}}}])
    expect(await deferUnavailableQuestRoutes(db,e,101,now)).toBe(e);
});
