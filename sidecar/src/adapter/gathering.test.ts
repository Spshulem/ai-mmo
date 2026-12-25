// Port of lua/tests/continuous_gathering_test.lua and gathering_observation_test.lua: exact soul-owned gathering on
// protocol v2 (the gathering_nodes reader, the gather lease, the revoke step) and Forever's adapter.config switches.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { setPoolForTests } from "../db.ts";
import { gatheringExecutionBodies } from "../soul-runtime/gathering.ts";
import { createAdapterRuntime } from "./controllers/index.ts";
import { publishSnapshot } from "./continuous-life.ts";
import { soulFenceClasses, soulGatheringConfig } from "./controllers/config.ts";
import { sessionCohort } from "./controllers/native-sessions.ts";
import { featureRoutes } from "./feature-routes.ts";
import { allowedActor, claimGathering, gatheringObservations, gatheringTerminal, revokeGathering } from "./gathering.ts";
import { BOOT, FakeEngine, lifeRouteStub, lookupStub } from "./test-engine.ts";

const original = { ...featureRoutes };
const originalCohort = sessionCohort.souls;
const KEYS = ["AI_MMO_SOUL_GATHERING_ENABLED", "AI_MMO_SOUL_GATHERING_GUIDS", "AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED",
  "AI_MMO_CONTINUOUS_SOUL_EXECUTION_MAX_TICK_MS", "AI_MMO_SOUL_FENCE_CLASSES"] as const;
const originalEnv = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
beforeEach(() => {
  process.env.AI_MMO_SOUL_GATHERING_ENABLED = "1";
  process.env.AI_MMO_SOUL_GATHERING_GUIDS = "101";
  process.env.AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED = "1";
});
afterEach(() => {
  setPoolForTests(null);
  Object.assign(featureRoutes, original);
  sessionCohort.souls = originalCohort;
  for (const k of KEYS) {
    if (originalEnv[k] === undefined) delete process.env[k];
    else process.env[k] = originalEnv[k];
  }
});

const LEASE = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;

function origin() {
  return { node_guid: 9, spawn_id: 15, entry: 1731, map_id: 0, phase_mask: 1, actor_phase_mask: 1, native_generation: 7,
    skill_id: 186, required_skill: 1, skill_value: 75, spell_id: 2575, distance_yards: 30, execution_available: true,
    inventory_capacity_verified: false, evidence_source: "native_gathering_node" } as Record<string, any>;
}

function row(id: number) {
  return { ...origin(), node_guid: id, spawn_id: 100 + id, execution_available: false } as Record<string, any>;
}

async function setup(lease: () => Record<string, unknown>) {
  const e = new FakeEngine();
  const calls: Array<{ path: string; body: any }> = [];
  let nodes: Record<string, any>[] = [origin()];
  let receipt: Record<string, any> | undefined;
  featureRoutes.continuousLife = lifeRouteStub(calls, { "/quest-executions/claim": () => ({ json: lease() }) });
  featureRoutes.playerbot = lookupStub({ 101: 7, 102: 8 });
  e.readers.gathering_nodes = (params) => {
    const spawn = params?.spawn_id as number | undefined;
    const node = spawn ? nodes.find((n) => n.spawn_id === spawn) : undefined;
    return { nodes, ...(receipt ? { receipt } : {}),
      ...(spawn ? { snapshot: node ? `gather|spawn=${spawn}|native=${node.native_generation}` : `gather|spawn=${spawn}|unavailable` } : {}) };
  };
  await e.boot([{ guid: 101, generation: 2, native: 7 }, { guid: 102, generation: 1, native: 3 }]);
  const claim = (target = 15, guid = 101, soul = 7, generation = 2) => {
    const body = { player: { guid, name: `Body${guid}`, is_bot: true, generation }, online: true,
      generation, native_generation: 7, observed_ms: e.now() };
    return claimGathering({ ctx: e.ctx, boot: BOOT, candidate: { soul_id: soul, character_guid: guid, actor_generation: generation,
      adapter: "gather", target_id: target }, body: body as never });
  };
  const events = () => calls.filter((c) => c.path === "/events").map((c) => c.body);
  return { e, calls, events, claim, setNodes: (n: Record<string, any>[]) => { nodes = n; },
    setReceipt: (r: Record<string, any> | undefined) => { receipt = r; } };
}

