import { expect, test } from "bun:test";
import { bindDungeonObservation,bindDungeonInstanceObservation } from "./dungeon-observation.ts";
import { hydrateNativeQuestTargets } from "./continuous-life-route.ts";
import { SoulLifeEventSchema, offeredLifeAdapters } from "./continuous-life.ts";

const observed = { character_guid: 10, actor_generation: 2, native_generation: 22, dungeon_id: 6, dungeon_map_id: 36,
  level: 20, minimum_level: 15, maximum_level: 25, team_id: 0, talent_points: 11, native_role: "tank",
  level_in_catalog_range: true, native_lock_present: false, idle_for_lfg: true,
  execution_available: false, evidence_source: "native_lfg_readiness" };
const instance:NonNullable<ReturnType<typeof bindDungeonInstanceObservation>>={character_guid:10,actor_generation:2,native_generation:22,dungeon_id:6,map_id:36,
  instance_id:44,group_guid:55,actor_phase_mask:1,member_character_guids:[10,11,12,13,14],native_role:"tank",
  alive:true,in_combat:false,encounter_authority_available:false,gameplay_completion_observed:false,
  evidence_source:"native_dungeon_instance_membership"};
test("own instance membership binds exact identity and canonical roster, never completion or permission",()=>{
  expect(bindDungeonInstanceObservation(instance,10,2,22,44)).toEqual(instance);
  for(const change of [{character_guid:11},{actor_generation:3},{native_generation:23},{instance_id:45},
    {map_id:33},{dungeon_id:7},{group_guid:0},{actor_phase_mask:0},
    {member_character_guids:[10,11,12,13,13]},{member_character_guids:[11,12,13,14,15]},
    {member_character_guids:[10,12,11,13,14]},{member_character_guids:[10,11,12,13]},
    {encounter_authority_available:true},{gameplay_completion_observed:true},{boss_killed:true}])
    expect(bindDungeonInstanceObservation({...instance,...change},10,2,22,44)).toBeNull();
});
test("native dungeon observations remain bound to the exact body and generation", () => {
  expect(bindDungeonObservation(observed, 10, 2)?.native_role).toBe("tank");
  expect(bindDungeonObservation(observed, 11, 2)).toBeNull();
  expect(bindDungeonObservation(observed, 10, 3)).toBeNull();
  expect(bindDungeonObservation({ ...observed, native_generation: 23 }, 10, 2)?.native_generation).toBe(23);
  expect(bindDungeonObservation({ ...observed, actor_generation: 3 }, 10, 2)).toBeNull();
});
test("hydration admits readiness only for the fixed cohort and never offers dungeon execution", async () => {
  const prior = { mode: process.env.SOUL_JEV_MODE, cohort: process.env.SOUL_JEV_COHORT };
  try {
    process.env.SOUL_JEV_MODE = "hybrid";
    process.env.SOUL_JEV_COHORT = Array.from({ length: 100 }, (_, i) => String(i + 1)).join(",");
    const db = { execute: async (sql: string) => [sql.includes("SELECT p.soul_id")
      ? [{ character_guid: 10, character_level: 20, character_class: 1, character_race: 1,
        character_map: 0, character_zone: 1 }] : [], []] } as never;
    const event = SoulLifeEventSchema.parse({ event_id: "00000000-0000-4000-8000-000000000001",
      soul_id: 1, actor_soul_id: 1, actor_generation: 2, source: { kind: "native", identity: "worldserver.quest", boot_id: "boot-test" },
      dedupe_key: "fixture", kind: "quest.snapshot", occurred_at_ms: 100, observed_at_ms: 100,
      audience: "self", authority: "observed", payload_version: 1,
      payload: { dungeon_observation: observed, available_adapters: ["dungeon"] } });
    const hydrated = await hydrateNativeQuestTargets(db, event);
    expect(hydrated.payload.dungeon_observation).toEqual(observed);
    expect(offeredLifeAdapters(hydrated)).not.toContain("dungeon");
    expect((await hydrateNativeQuestTargets(db, { ...event, soul_id: 101, actor_soul_id: 101 })).payload.dungeon_observation).toBeNull();
    expect((await hydrateNativeQuestTargets(db, { ...event, actor_generation: 3 })).payload.dungeon_observation).toBeNull();
    const inside={...event,payload:{...event.payload,dungeon_instance_observation:instance,
      recovery:{map_id:36,instance_id:44,generation:2,native_generation:22,home_map_id:0,
        in_dungeon:true,grouped:true,can_return_home:false,at_home:false}}};
    expect((await hydrateNativeQuestTargets(db,inside)).payload.dungeon_instance_observation).toEqual(instance);
    expect(offeredLifeAdapters(await hydrateNativeQuestTargets(db,inside))).not.toContain("dungeon");
    const encounter={...inside,payload:{...inside.payload,dungeon_encounter_offer:{spoofed:true},
      available_adapters:["dungeon_encounter"],dungeon_encounter_observation:{instance,
        target:{guid:"f130000284000064",entry:644,phase_mask:1,distance_yards:12,
          alive:true,hostile:true,attackable:true,evidence_source:"native_dungeon_hostile_creature"}}}};
    const grounded=await hydrateNativeQuestTargets(db,encounter);
    expect(grounded.payload.dungeon_encounter_observation).toEqual(encounter.payload.dungeon_encounter_observation);
    expect(grounded.payload.dungeon_encounter_offer).toBeNull();
    expect(offeredLifeAdapters(grounded)).not.toContain("dungeon_encounter");
    for(const change of [{soul_id:101,actor_soul_id:101},{actor_generation:3}])
      expect((await hydrateNativeQuestTargets(db,{...encounter,...change})).payload.dungeon_encounter_observation).toBeNull();
    for(const change of [{native_generation:23},{instance_id:45},{map_id:33},{grouped:false},{in_dungeon:false}])
      expect((await hydrateNativeQuestTargets(db,{...encounter,payload:{...encounter.payload,
        recovery:{...inside.payload.recovery,...change}}})).payload.dungeon_encounter_observation).toBeNull();
    expect((await hydrateNativeQuestTargets(db,{...inside,soul_id:101,actor_soul_id:101})).payload.dungeon_instance_observation).toBeNull();
    expect((await hydrateNativeQuestTargets(db,{...inside,payload:{...inside.payload,
      recovery:{...inside.payload.recovery,instance_id:45}}})).payload.dungeon_instance_observation).toBeNull();
    process.env.SOUL_JEV_MODE = "off";
    expect((await hydrateNativeQuestTargets(db, event)).payload.dungeon_observation).toBeNull();
    expect((await hydrateNativeQuestTargets(db, inside)).payload.dungeon_instance_observation).toBeNull();
    expect((await hydrateNativeQuestTargets(db, encounter)).payload.dungeon_encounter_observation).toBeNull();
  } finally {
    for (const [key, value] of [["SOUL_JEV_MODE", prior.mode], ["SOUL_JEV_COHORT", prior.cohort]]) {
      if (value == null) delete process.env[key!]; else process.env[key!] = value;
    }
  }
});
test("readiness cannot grant queue permission, change content or fabricate level eligibility", () => {
  for (const changed of [{ execution_available: true }, { dungeon_id: 7 }, { dungeon_map_id: 33 },
    { level: 80 }, { native_role: "leader" }, { minimum_level: 30 }, { queue: true }]) {
    expect(bindDungeonObservation({ ...observed, ...changed }, 10, 2)).toBeNull();
  }
  expect(bindDungeonObservation({ ...observed, native_lock_present: true, idle_for_lfg: false }, 10, 2)).not.toBeNull();
  expect(bindDungeonObservation({ ...observed, talent_points: 0, native_role: "unknown" }, 10, 2)).not.toBeNull();
});
