import { expect, test } from "bun:test";
import { acquisitionTarget, nearbyQuestHints } from "./quest-opportunities.ts";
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
