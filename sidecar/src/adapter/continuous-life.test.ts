// The continuous-life hub on protocol v2 (the dispatch loop of
// 13_continuous_quest_execution.lua) and Forever's adapter.config body selections.

import { afterEach, describe, expect, test } from "bun:test";
import { setPoolForTests } from "../db.ts";
import { createAdapterRuntime } from "./controllers/index.ts";
import { sessionCohort } from "./controllers/native-sessions.ts";
import { lifeHub } from "./continuous-life.ts";
import { featureRoutes } from "./feature-routes.ts";
import { BOOT, FakeEngine, lifeRouteStub, lookupStub } from "./test-engine.ts";

const original = { ...featureRoutes };
const originalCohort = sessionCohort.souls;
const originalEnv = { ...process.env };
const originalClaimers = new Map(lifeHub.claimers);
afterEach(() => {
  setPoolForTests(null);
  Object.assign(featureRoutes, original);
  sessionCohort.souls = originalCohort;
  lifeHub.claimers.clear();
  for (const [k, v] of originalClaimers) lifeHub.claimers.set(k, v);
  for (const k of ["AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED", "AI_MMO_SOUL_PARTY_DEPARTURE_ENABLED", "LIVING_WORLD_ENABLED",
    "LIVING_WORLD_NATIVE_EVIDENCE_ENABLED", "LIVING_WORLD_COHORT", "AI_MMO_SOUL_FENCE_CLASSES", "AI_MMO_ADAPTER_COHORT_GUIDS"]) {
    if (originalEnv[k] === undefined) delete process.env[k];
    else process.env[k] = originalEnv[k];
  }
});

const snapshot = { kind: "world.snapshot", humans: [], bots: [], creatures: [] };

describe("continuous life hub", () => {
  test("dispatches approved candidates earliest deadline first, five cohort claims and one other per poll, one per body", async () => {
    process.env.AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED = "1";
    const e = new FakeEngine();
    const calls: Array<{ path: string; body: any }> = [];
    const candidates = [
      { soul_id: 1, character_guid: 101, actor_generation: 1, adapter: "return_home", expires_at_ms: 50_000, fixed_cohort_execution: true },
      { soul_id: 2, character_guid: 102, actor_generation: 1, adapter: "leave_party", expires_at_ms: 10_000, fixed_cohort_execution: true },
      { soul_id: 3, character_guid: 103, actor_generation: 9, adapter: "leave_party", expires_at_ms: 1, fixed_cohort_execution: true },
      { soul_id: 4, character_guid: 104, actor_generation: 1, adapter: "gather" },
      { soul_id: 5, character_guid: 105, actor_generation: 1, adapter: "gather" },
      { soul_id: 6, character_guid: 101, actor_generation: 1, adapter: "leave_instance", fixed_cohort_execution: true },
    ];
    featureRoutes.continuousLife = lifeRouteStub(calls, {
      "/quest-executions/candidates": () => ({ json: { boot_id: BOOT, candidates, bootstrap_candidates: [], revocations: [] } }),
    });
    const claimed: string[] = [];
    for (const adapter of ["return_home", "leave_instance", "leave_party", "gather"]) {
      lifeHub.claimers.set(adapter, (c) => { claimed.push(`${adapter}:${c.candidate.soul_id}`); return true; });
    }
    await e.boot([101, 102, 103, 104, 105].map((guid) => ({ guid, generation: 1, native: 7 })));
    await e.send([snapshot]);
    await e.pump();
    // soul 3's plan is for another login: no claim. Body 101 claims once. One non-cohort claim per poll.
    expect(claimed).toEqual(["leave_party:2", "return_home:1", "gather:4"]);
    expect(calls.filter((c) => c.path === "/quest-executions/candidates")[0]!.body).toEqual({ boot_id: BOOT });
  });

  test("idle when continuous execution is off, or before the native boot is registered", async () => {
    const e = new FakeEngine();
    const calls: Array<{ path: string; body: any }> = [];
    featureRoutes.continuousLife = lifeRouteStub(calls, {});
    await e.send([snapshot]);
    process.env.AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED = "1";
    await e.send([snapshot]); // no boot yet
    await e.pump();
    expect(calls).toHaveLength(0);
  });

  test("bootstrap candidates publish a due quest.snapshot with the native recovery and party departure observations", async () => {
    process.env.AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED = "1";
    process.env.AI_MMO_SOUL_PARTY_DEPARTURE_ENABLED = "1";
    const e = new FakeEngine();
    const calls: Array<{ path: string; body: any }> = [];
    featureRoutes.continuousLife = lifeRouteStub(calls, {
      "/quest-executions/candidates": () => ({ json: { boot_id: BOOT, candidates: [], revocations: [], bootstrap_candidates: [
        { soul_id: 7, character_guid: 101, due_cohort_review: true, observe_party_departure: true },
      ] } }),
    });
    featureRoutes.playerbot = lookupStub({ 101: 7 });
    e.readers.recovery_state = () => ({ snapshot: "s", map_id: 0, instance_id: 0, generation: 3, home_map_id: 0, native_generation: 7,
      in_dungeon: false, grouped: true, can_return_home: false, at_home: false });
    e.readers.party_departure_opportunity = () => ({ snapshot: "p", available: true, character_guid: 101, native_generation: 7,
      group_guid: 55, member_count: 3, map_id: 0, instance_id: 0, phase_mask: 0, execution_available: true, lfg_party: false,
      deserter_possible: false, evidence_source: "native_party_departure_opportunity" });
    // F6 (quest-execution.ts): acquire_quest_ids from the quest_snapshot reader, with the candidate's hints.
    e.readers.quest_snapshot = () => ({ snapshot: "q", acquire_quest_ids: [], owned: null });
    await e.boot([{ guid: 101, generation: 3, native: 7 }]);
    await e.send([snapshot]);
    await e.pump();
    const event = calls.find((c) => c.path === "/events")!.body;
    expect(event).toMatchObject({ kind: "quest.snapshot", soul_id: 7, actor_generation: 3,
      dedupe_key: expect.stringMatching(/^quest:snapshot:soul:7:generation:3:review:60:\d+$/),
      payload: { evidence_source: "native_quest_log", eligible_target_ids: [], available_adapters: [], acquire_quest_ids: [] } });
    expect(event.payload.recovery).toEqual({ map_id: 0, instance_id: 0, generation: 3, home_map_id: 0, native_generation: 7,
      in_dungeon: false, grouped: true, can_return_home: false, at_home: false });
    expect(event.payload.party_departure).toMatchObject({ soul_id: 7, boot_id: BOOT, actor_generation: 3, group_guid: 55,
      observed_at_ms: event.occurred_at_ms });
    expect(event.payload.party_departure.available).toBeUndefined();
    expect(e.observes[0]!.kinds).toEqual(["recovery_state", "party_departure_opportunity", "quest_snapshot"]);
    expect(e.observes[0]!.params).toEqual({ quest_hints: [] });
    // The due interval holds: no second snapshot for the same generation within 60 s.
    e.advance(5_000);
    await e.send([snapshot]);
    await e.pump();
    expect(calls.filter((c) => c.path === "/events")).toHaveLength(1);
  });
});