const claimed = (n: number) => ({ adapter: "gather", lease_id: LEASE(n), activity_id: LEASE(2), activity_version: 1, target_id: 15,
  expires_at_ms: 1_000_000 + 100_000 });

function receiptOf(lease: string, phase: string, extra: Record<string, unknown> = {}) {
  return { lease_id: lease, phase, reason: "", node_guid: 9, spawn_id: 15, entry: 1731, map_id: 0, actor_phase_mask: 1,
    native_generation: 7, expires_at_ms: 1_100_000, acquired: [], evidence_source: "native_resource_inventory_acquisition", ...extra };
}

describe("continuous gathering", () => {
  test("exact soul-owned gathering: claim, native receipt, dedupe", async () => {
    let lease = claimed(1);
    const h = await setup(() => lease);
    expect(allowedActor(101)).toBe(true);
    expect(allowedActor(102)).toBe(false);
    expect(h.claim(15, 102, 8, 1)).toBe(false); // outside the selector: never claims or dispatches
    expect(h.claim(16)).toBe(true);             // the exact approved resource only, not the first nearby node
    await h.e.pump();
    expect(h.calls.some((c) => c.path === "/quest-executions/claim")).toBe(false);
    expect(h.e.started).toHaveLength(0);

    expect(h.claim()).toBe(true);
    expect(h.claim()).toBe(false); // one claim per body at a time
    await h.e.pump();
    const body = h.calls.find((c) => c.path === "/quest-executions/claim")!.body;
    expect(body).toMatchObject({ soul_id: 7, boot_id: BOOT, character_guid: 101, actor_generation: 2 });
    expect(body.gathering).toEqual(origin());
    expect(h.e.started).toHaveLength(1);
    const started = h.e.started[0]!;
    expect(started).toMatchObject({ lease_id: LEASE(1), adapter: "gather", params: { spawn_id: 15, node_guid: 9, entry: 1731,
      map_id: 0, actor_phase_mask: 1, phase_mask: 1, native_generation: 7, skill_id: 186, spell_id: 2575 } });
    expect(started.fence).toMatchObject({ boot_id: BOOT, guid: 101, generation: 2, native_generation: 7,
      expires_at_ms: 1_100_000, snapshot: "gather|spawn=15|native=7" });
    expect(h.e.observes.at(-1)!.params).toEqual({ range: 80, max: 20, spawn_id: 15 });
    expect(h.events()).toHaveLength(0); // dispatch, a cast and a loot window are not a harvest
    // G.observe_active: a snapshot during the lease carries its native receipt.
    const walking = receiptOf(LEASE(1), "walking");
    h.setReceipt(walking);
    h.e.readers.recovery_state = () => ({ snapshot: "s", map_id: 0, instance_id: 0, generation: 2, home_map_id: 0,
      native_generation: 7, in_dungeon: false, grouped: false, can_return_home: false, at_home: false });
    const body101 = { player: { guid: 101, name: "Body101", is_bot: true, generation: 2 }, online: true, generation: 2,
      native_generation: 7, observed_ms: h.e.now() };
    const published = publishSnapshot(h.e.ctx, BOOT, { soul_id: 7, character_guid: 101, observe_gathering: true }, body101 as never);
    await h.e.pump();
    expect(await published).toBe(true);
    await h.e.pump();
    const snap = h.events().find((ev) => ev.kind === "quest.snapshot")!;
    expect(snap.payload.gathering_execution_receipt).toEqual(walking);
    expect(snap.payload.gathering_observations).toEqual([origin()]);

    const done = receiptOf(LEASE(1), "completed", { reason: "native_resource_inventory_acquisition",
      acquired: [{ item_id: 2770, quantity: 2, item_guid: "80", acquired_at_ms: 1_000_500, in_inventory: true }] });
    await h.e.terminal(started, "completed", "native_resource_inventory_acquisition", { gathering_receipt: done });
    const event = h.events().find((ev) => ev.kind === "gathering.completed")!;
    expect(event).toMatchObject({ kind: "gathering.completed", dedupe_key: `gathering:${LEASE(1)}:terminal`, actor_generation: 2,
      payload: { execution_lease_id: LEASE(1), activity_id: LEASE(2), activity_version: 1, resource_spawn_id: 15,
        native_admission_status: "admitted", reason: "native_resource_inventory_acquisition",
        evidence_source: "native_resource_inventory_acquisition", available_adapters: [], eligible_target_ids: [] } });
    expect(event.payload.gathering_receipt).toEqual(done);
    // The same claimed lease again never dispatches twice.
    expect(h.claim()).toBe(true);
    await h.e.pump();
    expect(h.e.started).toHaveLength(1);
    lease = claimed(1);
  });

  test("revoke stops only the exact native owner; the receipt reports soul_plan_revoked", async () => {
    const h = await setup(() => claimed(3));
    h.claim();
    await h.e.pump();
    const started = h.e.started[0]!;
    const row = { adapter: "gather", lease_id: LEASE(3), character_guid: 101, soul_id: 7, actor_generation: 2, gathering: origin() };
    expect(revokeGathering(h.e.ctx, { ...row, actor_generation: 3 })).toBe(false); // another login
    expect(revokeGathering(h.e.ctx, { ...row, soul_id: 9 })).toBe(false);          // another soul
    expect(revokeGathering(h.e.ctx, { ...row, gathering: undefined })).toBe(false);
    expect(revokeGathering(h.e.ctx, row)).toBe(true);
    await h.e.pump();
    expect(h.e.steps).toEqual([{ lease_id: LEASE(3), step: "revoke", params: { native_generation: 7 } }]);
    const failed = receiptOf(LEASE(3), "failed", { reason: "soul_plan_revoked" });
    await h.e.terminal(started, "failed", "soul_plan_revoked", { gathering_receipt: failed });
    expect(h.events()[0]).toMatchObject({ kind: "gathering.failed",
      payload: { reason: "soul_plan_revoked", native_admission_status: "admitted", gathering_receipt: failed } });
  });

  test("a restart or relog never invents a receipt or replays; a refused dispatch is unobserved", async () => {
    let n = 4;
    const h = await setup(() => claimed(n));
    h.claim();
    await h.e.pump();
    await h.e.terminal(h.e.started[0]!, "revoked", "stale_generation");
    expect(h.events()).toHaveLength(0);
    // The engine refuses the dispatch: the plan fails without a native receipt.
    n = 5;
    h.e.startResult = () => ({ ok: false, error: "native_denied", data: { native_reason: "native_state_changed" } });
    h.claim();
    await h.e.pump();
    expect(h.events()[0]).toMatchObject({ kind: "gathering.failed", payload: { native_admission_status: "unobserved",
      reason: "native_admission_unobserved", evidence_source: "native_execution_admission_observation" } });
    expect(h.events()[0].payload.gathering_receipt).toBeUndefined();
    // The node changed between the claim and the dispatch (another login's ledger generation): never dispatched.
    n = 6;
    h.e.startResult = () => ({ ok: true, data: { admitted: true, native_reason: "walking", phase: "walking" } });
    let reads = 0;
    const reader = h.e.readers.gathering_nodes!;
    h.e.readers.gathering_nodes = (p) => {
      const r = reader(p)!;
      return ++reads === 1 ? r : { ...r, nodes: [{ ...origin(), native_generation: 8 }] };
    };
    h.claim();
    await h.e.pump();
    expect(h.e.started).toHaveLength(2);
    expect(h.events()[1]).toMatchObject({ kind: "gathering.failed", payload: { native_admission_status: "unobserved" } });
  });

  test("v2 terminals: receipts of another login are dropped; boot and body changes are indeterminate", () => {
    const o = origin() as never;
    const t = (phase: string, reason?: string, receipt: Record<string, unknown> = {}, synthetic = false) =>
      ({ lease_id: LEASE(1), phase, reason, receipt, observed_at_ms: 0, synthetic });
    const r = receiptOf(LEASE(1), "failed", { reason: "native_path_unavailable" });
    expect(gatheringTerminal(t("failed", "native_path_unavailable", { gathering_receipt: r }), o)).toEqual({ receipt: r });
    expect(gatheringTerminal(t("failed", "x", { gathering_receipt: { ...r, native_generation: 8 } }), o)).toEqual({ receipt: null });
    expect(gatheringTerminal(t("revoked", "stale_generation"), o)).toBeNull();
    expect(gatheringTerminal(t("revoked", "start_unacknowledged", {}, true), o)).toBeNull();
    expect(gatheringTerminal(t("denied", "stale_boot", {}, true), o)).toBeNull();
    expect(gatheringTerminal(t("denied", "actor_unavailable", {}, true), o)).toBeNull();
    expect(gatheringTerminal(t("denied", "snapshot_mismatch", {}, true), o)).toEqual({ receipt: null });
    expect(gatheringTerminal(t("denied", "native_denied", {}, true), o)).toEqual({ receipt: null });
    expect(gatheringTerminal(t("expired", "expired", {}, true), o)).toBeNull();
    expect(gatheringTerminal(t("expired", "expired"), o)).toEqual({ receipt: null });
    expect(gatheringTerminal(t("cancelled", "x"), o)).toBeNull();
  });

  test("gathering execution body selector is explicit, bounded and fail closed", () => {
    for (const value of ["", "101,101", "101,", "0", "-1", "4294967296", " 101"]) {
      expect(gatheringExecutionBodies(value).size).toBe(0);
      process.env.AI_MMO_SOUL_GATHERING_GUIDS = value;
      expect(allowedActor(101)).toBe(false);
    }
    process.env.AI_MMO_SOUL_GATHERING_GUIDS = "101";
    process.env.AI_MMO_SOUL_GATHERING_ENABLED = "0";
    expect(allowedActor(101)).toBe(false);
  });
});

