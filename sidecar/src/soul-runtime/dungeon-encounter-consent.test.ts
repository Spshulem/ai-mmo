import { expect, spyOn, test } from "bun:test";
import { SoulLifeDecisionSchema, SoulLifeEventSchema, validateDecisionCapabilities } from "./continuous-life.ts";
import { buildDungeonEncounterOffer, dungeonEncounterConstraints, DungeonEncounterObservationSchema,
  DungeonEncounterOfferSchema, validateDungeonEncounterConsentSet, validateDungeonEncounterScope } from "./dungeon-encounter-consent.ts";
import type { DungeonConsent } from "./dungeon-consent.ts";
import { lifeJudgment } from "./judgment.ts";
import { hydrateDungeonEncounterOffer } from "./dungeon-encounter-offer.ts";

function fixture() {
  const nowMs=1_000_000, bootId=crypto.randomUUID();
  const cohort=new Set(Array.from({length:100},(_,i)=>i+1));
  const roles=["tank","healer","damage","damage","damage"];
  const events=roles.map((role,i)=>SoulLifeEventSchema.parse({event_id:crypto.randomUUID(),soul_id:i+1,
    source:{kind:"native",identity:"worldserver.quest",boot_id:bootId},dedupe_key:`fixture-${i}`,
    kind:"quest.snapshot",actor_soul_id:i+1,actor_generation:7+i,occurred_at_ms:nowMs-100,observed_at_ms:nowMs-99,
    audience:"self",authority:"observed",payload_version:1,payload:{dungeon_encounter_observation:{
      instance:{character_guid:101+i,native_generation:22+i,actor_generation:7+i,dungeon_id:6,map_id:36,
        instance_id:44,group_guid:55,actor_phase_mask:1,member_character_guids:[101,102,103,104,105],
        native_role:role,alive:true,in_combat:false,encounter_authority_available:false,
        gameplay_completion_observed:false,evidence_source:"native_dungeon_instance_membership"},
      target:{guid:"f130000284000064",entry:644,phase_mask:1,distance_yards:10+i,alive:true,hostile:true,
        attackable:true,evidence_source:"native_dungeon_hostile_creature"}}}}));
  const candidates=events.map((event,i)=>({event,characterGuid:101+i}));
  const offer=buildDungeonEncounterOffer(events[0]!,candidates,cohort,nowMs)!;
  const approvals: DungeonConsent[]=events.map((event,i)=>{
    const activityId=crypto.randomUUID();
    const origin={...event,payload:{...event.payload,dungeon_encounter_offer:structuredClone(offer),
      available_adapters:["dungeon_encounter"]}};
    const decision=SoulLifeDecisionSchema.parse({decision_id:crypto.randomUUID(),disposition:"commit",
      motivation:{change:"retain",evidence:[event.event_id]},relationships:[],speech:null,
      activity:{activity_id:activityId,adapter:"dungeon_encounter",purpose:"My own finite encounter choice",
        scope:{objective:"This creature only",target_ids:[644],participant_soul_ids:[1,2,3,4,5].filter(n=>n!==i+1),
          item_id:null,quantity:null,max_price_copper:null,constraints:dungeonEncounterConstraints(offer)},
        review_after_ms:5000,expires_after_ms:60000},attention:{routine_event_kinds:[],review_after_ms:5000},
      rationale:"My own independent approval",evidence:[event.event_id]});
    return {soulId:i+1,activityId,activityVersion:1,decision,event:origin,model:"gpt-5.6-luna",state:"approved",
      committedAtMs:nowMs-50,expiresAtMs:nowMs+59000};
  });
  return {nowMs,bootId,cohort,events,candidates,offer,approvals,fresh:structuredClone(events)};
}
const observation=(event:any)=>event.payload.dungeon_encounter_observation;