describe("Forever adapter.config", () => {
  test("cohort, fence and execution bodies come from soul_playerbot; the 3.3.5 config is unchanged", async () => {
    process.env.LIVING_WORLD_ENABLED = "1";
    process.env.LIVING_WORLD_NATIVE_EVIDENCE_ENABLED = "1";
    process.env.LIVING_WORLD_COHORT = "7,8";
    process.env.AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED = "1";
    process.env.AI_MMO_SOUL_FENCE_CLASSES = "quest,grind,nonsense,wander";
    process.env.AI_MMO_ADAPTER_COHORT_GUIDS = "900";
    const queries: Array<{ sql: string; params: unknown[] }> = [];
    setPoolForTests({
      async execute(sql: string, params: unknown[] = []) {
        queries.push({ sql, params });
        if (sql.includes("FROM soul_playerbot")) return [[{ soul_id: 7, character_guid: 70 }, { soul_id: 8, character_guid: 80 }], []];
        return [[], []];
      },
    } as never);
    const runtime = createAdapterRuntime();
    const forever = await runtime.dispatch("forever", [{ kind: "adapter.hello", adapter_version: 1 }]);
    expect(forever.actions[0]!.action).toMatchObject({
      kind: "adapter.config", cohort_guids: [70, 80],
      soul_fence: { enabled: true, classes: ["quest", "grind", "wander"] },
      soul_execution: { enabled: true, party_departure: false, party_departure_guids: [] },
    });
    expect(queries.find((q) => q.sql.includes("soul_playerbot"))!.params).toEqual([7, 8]);
    const acore = await runtime.dispatch("acore", [{ kind: "adapter.hello", adapter_version: 1 }]);
    expect(acore.actions[0]!.action).toEqual({ kind: "adapter.config", soul_creature_guids: [], poll_ms: 500, snapshot_ms: 5000,
      cohort_guids: [900] });
  });
});