describe("gathering observations", () => {
  test("bounded, non-authorizing and fail closed", () => {
    process.env.AI_MMO_SOUL_GATHERING_ENABLED = "0";
    expect(gatheringObservations([row(1)], 101)).toHaveLength(1);
    expect(gatheringObservations([{ ...row(1), execution_available: true }], 101)).toHaveLength(0); // observation cannot claim permission
    process.env.AI_MMO_SOUL_GATHERING_ENABLED = "1";
    expect(gatheringObservations([{ ...row(1), execution_available: true }], 102)[0]!.execution_available).toBe(false);
    expect(gatheringObservations([{ ...row(1), execution_available: true }], 101)[0]!.execution_available).toBe(true);
    process.env.AI_MMO_SOUL_GATHERING_ENABLED = "0";
    for (const change of [{ inventory_capacity_verified: true }, { skill_value: 0 }, { distance_yards: 81 }, { node_guid: "1" },
      { evidence_source: "model" }, { required_skill: 80 }])
      expect(gatheringObservations([{ ...row(1), ...change }], 101)).toHaveLength(0);
    expect(gatheringObservations(Array.from({ length: 30 }, (_, i) => row(i + 1)), 101)).toHaveLength(4);
    expect(gatheringObservations([false, null, 3], 101)).toHaveLength(0);
    expect(gatheringObservations(undefined, 101)).toHaveLength(0);
  });

  test("a due quest.snapshot carries the cohort body's nodes and its active lease receipt; outside the cohort nothing is read", async () => {
    const calls: Array<{ path: string; body: any }> = [];
    const e = new FakeEngine();
    let bootstrap = [{ soul_id: 7, character_guid: 101, due_cohort_review: true, observe_gathering: true }] as Record<string, unknown>[];
    featureRoutes.continuousLife = lifeRouteStub(calls, {
      "/quest-executions/candidates": () => ({ json: { boot_id: BOOT, candidates: [], revocations: [], bootstrap_candidates: bootstrap } }),
    });
    featureRoutes.playerbot = lookupStub({ 101: 7 });
    e.readers.recovery_state = () => ({ snapshot: "s", map_id: 0, instance_id: 0, generation: 2, home_map_id: 0, native_generation: 7,
      in_dungeon: false, grouped: false, can_return_home: false, at_home: false });
    e.readers.gathering_nodes = () => ({ nodes: [origin(), ...Array.from({ length: 6 }, (_, i) => row(i + 1))],
      receipt: receiptOf(LEASE(9), "walking") });
    await e.boot([{ guid: 101, generation: 2, native: 7 }]);
    await e.send([{ kind: "world.snapshot", humans: [], bots: [], creatures: [] }]);
    await e.pump();
    expect(e.observes[0]!.kinds).toEqual(["recovery_state", "gathering_nodes", "quest_snapshot"]);
    const event = calls.find((c) => c.path === "/events")!.body;
    expect(event.payload.gathering_observations).toHaveLength(4);
    expect(event.payload.gathering_observations[0]).toEqual(origin());
    expect(event.payload.gathering_execution_receipt).toBeUndefined(); // not this body's active lease
    bootstrap = [{ soul_id: 8, character_guid: 101, due_cohort_review: true, observe_gathering: false }];
    e.advance(5_000);
    await e.send([{ kind: "world.snapshot", humans: [], bots: [], creatures: [] }]);
    await e.pump();
    expect(e.observes[1]!.kinds).toEqual(["recovery_state", "quest_snapshot"]);
  });
});

