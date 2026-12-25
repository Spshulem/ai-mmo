import { expect, test } from "bun:test";
import { acquisitionTarget, nearbyQuestHints, nearbyKillRouteHints, killRouteHint, pendingKillEntries } from "./quest-opportunities.ts";
import { hydrateNativeQuestTargets } from "./continuous-life-route.ts";

test("nearby discovery is bounded and separates native permission from hints", async () => {
  const db = { execute: async (sql: string, params: unknown[]) => {
    expect(sql).toContain("reward.quest IS NULL");
    expect(sql).toContain("<=6400");
    expect(sql).toContain("LIMIT 400");
    expect(params).toEqual([7, 8]);
    return [[{ soul_id: 7, quest: 45 }, { soul_id: 8, quest: 46 }, { soul_id: 7, quest: -1 }], []];
  } } as never;
  expect(await nearbyQuestHints(db, [{ soul_id: 7, character_guid: 1 }, { soul_id: 8, character_guid: 2 }]))
    .toEqual([{ soul_id: 7, character_guid: 1, quest_hints: [45] }, { soul_id: 8, character_guid: 2, quest_hints: [46] }]);
  expect(acquisitionTarget({ acquire_quest_ids: [45] }, 45)).toBe(false);
  expect(acquisitionTarget({ eligible_quests: [{ id: 45, stage: "available_to_accept", progress_source: "native_eligibility_observation" }] }, 45)).toBe(true);
  expect(acquisitionTarget({ eligible_quests: [{ id: 45, stage: "objectives_incomplete", progress_source: "persisted_quest_log" }] }, 45)).toBe(false);
  expect(acquisitionTarget(null, 45)).toBe(false);
});

test("new quests require native observations plus current body and nearby starter", async () => {
  const event = { event_id: "00000000-0000-4000-8000-000000000001", soul_id: 7,
    source: { kind: "native" as const, identity: "worldserver.quest", boot_id: "boot-1" },
    kind: "quest.snapshot", actor_soul_id: 7, actor_generation: 1, dedupe_key: "snapshot",
    occurred_at_ms: 1, observed_at_ms: 1, audience: "self" as const, authority: "observed" as const,
    payload_version: 1, payload: { acquire_quest_ids: [45, 46, "47"] } };
  let nearby = true;
  const db = { execute: async (sql: string, args: unknown[]) => {
    if (sql.includes("SELECT q.*")) return [[], []];
    if (sql.includes("SELECT p.soul_id")) return [[{ soul_id: 7, character_guid: 1 }], []];
    if (sql.includes("creature_queststarter")) return [nearby ? [{ soul_id: 7, quest: 45 }] : [], []];
    expect(args).toEqual([45]);
    return [[{ quest: 45, status: 0, title: "A new adventure", objectives: "Defeat creatures", quest_level: 5 }], []];
  } } as never;
  const hydrated = await hydrateNativeQuestTargets(db, event);
  expect(hydrated.payload.eligible_target_ids).toEqual([45]);
  expect(acquisitionTarget(hydrated.payload, 45)).toBe(true);
  nearby = false;
  expect((await hydrateNativeQuestTargets(db, event)).payload.eligible_target_ids).toEqual([]);
  expect((await hydrateNativeQuestTargets(db, { ...event, kind: "quest.completed" })).payload.eligible_target_ids).toEqual([]);
});

test("unfinished kill route hints are bounded and do not claim path or execution authority", async () => {
  const held = { status: 3, RequiredNpcOrGo1: 123, RequiredNpcOrGoCount1: 4, mobcount1: 1,
    RequiredNpcOrGo2: 124, RequiredNpcOrGoCount2: 2, mobcount2: 2,
    RequiredNpcOrGo3: -125, RequiredNpcOrGoCount3: 1, mobcount3: 0 };
  expect(pendingKillEntries(held)).toEqual([123]);
  expect(pendingKillEntries({ ...held, status: 1 })).toEqual([]);
  const db = { execute: async (sql: string, args: unknown[]) => {
    expect(sql).toContain("npc.map=c.map"); expect(sql).toContain("<=2250000");
    expect(sql).toContain("LIMIT 80"); expect(args).toEqual([101, 123]);
    return [[{ entry: 123, distance_yards: 75.3 }, { entry: 124, distance_yards: 1 },
      { entry: 123, distance_yards: 1501 }, { entry: 123, distance_yards: null }], []];
  } } as never;
  const hints = await nearbyKillRouteHints(db, 101, [held]);
  expect(killRouteHint(held, hints)).toEqual({ kind: "unfinished_creature_objective",
    native_selection_radius_yards: 1500, nearest_known_spawn_yards: 75,
    source: "persisted_same_map_spawn_hint", native_path_verified: false });
  expect(killRouteHint(held, new Map())?.nearest_known_spawn_yards).toBeNull();
  expect(killRouteHint({ ...held, status: 1 }, hints)).toBeNull();
  expect(killRouteHint({ status: 3, RequiredItemCount1: 3 }, hints)).toBeNull();
  expect((await nearbyKillRouteHints({ execute: () => { throw Error("unexpected query"); } } as never,
    101, [{ ...held, status: 1 }])).size).toBe(0);
});

test("hydration supplies route uncertainty and withholds unroutable kill quests from execution eligibility", async () => {
  const event = { event_id: crypto.randomUUID(), soul_id: 7,
    source: { kind: "native" as const, identity: "worldserver.quest", boot_id: "boot-1" },
    kind: "quest.snapshot", actor_soul_id: 7, actor_generation: 1, dedupe_key: "route-hint",
    occurred_at_ms: 1, observed_at_ms: 1, audience: "self" as const, authority: "observed" as const,
    payload_version: 1, payload: {} };
  const db = { execute: async (sql: string) => {
    if (sql.includes("SELECT p.soul_id")) return [[{ character_guid: 101 }], []];
    if (sql.includes("SELECT npc.id1")) return [[], []];
    return [[{ quest: 45, status: 3, RequiredNpcOrGo1: 123, RequiredNpcOrGoCount1: 4, mobcount1: 1 }], []];
  } } as never;
  const result = await hydrateNativeQuestTargets(db, event);
  expect(result.payload.eligible_target_ids).toEqual([]);
  expect(result.payload.available_adapters).toEqual([]);
  expect(result.payload.eligible_quests).toMatchObject([{ id: 45, objective_route_hint: {
    nearest_known_spawn_yards: null, native_path_verified: false } }]);
});