test("server hydration is gated and reads only the exact mapped online native roster",async()=>{
  const f=fixture(); let calls=0;
  const rows=f.events.map((e,i)=>({soul_id:e.soul_id,character_guid:101+i,event_id:e.event_id,
    source_boot_id:e.source.boot_id,actor_generation:e.actor_generation,occurred_at_ms:e.occurred_at_ms,
    observed_at_ms:e.observed_at_ms,payload_json:JSON.stringify(e.payload)}));
  const db={query:async(sql:string,args:unknown[])=>{
    calls++; expect(sql).toContain("c.online=1"); expect(sql).toContain("r.boot_id=?");
    expect(sql).toContain("p.character_guid IN (?)"); expect(sql).toContain("LIMIT 6");
    expect(args[2]).toEqual([101,102,103,104,105]); expect(args[3]).toHaveLength(100);
    return [rows,[]];
  }} as never;
  const hydrate=(enabled=true,event=f.events[0]!,cohort=f.cohort)=>
    hydrateDungeonEncounterOffer(db,event,101,cohort,enabled,f.nowMs);
  expect(await hydrate(false)).toBeNull();
  expect(await hydrate(true,{...f.events[0]!,actor_generation:999})).toBeNull();
  expect(await hydrate(true,{...f.events[0]!,soul_id:101,actor_soul_id:101})).toBeNull();
  expect(await hydrate(true,f.events[0]!,new Set([1]))).toBeNull(); expect(calls).toBe(0);
  expect(await hydrate()).toEqual(f.offer); expect(calls).toBe(1);
  expect((await hydrate())?.execution_available).toBe(false);
  rows[0]!.occurred_at_ms=f.nowMs; expect(await hydrate()).toBeNull();
});
test("hydration never repairs missing, stale, malformed or contradictory peer reads",async()=>{
  for(const change of ["missing","malformed","stale","target","duplicate","remapped","offline"]) {
    const f=fixture(); const rows=f.events.map((e,i)=>({soul_id:e.soul_id,character_guid:101+i,event_id:e.event_id,
      source_boot_id:e.source.boot_id,actor_generation:e.actor_generation,occurred_at_ms:e.occurred_at_ms,
      observed_at_ms:e.observed_at_ms,payload_json:JSON.stringify(e.payload)}));
    if(change==="missing") rows[2]!.event_id="";
    if(change==="malformed") rows[2]!.payload_json="{";
    if(change==="stale") rows[2]!.occurred_at_ms-=10000;
    if(change==="target") {const p=JSON.parse(rows[2]!.payload_json);p.dungeon_encounter_observation.target.guid="f130000284000065";rows[2]!.payload_json=JSON.stringify(p);}
    if(change==="duplicate") rows[2]=rows[1]!;
    if(change==="remapped") rows[2]!.character_guid=999;
    if(change==="offline") rows.pop();
    const db={query:async()=>[rows,[]]} as never;
    expect(await hydrateDungeonEncounterOffer(db,f.events[0]!,101,f.cohort,true,f.nowMs)).toBeNull();
  }
});

