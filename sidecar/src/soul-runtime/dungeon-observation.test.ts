import { expect, test } from "bun:test";
import { bindDungeonObservation } from "./dungeon-observation.ts";
import { hydrateNativeQuestTargets } from "./continuous-life-route.ts";
import { SoulLifeEventSchema, offeredLifeAdapters } from "./continuous-life.ts";

const observed = { character_guid: 10, actor_generation: 2, native_generation: 22, dungeon_id: 6, dungeon_map_id: 36,
  level: 20, minimum_level: 15, maximum_level: 25, team_id: 0, talent_points: 11, native_role: "tank",
  level_in_catalog_range: true, native_lock_present: false, idle_for_lfg: true,
  execution_available: false, evidence_source: "native_lfg_readiness" };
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
    process.env.SOUL_JEV_MODE = "off";
    expect((await hydrateNativeQuestTargets(db, event)).payload.dungeon_observation).toBeNull();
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
