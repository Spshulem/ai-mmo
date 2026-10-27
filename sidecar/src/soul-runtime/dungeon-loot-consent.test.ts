import {expect,spyOn,test} from "bun:test";
import {SoulLifeDecisionSchema,SoulLifeEventSchema,validateDecisionCapabilities} from "./continuous-life.ts";
import {buildDungeonLootOffers,DungeonLootOfferSchema,dungeonLootConstraints,
  validateDungeonLootConsent,validateDungeonLootScope} from "./dungeon-loot-consent.ts";
import {lifeJudgment} from "./judgment.ts";
import {ContinuousLifeStore} from "./continuous-life-store.ts";
import {validateFreshDungeonLootRead} from "./dungeon-loot-store.ts";
import {hydrateDungeonLootOffer} from "./dungeon-loot-offer.ts";
const id=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,"0")}`;
function fixture(){
  const event=SoulLifeEventSchema.parse({event_id:id(5),soul_id:1,
    source:{kind:"native",identity:"worldserver.quest",boot_id:id(4)},dedupe_key:"fixture",kind:"dungeon.encounter.ended",
    actor_soul_id:1,actor_generation:0,occurred_at_ms:2000,observed_at_ms:2100,audience:"self",authority:"observed",payload_version:1,
    payload:{execution_lease_id:id(1),reason:"native_exact_target_defeated",dungeon_encounter_receipt:{
      lease_id:id(1),encounter_id:id(2),dispatch_id:id(3),boot_id:id(4),character_guid:101,native_generation:22,
      actor_generation:0,expires_at_ms:3000,observed_at_ms:2000,phase:"encounter_ended",reason:"native_exact_target_defeated",
      evidence_source:"native_encounter_owner_bridge",gameplay_completion_observed:false,
      defeat:{action_id:id(6),spell_id:0,target_guid:"f130000284000064",target_entry:644,observed_at_ms:2000,
        evidence_source:"native_unit_kill_action"},loot_observation:{evidence_source:"native_attributed_corpse_loot",
        defeat_action_id:id(6),target_guid:"f130000284000064",target_entry:644,observed_at_ms:2050,
        map_id:36,instance_id:44,group_guid:55,phase_mask:1,target_phase_mask:1,loot_method:3,distance_yards:4,
        native_loot_allowed:true,copper_available:10,actor_in_combat:false,execution_available:false,
        custody_observed:false,inventory_capacity_verified:false,
        items:[{slot:0,item_id:118,count:2,blocked_by_native_distribution:false},
          {slot:1,item_id:119,count:1,blocked_by_native_distribution:true}]}}}});
  const input={event,characterGuid:101,nativeGeneration:22,bootId:id(4),cohort:new Set(Array.from({length:100},(_,i)=>i+1)),nowMs:2200};
  const offer=buildDungeonLootOffers(input)[0]!;
  event.payload.dungeon_loot_offer=offer;event.payload.available_adapters=["dungeon_loot"];
  const decision=SoulLifeDecisionSchema.parse({decision_id:id(7),disposition:"commit",
    motivation:{change:"retain",evidence:[event.event_id]},relationships:[],speech:null,
    activity:{activity_id:id(8),adapter:"dungeon_loot",purpose:"My independent choice of this ordinary item",
      scope:{objective:"Loot this slot only",target_ids:[644],participant_soul_ids:[],item_id:118,quantity:2,
        max_price_copper:null,constraints:dungeonLootConstraints(offer)},review_after_ms:5000,expires_after_ms:10000},
    attention:{routine_event_kinds:[],review_after_ms:5000},rationale:"Choose independently after the defeat",evidence:[event.event_id]});
  const consent={...input,decision,model:"gpt-5.6-luna",state:"approved",activityId:id(8),activityVersion:1,
    committedAtMs:2200,expiresAtMs:12200,actorGeneration:0};
  return {input,offer,decision,consent,event};
}
const receipt=(f:ReturnType<typeof fixture>)=>f.event.payload.dungeon_encounter_receipt as any;
function freshFixture(){
  const f=fixture(),source=structuredClone(f.event),r=receipt(f);
  // Original defeat is immutable, old and still in combat. A later genuine
  // own read is the only evidence of current slot/rights/readiness.
  (source.payload.dungeon_encounter_receipt as any).loot_observation.actor_in_combat=true;
  const origin={event:source,member_character_guids:[101,102,103,104,105],map_id:36 as const,
    instance_id:44,group_guid:55,phase_mask:1,target_phase_mask:1};
  const event=SoulLifeEventSchema.parse({...f.event,event_id:id(11),dedupe_key:"fresh-own-loot",kind:"quest.snapshot",
    occurred_at_ms:8000,observed_at_ms:8050,payload:{dungeon_loot_origin:origin,dungeon_loot_read:{
      character_guid:101,native_generation:22,actor_generation:0,encounter_id:id(2),dispatch_id:id(3),
      defeat_lease_id:id(1),defeat_action_id:id(6),defeat_observed_at_ms:2000,member_character_guids:origin.member_character_guids,
      loot_observation:{...r.loot_observation,observed_at_ms:8000}}}});
  const input={...f.input,event,nowMs:8100},offer=buildDungeonLootOffers(input)[0]!;
  event.payload.dungeon_loot_offer=offer;event.payload.available_adapters=["dungeon_loot"];
  const decision=structuredClone(f.decision);decision.evidence=[event.event_id];decision.motivation.evidence=[event.event_id];
  decision.activity!.scope.constraints=dungeonLootConstraints(offer);
  return {...f,input,event,offer,origin,decision,consent:{...f.consent,event,decision,committedAtMs:8100,expiresAtMs:18100,nowMs:8100}};
}
test("fresh post-combat snapshot joins immutable original defeat without renewing its window",()=>{
  const f=freshFixture();expect(f.offer).toBeDefined();expect(f.offer.source_event_id).toBe(f.origin.event.event_id);
  expect(f.offer.observed_at_ms).toBe(8000);expect(f.offer.defeat_observed_at_ms).toBe(2000);
  expect(f.offer.expires_at_ms).toBe(32000);
  expect(validateDungeonLootConsent(f.consent).executionAvailable).toBe(false);
  expect((f.origin.event.payload.dungeon_encounter_receipt as any).loot_observation.actor_in_combat).toBe(true);
  expect(buildDungeonLootOffers({...f.input,event:f.origin.event})).toEqual([]);
  const noOldRead=structuredClone(f.event);delete ((noOldRead.payload.dungeon_loot_origin as any).event.payload.dungeon_encounter_receipt as any).loot_observation;
  expect(buildDungeonLootOffers({...f.input,event:noOldRead})).toEqual([f.offer]);
  expect(buildDungeonLootOffers({...f.input,nowMs:22001})).toEqual([]);
  expect(lifeJudgment({event:f.event,expected_motivation_version:1,awareness:{motivation:{summary:"My goal"},
    self_assessment_required:false,current_activity:null}} as any,id(7),id(8))).toBeNull();
});
test("fresh offers reject changed original attribution, current epoch, slot, roster, instance and deadline",()=>{
  const f=freshFixture();
  for(const change of [
    (e:any)=>{e.payload.dungeon_loot_origin.event.soul_id=2;},
    (e:any)=>{e.payload.dungeon_loot_origin.event.source.boot_id=id(99);},
    (e:any)=>{e.payload.dungeon_loot_origin.event.payload.dungeon_encounter_receipt.defeat.action_id=id(99);},
    (e:any)=>{e.payload.dungeon_loot_origin.instance_id=99;},
    (e:any)=>{e.payload.dungeon_loot_origin.member_character_guids=[101,102,103,104,106];},
    (e:any)=>{e.payload.dungeon_loot_read.native_generation=23;},
    (e:any)=>{e.payload.dungeon_loot_read.defeat_observed_at_ms=8000;},
    (e:any)=>{e.payload.dungeon_loot_read.loot_observation.actor_in_combat=true;},
    (e:any)=>{e.payload.dungeon_loot_read.loot_observation.items=[];},
    (e:any)=>{e.payload.dungeon_loot_read.loot_observation.distance_yards=5.01;},
    (e:any)=>{e.source.kind="model";},
  ]){const e=structuredClone(f.event);change(e);expect(buildDungeonLootOffers({...f.input,event:e})).toEqual([]);}
});
test("disabled/outside-cohort fresh loot offering never queries or trusts caller provenance",async()=>{
  const f=freshFixture();let calls=0;const db={query:async()=>{calls++;throw new Error("unexpected query");}} as never;
  expect(await hydrateDungeonLootOffer(db,f.event,101,f.input.cohort,false,8100)).toBeNull();
  expect(await hydrateDungeonLootOffer(db,{...f.event,soul_id:101,actor_soul_id:101},101,f.input.cohort,true,8100)).toBeNull();
  expect(await hydrateDungeonLootOffer(db,f.event,999,f.input.cohort,true,8100)).toBeNull();expect(calls).toBe(0);
});
test("own ordinary slot choices are deterministic, finite and neither loot nor peer permission",()=>{
  const f=fixture();expect(buildDungeonLootOffers(f.input)).toEqual([f.offer]);
  expect(f.offer.target_guid).toBe("f130000284000064");expect(f.offer.expires_at_ms).toBe(32000);
  expect(f.offer.execution_available).toBe(false);expect(f.offer.custody_observed).toBe(false);
  expect(f.offer.inventory_capacity_verified).toBe(false);
  expect(validateDungeonLootConsent(f.consent)).toEqual({offer:f.offer,expiresAtMs:12200,executionAvailable:false});
  expect(validateDungeonLootConsent({...f.consent,committedAtMs:18000,nowMs:18001,expiresAtMs:28000}))
    .toEqual({offer:f.offer,expiresAtMs:28000,executionAvailable:false});
  receipt(f).loot_observation.copper_available=900;
  expect(buildDungeonLootOffers(f.input)).toEqual([f.offer]); // No implicit currency consent.
});
test("native stock rights and distribution cannot be replaced by kill, combat or shared approval",()=>{
  for(const patch of [{native_loot_allowed:false},{actor_in_combat:true},{items:[]},
    {items:[{slot:0,item_id:118,count:2,blocked_by_native_distribution:true}]},
    {execution_available:true},{custody_observed:true},{inventory_capacity_verified:true},
    {defeat_action_id:id(9)},{target_guid:"f130000284000065"},{observed_at_ms:1999}]){
    const f=fixture();Object.assign(receipt(f).loot_observation,patch);
    expect(buildDungeonLootOffers(f.input)).toEqual([]);
  }
  for(const patch of [{defeat:null},{phase:"failed"},{character_guid:102},{native_generation:23},
    {actor_generation:1},{boot_id:id(9)},{observed_at_ms:2001}]){
    const f=fixture();Object.assign(receipt(f),patch);expect(buildDungeonLootOffers(f.input)).toEqual([]);
  }
});
test("outside cohort, missing enrollment, stale, cross-boot and peer-originated events produce no choice",()=>{
  for(const patch of [{kind:"quest.snapshot"},{actor_soul_id:2},{actor_generation:1},{audience:"group"},
    {authority:"claimed"},{soul_id:101},{observed_at_ms:2201},
    {source:{kind:"model",identity:"worldserver.quest",boot_id:id(4)}}]){
    const f=fixture();Object.assign(f.event,patch);expect(buildDungeonLootOffers(f.input)).toEqual([]);
  }
  const f=fixture();for(const patch of [{cohort:new Set([1])},{bootId:id(9)},{characterGuid:102},
    {nativeGeneration:23},{nowMs:7051},{nowMs:22001},{nowMs:32000},{nowMs:NaN}])
    expect(buildDungeonLootOffers({...f.input,...patch})).toEqual([]);
  // Enrollment is actual soul identity, not a hardcoded 1..100 set.
  f.event.soul_id=1001;f.event.actor_soul_id=1001;
  expect(buildDungeonLootOffers({...f.input,cohort:new Set(Array.from({length:100},(_,i)=>1001+i))})).toHaveLength(1);
});
test("exact slot/item/count scope rejects borrowed encounter/queue or blanket looting consent",()=>{
  const f=fixture();expect(validateDungeonLootScope(f.decision,f.event,2200)).toEqual(f.offer);
  for(const patch of [{target_ids:[645]},{target_ids:[644,645]},{participant_soul_ids:[2]},
    {item_id:119},{quantity:1},{max_price_copper:10},{constraints:[]},
    {constraints:[...dungeonLootConstraints(f.offer),"loot_all"]}]){
    const d=structuredClone(f.decision);Object.assign(d.activity!.scope,patch);
    expect(()=>validateDungeonLootScope(d,f.event,2200)).toThrow();
  }
  for(const adapter of ["dungeon","dungeon_encounter"] as const){
    const d=structuredClone(f.decision);d.activity!.adapter=adapter;
    expect(()=>validateDungeonLootScope(d,f.event,2200)).toThrow();
  }
  for(const patch of [{slot:1},{quantity:1},{item_id:119},{target_guid:"f130000284000065"},
    {character_guid:102},{native_generation:23},{source_event_id:id(9)},{offer_id:id(9)},
    {expires_at_ms:32001},{execution_available:true},{inventory_capacity_verified:true}]){
    const changed=structuredClone(f.event);changed.payload.dungeon_loot_offer={...f.offer,...patch};
    expect(()=>validateDungeonLootScope(f.decision,changed,2200)).toThrow();
  }
});
test("finite independent Luna approval cannot be renewed, continue or delegated to JEV",()=>{
  const f=fixture();for(const patch of [{model:"jev"},{model:"unknown"},{state:"active"},{activityId:id(9)},
    {activityVersion:0},{committedAtMs:2201},{expiresAtMs:2200},{expiresAtMs:12201},
    {actorGeneration:1},{nativeGeneration:23},{characterGuid:102},{bootId:id(9)},
    {nowMs:32000},{nowMs:NaN},{cohort:new Set([1])}])
    expect(()=>validateDungeonLootConsent({...f.consent,...patch})).toThrow();
  const d=structuredClone(f.decision);d.disposition="continue";
  expect(()=>validateDungeonLootConsent({...f.consent,decision:d})).toThrow();
  d.disposition="commit";d.evidence=[id(9)];
  expect(()=>validateDungeonLootConsent({...f.consent,decision:d})).toThrow();
  for(const patch of [{expires_at_ms:32001},{defeat_observed_at_ms:2001},
    {target_guid:Number(BigInt("0xf130000284000064"))}])
    expect(DungeonLootOfferSchema.safeParse({...f.offer,...patch}).success).toBe(false);
});
test("capability gate requires offered exact choice and leaves JEV out of independent consent",()=>{
  const f=fixture(),clock=spyOn(Date,"now").mockReturnValue(2200);
  try{
    expect(()=>validateDecisionCapabilities(f.decision,f.event)).not.toThrow();
    expect(()=>validateDecisionCapabilities(f.decision,{...f.event,payload:{...f.event.payload,available_adapters:[]}})).toThrow();
    const e={...f.event,kind:"quest.snapshot"};
    expect(lifeJudgment({event:e,expected_motivation_version:1,awareness:{motivation:{summary:"Loot"},
      self_assessment_required:false,current_activity:null}} as any,id(7),id(8))).toBeNull();
  }finally{clock.mockRestore();}
});
test("the real commit boundary rejects non-Luna loot decisions before any transaction",async()=>{
  const f=fixture(),clock=spyOn(Date,"now").mockReturnValue(2200);
  let connections=0;
  const store=new ContinuousLifeStore({getConnection:async()=>{connections++;throw new Error("fixture_transaction_boundary");}} as never);
  const claim={inbox_id:1,claim_token:id(9),expected_state_version:1,expected_motivation_version:1,event:f.event};
  try{
    for(const model of [undefined,"jev", "gpt-5.6-sol"])
      await expect(store.commit(claim,f.decision,{model})).rejects.toThrow("dungeon_loot_requires_independent_luna");
    expect(connections).toBe(0);
    await expect(store.commit(claim,f.decision,{model:"gpt-5.6-luna"})).rejects.toThrow("fixture_transaction_boundary");
    expect(connections).toBe(1); // Consent validation only, never a DB/native success claim.
  }finally{clock.mockRestore();}
});
test("fresh loot admission binds exact actor, native slot/distribution, roster and finite window",()=>{
  const f=fixture(),o=f.offer,roster=[101,102,103,104,105];
  const read={character_guid:101,native_generation:22,actor_generation:0,encounter_id:o.encounter_id,
    dispatch_id:o.dispatch_id,defeat_lease_id:o.defeat_lease_id,defeat_action_id:o.defeat_action_id,
    defeat_observed_at_ms:o.defeat_observed_at_ms,member_character_guids:roster,
    loot_observation:{...receipt(f).loot_observation,observed_at_ms:2200}};
  const event={...f.event,kind:"quest.snapshot",occurred_at_ms:2200,observed_at_ms:2200,payload:{dungeon_loot_read:read}};
  expect(validateFreshDungeonLootRead(event,o,roster,2201)).toEqual(read);
  for(const patch of [{character_guid:102},{native_generation:23},{actor_generation:1},{defeat_action_id:id(9)},
    {encounter_id:id(9)},{dispatch_id:id(9)},{defeat_lease_id:id(9)},{defeat_observed_at_ms:2001},
    {member_character_guids:[101,102,103,104,106]}])
    expect(()=>validateFreshDungeonLootRead({...event,payload:{dungeon_loot_read:{...read,...patch}}},o,roster,2201)).toThrow();
  for(const patch of [{native_loot_allowed:false},{actor_in_combat:true},{distance_yards:5.01},{loot_method:2},
    {instance_id:45},{group_guid:56},{phase_mask:2},{target_phase_mask:2},{target_guid:"f130000284000065"},
    {items:[]},{items:[{slot:0,item_id:118,count:1,blocked_by_native_distribution:false}]},
    {items:[{slot:0,item_id:118,count:2,blocked_by_native_distribution:true}]},{observed_at_ms:2199}])
    expect(()=>validateFreshDungeonLootRead({...event,payload:{dungeon_loot_read:{...read,
      loot_observation:{...read.loot_observation,...patch}}}},o,roster,2201)).toThrow();
  for(const patch of [{source:{kind:"model",identity:"worldserver.quest",boot_id:id(4)}},{actor_soul_id:2},
    {actor_generation:1},{kind:"dungeon.encounter.ended"},{audience:"group"},{authority:"claimed"}])
    expect(()=>validateFreshDungeonLootRead({...event,...patch} as any,o,roster,2201)).toThrow();
  for(const now of [2199,7201,32000,NaN])expect(()=>validateFreshDungeonLootRead(event,o,roster,now)).toThrow();
});
