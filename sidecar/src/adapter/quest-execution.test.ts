// Port of the decision assertions of lua/tests/continuous_quest_execution_test.lua, continuous_quest_outcome_test.lua,
// quest_reward_witness_test.lua and continuous_quest_acquisition_test.lua (the reader side is the engine's): owned quest
// execution on protocol v2 leases.

import { afterEach, describe, expect, test } from "bun:test";
import { sessionCohort } from "./controllers/native-sessions.ts";
import { setPoolForTests } from "../db.ts";
import { featureRoutes } from "./feature-routes.ts";
import { lifeHub, publishSnapshot } from "./continuous-life.ts";
import { acquisitionTrace, claimQuest, decorateCompletion, failurePayload, hasFreshSnapshot, questClaimHooks, questTable,
  revokeQuest, type QuestLease } from "./quest-execution.ts";
import { BOOT, FakeEngine, lifeRouteStub, lookupStub } from "./test-engine.ts";

const original = { ...featureRoutes };
const originalCohort = sessionCohort.souls;
afterEach(() => {
  setPoolForTests(null);
  Object.assign(featureRoutes, original);
  sessionCohort.souls = originalCohort;
  questClaimHooks.pvpProtected = () => false;
});

const LEASE = "22222222-2222-4222-8222-222222222222";
const ACTIVITY = "33333333-3333-4333-8333-333333333333";
const T0 = 1_000_000;

function counters(patch: Record<string, unknown> = {}) {
  return { character_guid: 101, is_playerbot: true, in_world: true, alive: true, in_combat: false, in_battleground: false,
    in_bg_queue: false, using_lfg: false, in_dungeon: false, group_id: 0, ...patch };
}

async function setup(claimed: () => Record<string, unknown> = () => ({ lease_id: LEASE, activity_id: ACTIVITY,
  activity_version: 1, adapter: "quest", target_id: 9001, expires_at_ms: T0 + 300_000 }), souls: Record<number, number> = { 101: 42 }) {
  const e = new FakeEngine(T0);
  const calls: Array<{ path: string; body: any }> = [];
  let c = counters();
  featureRoutes.continuousLife = lifeRouteStub(calls, { "/quest-executions/claim": () => ({ json: claimed() }) });
  featureRoutes.playerbot = lookupStub(souls);
  e.readers.quest_counters = () => c;
  await e.boot([{ guid: 101, generation: 7, native: 3 }]);
  const body = () => ({ player: { guid: 101, name: "Body101", is_bot: true, generation: 7 }, online: true, generation: 7,
    native_generation: 3, observed_ms: e.now() }) as never;
  const claim = () => claimQuest({ ctx: e.ctx, boot: BOOT, candidate: { soul_id: 42, character_guid: 101, actor_generation: 7 }, body: body() });
  const events = () => calls.filter((x) => x.path === "/events").map((x) => x.body);
  return { e, calls, events, claim, set: (patch: Record<string, unknown>) => { c = counters(patch); } };
}