test("exact five owner-native target reads produce stable finite consent suggestions, not permission",()=>{
  const f=fixture(); expect(f.offer.execution_available).toBe(false);
  for(const event of f.events) expect(buildDungeonEncounterOffer(event,f.candidates.slice().reverse(),f.cohort,f.nowMs)?.encounter_id)
    .toBe(f.offer.encounter_id);
  const moved=structuredClone(f.candidates); for(const c of moved) observation(c.event).target.distance_yards+=2;
  expect(buildDungeonEncounterOffer(moved[0]!.event,moved,f.cohort,f.nowMs)?.encounter_id).toBe(f.offer.encounter_id);
  expect(f.offer.expires_at_ms-f.offer.window_start_ms).toBe(120000);
  expect(validateDungeonEncounterConsentSet(f)).toEqual({lockOrder:[1,2,3,4,5],encounterId:f.offer.encounter_id,
    expiresAtMs:f.nowMs+59000,executionAvailable:false});
  expect(validateDungeonEncounterConsentSet({...f,approvals:f.approvals.slice().reverse(),fresh:f.fresh.slice().reverse()}))
    .toEqual(validateDungeonEncounterConsentSet(f));
});
test("uint64 target identity is exact hex and cannot be replaced by an entry or rounded number",()=>{
  const f=fixture(); expect(BigInt('0x'+observation(f.events[0]).target.guid)>BigInt(Number.MAX_SAFE_INTEGER)).toBe(true);
  for(const guid of [644,Number(BigInt('0xf130000284000064')),"0xf130000284000064","F130000284000064","0000000000000000","f13000028400064"])
    expect(DungeonEncounterObservationSchema.safeParse({...observation(f.events[0]),
      target:{...observation(f.events[0]).target,guid}}).success).toBe(false);
});
test("membership and preparation alone cannot supply native target, shared encounter or readiness",()=>{
  for(const patch of [{instance_id:45},{group_guid:56},{actor_phase_mask:2},{member_character_guids:[101,102,103,104,106]},
    {native_generation:0},{actor_generation:999},{character_guid:999},{native_role:"unknown"},{native_role:"tank"},
    {alive:false},{in_combat:true},{encounter_authority_available:true},{gameplay_completion_observed:true}]) {
    const f=fixture(); Object.assign(observation(f.candidates[2]!.event).instance,patch);
    expect(buildDungeonEncounterOffer(f.events[0]!,f.candidates,f.cohort,f.nowMs)).toBeNull();
  }
  for(const patch of [{guid:"f130000284000065"},{entry:645},{phase_mask:2},{distance_yards:61},
    {alive:false},{hostile:false},{attackable:false},{evidence_source:"group_membership"}]) {
    const f=fixture(); Object.assign(observation(f.candidates[2]!.event).target,patch);
    expect(buildDungeonEncounterOffer(f.events[0]!,f.candidates,f.cohort,f.nowMs)).toBeNull();
  }
  const f=fixture(); delete (f.candidates[2]!.event.payload as any).dungeon_encounter_observation;
  expect(buildDungeonEncounterOffer(f.events[0]!,f.candidates,f.cohort,f.nowMs)).toBeNull();
});
test("cross-boot, stale, outside-cohort and ambiguous owner observations cannot create offers",()=>{
  for(const patch of [{source:{kind:"native",identity:"worldserver.quest",boot_id:crypto.randomUUID()}},
    {source:{kind:"system",identity:"worldserver.quest",boot_id:"fixture"}},{audience:"group"},
    {authority:"claimed"},{actor_soul_id:1},{soul_id:101},{observed_at_ms:1_000_001},{occurred_at_ms:990000}]) {
    const f=fixture(); Object.assign(f.candidates[2]!.event,patch);
    expect(buildDungeonEncounterOffer(f.events[0]!,f.candidates,f.cohort,f.nowMs)).toBeNull();
  }
  const f=fixture();
  for(const candidates of [f.candidates.slice(0,4),[...f.candidates,f.candidates[0]!],
    [f.candidates[0]!,f.candidates[0]!,...f.candidates.slice(2)]])
    expect(buildDungeonEncounterOffer(f.events[0]!,candidates,f.cohort,f.nowMs)).toBeNull();
  expect(buildDungeonEncounterOffer(f.events[0]!,f.candidates,new Set([...f.cohort].slice(1)),f.nowMs)).toBeNull();
  expect(buildDungeonEncounterOffer(f.events[0]!,f.candidates,f.cohort,f.offer.expires_at_ms)).toBeNull();
});
test("scope enforces exact target, roster, native instance and nonrenewable approval window",()=>{
  const f=fixture(),a=f.approvals[0]!;
  expect(validateDungeonEncounterScope(a.decision,a.event,f.nowMs)).toEqual(f.offer);
  for(const patch of [{target_ids:[645]},{target_ids:[644,645]},{participant_soul_ids:[2,3,4,4]},
    {participant_soul_ids:[2,3,4,101]},{item_id:1},{quantity:1},{max_price_copper:1},
    {constraints:[`dungeon_run:${f.offer.encounter_id}`]},
    {constraints:[...dungeonEncounterConstraints(f.offer),"loot_permission"]}]) {
    const decision=structuredClone(a.decision); Object.assign(decision.activity!.scope,patch);
    expect(()=>validateDungeonEncounterScope(decision,a.event,f.nowMs)).toThrow();
  }
  const d=structuredClone(a.decision); d.activity!.adapter="dungeon";
  expect(()=>validateDungeonEncounterScope(d,a.event,f.nowMs)).toThrow();
  d.activity!.adapter="dungeon_encounter"; d.activity!.expires_after_ms=120001;
  expect(()=>validateDungeonEncounterScope(d,a.event,f.nowMs)).toThrow();
  const clock=spyOn(Date,"now").mockReturnValue(f.nowMs);
  try {
    expect(()=>validateDecisionCapabilities(a.decision,a.event)).not.toThrow();
    expect(()=>validateDecisionCapabilities(a.decision,{...a.event,payload:{...a.event.payload,available_adapters:[]}})).toThrow();
    expect(()=>validateDecisionCapabilities(a.decision,{...a.event,payload:{...a.event.payload,dungeon_encounter_offer:null}})).toThrow();
  } finally {clock.mockRestore();}
});
test("five independent committed Luna decisions are required; JEV and preparation approvals cannot substitute",()=>{
  for(const patch of [{model:"jev"},{state:"active"},{soulId:101},{activityVersion:0},
    {activityId:crypto.randomUUID()},{committedAtMs:1_000_001},{expiresAtMs:1_000_000},{expiresAtMs:1_121_000}]) {
    const f=fixture(); Object.assign(f.approvals[2]!,patch);
    expect(()=>validateDungeonEncounterConsentSet(f)).toThrow();
  }
  for(const key of ["soulId","activityId","decision_id","event_id"]) {
    const f=fixture(),a=f.approvals[1]!,b=f.approvals[0]!;
    if(key==="decision_id") a.decision.decision_id=b.decision.decision_id;
    else if(key==="event_id") a.event.event_id=b.event.event_id;
    else (a as any)[key]=(b as any)[key];
    expect(()=>validateDungeonEncounterConsentSet(f)).toThrow();
  }
  const f=fixture(); f.approvals[2]!.decision.activity!.adapter="dungeon";
  expect(()=>validateDungeonEncounterConsentSet(f)).toThrow();
  expect(lifeJudgment({event:f.approvals[0]!.event,expected_motivation_version:1,awareness:{
    motivation:{summary:"Fight"},self_assessment_required:false,current_activity:null}} as any,
    crypto.randomUUID(),crypto.randomUUID())).toBeNull();
});
test("fresh own native revalidation permits bounded model latency, not target/session replacement",()=>{
  const f=fixture(); f.nowMs+=6000;
  for(const e of f.fresh) {e.occurred_at_ms=f.nowMs-1; e.observed_at_ms=f.nowMs; observation(e).target.distance_yards+=1;}
  expect(validateDungeonEncounterConsentSet(f).executionAvailable).toBe(false);
  for(const patch of [{instance_id:45},{group_guid:56},{actor_phase_mask:2},{native_generation:99},
    {actor_generation:99},{character_guid:999},{native_role:"tank"},{in_combat:true}]) {
    const changed=structuredClone(f); Object.assign(observation(changed.fresh[2]).instance,patch);
    expect(()=>validateDungeonEncounterConsentSet(changed)).toThrow();
  }
  for(const patch of [{guid:"f130000284000065"},{entry:645},{phase_mask:2},{distance_yards:61},{alive:false}]) {
    const changed=structuredClone(f); Object.assign(observation(changed.fresh[2]).target,patch);
    expect(()=>validateDungeonEncounterConsentSet(changed)).toThrow();
  }
  for(const patch of [{observed_at_ms:f.nowMs+1},{occurred_at_ms:f.nowMs-5001},
    {source:{kind:"native",identity:"worldserver.quest",boot_id:crypto.randomUUID()}}]) {
    const changed=structuredClone(f); Object.assign(changed.fresh[2]!,patch);
    expect(()=>validateDungeonEncounterConsentSet(changed)).toThrow();
  }
});
test("one offer's peer roles/generations must match each independently approving owner",()=>{
  for(const patch of [{native_generation:99},{actor_generation:99}]) {
    const f=fixture(); const offer=structuredClone(f.offer);
    Object.assign(offer.members[2]!.observation.instance,patch);
    expect(DungeonEncounterOfferSchema.safeParse(offer).success).toBe(true);
    f.approvals[0]!.event.payload.dungeon_encounter_offer=offer;
    expect(()=>validateDungeonEncounterConsentSet(f)).toThrow();
  }
});
