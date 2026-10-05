import {expect,test} from "bun:test";
import {DungeonEncounterReceiptSchema,validateDungeonEncounterTerminal} from "./dungeon-encounter-terminal.ts";
import {SoulLifeEventSchema} from "./continuous-life.ts";
const id=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,"0")}`;
const scope={leaseId:id(1),encounterId:id(2),dispatchId:id(3),characterGuid:101,nativeGeneration:22,
  actorGeneration:0,targetGuid:"f130000284000064",targetEntry:644,issuedAtMs:1000,expiresAtMs:3000};
const receipt=()=>({lease_id:id(1),encounter_id:id(2),dispatch_id:id(3),boot_id:id(4),character_guid:101,
  native_generation:22,actor_generation:0,expires_at_ms:3000,observed_at_ms:2000,phase:"encounter_ended",
  reason:"native_exact_target_defeated",evidence_source:"native_encounter_owner_bridge",gameplay_completion_observed:false,
  defeat:{action_id:id(6),spell_id:0,target_guid:scope.targetGuid,target_entry:644,observed_at_ms:2000,
    evidence_source:"native_unit_kill_action"}});
const event=()=>SoulLifeEventSchema.parse({event_id:id(5),soul_id:1,
  source:{kind:"native",identity:"worldserver.quest",boot_id:id(4)},dedupe_key:"fixture",kind:"dungeon.encounter.ended",
  actor_soul_id:1,actor_generation:0,occurred_at_ms:2000,observed_at_ms:2100,audience:"self",authority:"observed",payload_version:1,
  payload:{execution_lease_id:id(1),reason:"native_exact_target_defeated",dungeon_encounter_receipt:receipt()}});
test("exact finite native target boundary is not dungeon completion or loot",()=>{
  expect(validateDungeonEncounterTerminal(event(),scope).gameplay_completion_observed).toBe(false);
  for(const patch of [{leaseId:id(9)},{encounterId:id(9)},{dispatchId:id(9)},{characterGuid:102},
    {nativeGeneration:23},{actorGeneration:1},{targetGuid:"f130000284000065"},{targetEntry:645},
    {issuedAtMs:2001},{expiresAtMs:3001}])expect(()=>validateDungeonEncounterTerminal(event(),{...scope,...patch})).toThrow();
  for(const patch of [{kind:"dungeon.completed"},{actor_soul_id:2},{actor_generation:1},{audience:"group"},
    {authority:"claimed"},{occurred_at_ms:1999},{source:{kind:"model",identity:"worldserver.quest",boot_id:id(4)}},
    {source:{kind:"native",identity:"worldserver.quest",boot_id:id(9)}}])
    expect(()=>validateDungeonEncounterTerminal({...event(),...patch} as any,scope)).toThrow();
});
test("failure boundaries require native phase reasons; only kills have defeat evidence",()=>{
  for(const patch of [{gameplay_completion_observed:true},{defeat:null},{reason:"native_cancelled"},
    {phase:"completed"},{private_chat:"forbidden"},{defeat:{...receipt().defeat,observed_at_ms:3000}},
    {defeat:{...receipt().defeat,evidence_source:"candidate"}}])
    expect(DungeonEncounterReceiptSchema.safeParse({...receipt(),...patch}).success).toBe(false);
  for(const [phase,reason] of [["denied","native_encounter_admission_denied"],["cancelled","native_cancelled"],
    ["expired","encounter_lease_expired"],["failed","native_encounter_scope_changed"]]){
    const e=event(),r={...receipt(),phase,reason,defeat:undefined,observed_at_ms:phase==="expired"?3000:2000};
    e.kind="dungeon.encounter.failed";e.occurred_at_ms=r.observed_at_ms;e.payload.reason=reason;e.payload.dungeon_encounter_receipt=r;
    expect(validateDungeonEncounterTerminal(e,scope).defeat).toBe(null);
  }
});
test("attributed corpse loot is own scoped observation, never permission or custody",()=>{
  const loot={evidence_source:"native_attributed_corpse_loot",defeat_action_id:id(6),target_guid:scope.targetGuid,
    target_entry:644,observed_at_ms:2050,map_id:36,instance_id:44,group_guid:55,phase_mask:1,target_phase_mask:1,
    loot_method:3,distance_yards:4,native_loot_allowed:true,copper_available:10,actor_in_combat:false,execution_available:false,
    custody_observed:false,inventory_capacity_verified:false,
    items:[{slot:0,item_id:118,count:1,blocked_by_native_distribution:true}]} as const;
  const e=event();e.payload.dungeon_encounter_receipt={...receipt(),loot_observation:loot};
  const exact={...scope,mapId:36,instanceId:44,groupGuid:55,phaseMask:1,targetPhaseMask:1};
  expect(validateDungeonEncounterTerminal(e,exact).loot_observation).toEqual({...loot,items:[...loot.items]});
  for(const patch of [{instanceId:45},{groupGuid:56},{phaseMask:2},{targetPhaseMask:2},{mapId:0}])
    expect(()=>validateDungeonEncounterTerminal(e,{...exact,...patch})).toThrow();
  for(const patch of [{execution_available:true},{custody_observed:true},{inventory_capacity_verified:true},
    {defeat_action_id:id(9)},{target_guid:"f130000284000065"},{observed_at_ms:1999},{observed_at_ms:32001},
    {items:[...loot.items,...loot.items]}])
    expect(DungeonEncounterReceiptSchema.safeParse({...receipt(),loot_observation:{...loot,...patch}}).success).toBe(false);
  expect(DungeonEncounterReceiptSchema.safeParse({...receipt(),phase:"failed",reason:"native_encounter_scope_changed",
    defeat:null,loot_observation:loot}).success).toBe(false);
});