describe("Forever adapter.config", () => {
  test("soul_gathering carries the engine switch and load gate; the fence adds gather while souls own gathering", async () => {
    process.env.AI_MMO_CONTINUOUS_SOUL_EXECUTION_MAX_TICK_MS = "400";
    expect(soulGatheringConfig()).toEqual({ enabled: true, max_tick_ms: 400 });
    expect(soulFenceClasses()).toEqual(["quest", "grind", "errand", "travel", "wander", "gather"]);
    for (const bad of ["0400", "x", "900", ""]) {
      process.env.AI_MMO_CONTINUOUS_SOUL_EXECUTION_MAX_TICK_MS = bad;
      expect(soulGatheringConfig()).toEqual({ enabled: true });
    }
    process.env.AI_MMO_SOUL_GATHERING_ENABLED = "0";
    expect(soulGatheringConfig()).toEqual({ enabled: false });
    expect(soulFenceClasses()).toEqual(["quest", "grind", "errand", "travel", "wander"]);
    process.env.AI_MMO_SOUL_GATHERING_ENABLED = "1";
    process.env.AI_MMO_SOUL_FENCE_CLASSES = "quest,gather";
    expect(soulFenceClasses()).toEqual(["quest", "gather"]);
    setPoolForTests({ async execute() { return [[], []]; } } as never);
    const runtime = createAdapterRuntime();
    const forever = await runtime.dispatch("forever", [{ kind: "adapter.hello", adapter_version: 1 }]);
    expect(forever.actions[0]!.action).toMatchObject({ kind: "adapter.config", soul_gathering: { enabled: true },
      soul_fence: { enabled: true, classes: ["quest", "gather"] } });
    const acore = await runtime.dispatch("acore", [{ kind: "adapter.hello", adapter_version: 1 }]);
    expect((acore.actions[0]!.action as Record<string, unknown>).soul_gathering).toBeUndefined();
  });
});