describe("owned quest execution", () => {
  test("one claim, one fenced activity lease; an attempted lease is never replayed", async () => {
    const h = await setup();
    expect(h.claim()).toBe(true);
    expect(h.claim()).toBe(false);   // one per body
    await h.e.pump();
    const claim = h.calls.find((x) => x.path === "/quest-executions/claim")!.body;
    expect(claim).toEqual({ soul_id: 42, boot_id: BOOT, character_guid: 101, actor_generation: 7 });
    expect(h.e.started).toHaveLength(1);
    expect(h.e.started[0]).toMatchObject({ lease_id: LEASE, adapter: "quest_activity", params: { quest_id: 9001, group_id: 0 } });
    expect(h.e.started[0]!.fence).toMatchObject({ boot_id: BOOT, guid: 101, generation: 7, native_generation: 3, expires_at_ms: T0 + 300_000 });
    // The reward completes it: the payload carries the lease, and the local lease is consumed once.
    const payload: Record<string, unknown> = { quest_id: 9001, level: 12, xp: 500 };
    expect(decorateCompletion(h.e.ctx, 101, 9001, payload, h.e.now())).toBe(true);
    expect(payload).toMatchObject({ execution_lease_id: LEASE, activity_id: ACTIVITY, activity_version: 1 });
    expect(payload.native_quest_witness).toBeUndefined();   // no native lease read on the event
    expect(decorateCompletion(h.e.ctx, 101, 9001, {}, h.e.now())).toBe(false);
    await h.e.terminal(h.e.started[0]!, "completed", "quest_rewarded", { admission_status: "admitted" });
    expect(h.events()).toHaveLength(0);
    // The lease id is spent for the boot.
    questTable(h.e.ctx).active.clear();
    expect(h.claim()).toBe(true);
    await h.e.pump();
    expect(h.e.started).toHaveLength(1);
  });

  test("accept_quest plans are acquisition leases; protected bodies and mismapped souls are never claimed", async () => {
    const h = await setup(() => ({ lease_id: LEASE, activity_id: ACTIVITY, activity_version: 1, adapter: "quest", target_id: 45,
      expires_at_ms: T0 + 300_000, accept_quest: true }));
    for (const patch of [{ in_combat: true }, { alive: false }, { in_battleground: true }, { in_dungeon: true }, { group_id: 9 },
      { in_bg_queue: true }, { is_playerbot: false }]) {
      h.set(patch);
      expect(h.claim()).toBe(true);   // the slot is consumed by the attempt
      await h.e.pump();
      expect(h.calls.filter((x) => x.path === "/quest-executions/claim")).toHaveLength(0);
    }
    h.set({});
    questClaimHooks.pvpProtected = () => true;
    h.claim();
    await h.e.pump();
    expect(h.calls.filter((x) => x.path === "/quest-executions/claim")).toHaveLength(0);
    questClaimHooks.pvpProtected = () => false;
    const mismapped = await setup(undefined, { 101: 43 });
    mismapped.claim();
    await mismapped.e.pump();
    expect(mismapped.calls.filter((x) => x.path === "/quest-executions/claim")).toHaveLength(0);
    // knownSoulForBot caches the mismatch; a fresh engine verifies the mapped soul.
    const g = await setup(() => ({ lease_id: LEASE, activity_id: ACTIVITY, activity_version: 1, adapter: "quest", target_id: 45,
      expires_at_ms: T0 + 300_000, accept_quest: true }));
    g.claim();
    await g.e.pump();
    expect(g.e.started[0]).toMatchObject({ adapter: "quest_acquire", params: { quest_id: 45, group_id: 0 } });
  });

  test("invalid or stale claims start nothing", async () => {
    for (const bad of [{ adapter: "gather" }, { lease_id: "x" }, { activity_version: 0 }, { expires_at_ms: T0 - 1 }, { target_id: 0 }]) {
      const h = await setup(() => ({ lease_id: LEASE, activity_id: ACTIVITY, activity_version: 1, adapter: "quest", target_id: 9001,
        expires_at_ms: T0 + 300_000, ...bad }));
      h.claim();
      await h.e.pump();
      expect(h.e.started).toHaveLength(0);
    }
  });

  test("a native retirement reports at once with the frozen native evidence", async () => {
    const h = await setup();
    h.claim();
    await h.e.pump();
    h.e.advance(30_000);
    await h.e.terminal(h.e.started[0]!, "failed", "objective_poi_unavailable", { admission_status: "retired",
      retirement_reason: "objective_poi_unavailable", objective_clear_at_ms: T0 + 29_000, objective_complete_at_ms: 0 });
    const ev = h.events();
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ kind: "quest.execution.failed", soul_id: 42, dedupe_key: `quest:execution:${LEASE}:failed`,
      actor_generation: 7, payload: { execution_lease_id: LEASE, activity_id: ACTIVITY, activity_version: 1, quest_id: 9001,
        outcome: "failed", reason: "native_lease_retired", native_admission_status: "retired",
        native_retirement_reason: "objective_poi_unavailable", native_objective_clear_observed_at_ms: T0 + 29_000,
        evidence_source: "native_execution_retirement" } });
    expect(questTable(h.e.ctx).active.size).toBe(0);
  });

  test("the deadline reports lease_expired or the deadline retirement", async () => {
    const h = await setup();
    h.claim();
    await h.e.pump();
    h.e.advance(300_000);
    await h.e.terminal(h.e.started[0]!, "expired", "lease_expired", { admission_status: "retired", retirement_reason: "lease_expired" });
    expect(h.events()[0].payload).toMatchObject({ reason: "native_lease_retired", native_retirement_reason: "lease_expired",
      evidence_source: "native_execution_deadline" });
    const l: QuestLease = { lease_id: LEASE, activity_id: ACTIVITY, activity_version: 3, target_id: 44, expires_at_ms: 999_000,
      soul_id: 8, generation: 7, accept_quest: false, guid: 1 };
    expect(failurePayload(l, { admission_status: "admitted" }, 999_000, true)).toMatchObject({ reason: "lease_expired",
      native_admission_status: "admitted", evidence_source: "native_execution_deadline" });
    expect(failurePayload(l, { admission_status: "unobserved" }, 999_000, true).reason).toBe("native_admission_unobserved");
    expect(failurePayload(l, {}, 999_000, true)).toMatchObject({ reason: "lease_expired", native_admission_status: "unknown" });
    // Unknown or malformed details and impossible clear times are never invented causes.
    const odd = failurePayload(l, { admission_status: "retired", retirement_reason: "private text", objective_clear_at_ms: 997_500 }, 999_000, false);
    expect(odd.native_retirement_reason).toBeUndefined();
    expect(odd.native_objective_clear_observed_at_ms).toBeUndefined();
    expect(failurePayload(l, { admission_status: "retired", retirement_reason: "quest_changed", objective_clear_at_ms: 1_200_000 },
      999_000, false).native_objective_clear_observed_at_ms).toBeUndefined();
    expect(failurePayload(l, { admission_status: "admitted", retirement_reason: "quest_changed" }, 999_000, false)
      .native_retirement_reason).toBeUndefined();
  });

  test("a denied start waits for the deadline: unobserved admission, never an early failure", async () => {
    const h = await setup();
    h.e.startResult = () => ({ ok: false, error: "native_denied", data: { admitted: false, native_reason: "native_ineligible" } });
    h.e.readers.owned_quest = () => ({ admission_status: "unobserved", retirement_reason: "unknown", objective_clear_at_ms: 0 });
    h.claim();
    await h.e.pump();
    const ev = h.events();
    expect(ev).toHaveLength(1);   // pump advanced the clock through the sleep to the deadline
    expect(h.e.now()).toBeGreaterThanOrEqual(T0 + 300_000);
    expect(ev[0].payload).toMatchObject({ reason: "native_admission_unobserved", native_admission_status: "unobserved",
      evidence_source: "native_execution_deadline" });
    const last = h.e.observes.at(-1)!;
    expect(last).toEqual({ kinds: ["owned_quest"], params: { lease_id: LEASE, quest_id: 9001, group_id: 0,
      expires_at_ms: T0 + 300_000, accept_quest: false } });
  });

  test("a new login never reports the prior body's lease and gets a fresh snapshot instead", async () => {
    const h = await setup();
    h.e.readers.recovery_state = () => ({ generation: 8, native_generation: 4, snapshot: "s" });
    h.e.readers.quest_snapshot = () => ({ acquire_quest_ids: [], snapshot: "q" });
    h.claim();
    await h.e.pump();
    await h.e.session(101, 8, 4, true);
    await h.e.terminal(h.e.started[0]!, "revoked", "stale_generation");
    const ev = h.events();
    expect(ev.filter((x) => x.kind === "quest.execution.failed")).toHaveLength(0);
    expect(ev.filter((x) => x.kind === "quest.snapshot")).toHaveLength(1);
    expect(ev[0]).toMatchObject({ soul_id: 42, actor_generation: 8 });
  });

  test("a soul plan revocation tombstones the native request once and reports it once", async () => {
    const h = await setup();
    h.claim();
    await h.e.pump();
    const row = { lease_id: LEASE, activity_id: ACTIVITY, activity_version: 1, soul_id: 42, character_guid: 101, actor_generation: 7,
      target_id: 9001, expires_at_ms: T0 + 300_000, accept_quest: false, adapter: "quest" };
    expect(revokeQuest(h.e.ctx, { ...row, actor_generation: 6 })).toBe(false);   // stale body
    expect(revokeQuest(h.e.ctx, { ...row, accept_quest: "no" })).toBe(false);
    h.e.stepResult = () => ({ ok: true, data: { revoked: false } });
    expect(revokeQuest(h.e.ctx, row)).toBe(true);
    await h.e.pump();
    expect(h.e.steps).toEqual([{ lease_id: LEASE, step: "revoke", params: {} }]);
    expect(h.events()).toHaveLength(0);   // a failed native stop is not a terminal outcome
    expect(questTable(h.e.ctx).active.has(101)).toBe(true);
    h.e.stepResult = () => ({ ok: true, data: { revoked: true } });
    revokeQuest(h.e.ctx, row);
    await h.e.pump();
    await h.e.terminal(h.e.started[0]!, "cancelled", "soul_plan_revoked");
    const ev = h.events();
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ kind: "quest.execution.failed", dedupe_key: `quest:execution:${LEASE}:revoked`,
      payload: { reason: "soul_plan_revoked", native_admission_status: "revoked", evidence_source: "native_execution_revocation",
        execution_lease_id: LEASE, activity_id: ACTIVITY } });
    expect(revokeQuest(h.e.ctx, row)).toBe(false);   // never replayed
  });

  test("the reward witness binds the exact body, original lease and native completion inside the lease", async () => {
    const h = await setup();
    h.claim();
    await h.e.pump();
    const now = h.e.now();
    const event = (patch: Record<string, unknown> = {}) => ({ kind: "player.quest_complete", quest_id: 9001, level: 12, xp: 500,
      player: { guid: 101, name: "Body101", is_bot: true, generation: 7 }, lease_id: LEASE, objective_complete_at_ms: now - 500, ...patch }) as never;
    const run = (patch: Record<string, unknown> = {}, at = now) => {
      questTable(h.e.ctx).active.set(101, { lease_id: LEASE, activity_id: ACTIVITY, activity_version: 1, target_id: 9001,
        expires_at_ms: T0 + 300_000, soul_id: 42, generation: 7, accept_quest: false, guid: 101 });
      const payload: Record<string, unknown> = { level: 12, xp: 500 };
      expect(decorateCompletion(h.e.ctx, 101, 9001, payload, at, event(patch))).toBe(true);
      expect(questTable(h.e.ctx).active.has(101)).toBe(false);   // the witness never extends the lease
      return payload.native_quest_witness as Record<string, unknown> | undefined;
    };
    expect(run()).toEqual({ lease_id: LEASE, quest_id: 9001, character_guid: 101, actor_generation: 7, boot_id: BOOT,
      objective_complete_at_ms: now - 500, reward_observed_at_ms: now, level: 12, xp: 500, rewarded: true,
      evidence_source: "native_owned_quest_reward" });
    for (const patch of [{ lease_id: undefined }, { lease_id: ACTIVITY }, { objective_complete_at_ms: 0 },
      { objective_complete_at_ms: T0 + 300_001 }, { objective_complete_at_ms: undefined }])
      expect(run(patch)).toBeUndefined();
    expect(run({}, T0 + 300_000)).toBeUndefined();   // a boundary reward is outside the lease
    // A new body cannot complete an old-body lease.
    questTable(h.e.ctx).active.set(101, { lease_id: LEASE, activity_id: ACTIVITY, activity_version: 1, target_id: 9001,
      expires_at_ms: T0 + 300_000, soul_id: 42, generation: 7, accept_quest: false, guid: 101 });
    expect(decorateCompletion(h.e.ctx, 101, 9001, {}, now, event({ player: { guid: 101, name: "B", is_bot: true, generation: 8 } }))).toBe(false);
  });

  test("acquisition traces copy only bounded facts of the exact lease", () => {
    const l = { lease_id: LEASE, target_id: 44, expires_at_ms: 999_000, accept_quest: true };
    const good = { lease_id: LEASE, quest_id: 44, expires_at_ms: 999_000, observed_at_ms: 998_000, stage: "giver_unavailable",
      giver_guid: 0, giver_entry: 0, distance_milliyards: -1, counts: [1, 2, 2, 0, 0, 0, 0, 0], private_text: "x" };
    expect(acquisitionTrace(good, l, 998_500)).toEqual({ lease_id: LEASE, quest_id: 44, expires_at_ms: 999_000,
      observed_at_ms: 998_000, stage: "giver_unavailable", giver_guid: 0, giver_entry: 0, distance_milliyards: -1,
      counts: [1, 2, 2, 0, 0, 0, 0, 0] });
    for (const bad of [{ stage: "dancing" }, { counts: [0, 0, 0, 0, 0, 0, 0, 0] }, { giver_guid: 7 }, { distance_milliyards: 5 },
      { observed_at_ms: 999_000 }, { counts: [1, 0, 0, 0, 0, 0, 0, 1] }, { quest_id: 45 }, { counts: [1, 2] }])
      expect(acquisitionTrace({ ...good, ...bad }, l, 998_500)).toBeNull();
    expect(acquisitionTrace(good, { ...l, accept_quest: false }, 998_500)).toBeNull();
    expect(acquisitionTrace(good, l, 996_000)).toBeNull();   // a future observation
  });

  test("snapshots carry the acquirable quest hints; fresh snapshots gate the social callouts", async () => {
    const h = await setup();
    let params: Record<string, unknown> | undefined;
    h.e.readers.recovery_state = () => ({ generation: 7, native_generation: 3, snapshot: "s" });
    h.e.readers.quest_snapshot = (p) => { params = p; return { acquire_quest_ids: [45, "46", 0], snapshot: "q" }; };
    const body = { player: { guid: 101, name: "Body101", is_bot: true, generation: 7 }, online: true, generation: 7,
      native_generation: 3, observed_ms: h.e.now() } as never;
    const receiver = { guid: 101, name: "Body101", is_bot: true, generation: 7 } as never;
    await h.e.pump();
    expect(lifeHub.claimers.get("quest")).toBe(claimQuest);
    const queued = publishSnapshot(h.e.ctx, BOOT, { soul_id: 42, character_guid: 101, quest_hints: [45, 46] }, body);
    await h.e.pump();
    expect(await queued).toBe(true);
    expect(params).toEqual({ quest_hints: [45, 46] });
    await h.e.pump();
    const snap = h.events().find((x) => x.kind === "quest.snapshot");
    expect(snap.payload.acquire_quest_ids).toEqual([45]);
    expect(hasFreshSnapshot(h.e.ctx, receiver, Math.floor(h.e.now() / 1000))).toBe(true);
    expect(hasFreshSnapshot(h.e.ctx, receiver, Math.floor(h.e.now() / 1000) + 91)).toBe(false);
  });
});
