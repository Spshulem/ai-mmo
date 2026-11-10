// Port of lua/tests/continuous_recovery_test.lua: model-owned instance recovery on
// protocol v2 leases (return_home by hearthstone, leave_instance on foot).

import { afterEach, describe, expect, test } from "bun:test";
import { sessionCohort } from "./controllers/native-sessions.ts";
import { setPoolForTests } from "../db.ts";
import { featureRoutes } from "./feature-routes.ts";
import { claimRecovery, recoveryOutcome } from "./recovery.ts";
import { BOOT, FakeEngine, lifeRouteStub, lookupStub } from "./test-engine.ts";

const original = { ...featureRoutes };
const originalCohort = sessionCohort.souls;
afterEach(() => {
  setPoolForTests(null);
  Object.assign(featureRoutes, original);
  sessionCohort.souls = originalCohort;
});

const LEASE = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;

function state() {
  return { map_id: 189, instance_id: 321, generation: 2, home_map_id: 0, native_generation: 7,
    in_dungeon: true, grouped: false, can_return_home: true, at_home: false } as Record<string, any>;
}

async function setup(lease: () => Record<string, unknown>, souls: Record<number, number> = { 101: 7 }) {
  const e = new FakeEngine();
  const calls: Array<{ path: string; body: any }> = [];
  let s = state();
  featureRoutes.continuousLife = lifeRouteStub(calls, { "/quest-executions/claim": () => ({ json: lease() }) });
  featureRoutes.playerbot = lookupStub(souls);
  e.readers.recovery_state = (params) => ({ ...s, snapshot: `snap:${s.map_id}:${s.instance_id}:${s.grouped}:${params?.adapter ?? ""}` });
  await e.boot([{ guid: 101, generation: 2, native: 7 }]);
  const claim = (adapter: "return_home" | "leave_instance" = "return_home") => {
    const body = { player: { guid: 101, name: "Body101", is_bot: true, generation: 2 }, online: true,
      generation: 2, native_generation: 7, observed_ms: e.now() };
    return claimRecovery({ ctx: e.ctx, boot: BOOT, candidate: { soul_id: 7, character_guid: 101, actor_generation: 2 }, body: body as never }, adapter);
  };
  const events = () => calls.filter((c) => c.path === "/events").map((c) => c.body);
  return { e, calls, events, claim, set: (patch: Record<string, unknown>) => { s = { ...s, ...patch }; }, current: () => s };
}

describe("continuous recovery", () => {
  test("return_home: one claim, one fenced lease; dispatch is not arrival; the engine terminal is", async () => {
    const lease = { adapter: "return_home", lease_id: LEASE(1), activity_id: LEASE(2), activity_version: 1, target_id: 321,
      expires_at_ms: 1_000_000 + 60_000 };
    const h = await setup(() => lease);
    expect(h.claim()).toBe(true);
    expect(h.claim()).toBe(false); // one claim per body at a time
    await h.e.pump();
    const claim = h.calls.find((c) => c.path === "/quest-executions/claim")!.body;
    expect(claim).toMatchObject({ soul_id: 7, boot_id: BOOT, character_guid: 101, actor_generation: 2, recovery_adapter: "return_home" });
    expect(claim.recovery).toEqual(state()); // the reader's own fields, no protocol fields
    expect(h.e.started).toHaveLength(1);
    const started = h.e.started[0]!;
    expect(started).toMatchObject({ lease_id: LEASE(1), adapter: "return_home",
      params: { adapter: "return_home", map_id: 189, instance_id: 321, native_generation: 7, trigger_id: 0 } });
    expect(started.fence).toMatchObject({ boot_id: BOOT, guid: 101, generation: 2, native_generation: 7,
      expires_at_ms: lease.expires_at_ms, snapshot: "snap:189:321:false:return_home" });
    expect(h.events()).toHaveLength(0); // a successful dispatch is not arrival
    const home = { ...state(), map_id: 0, instance_id: 0, in_dungeon: false, can_return_home: false, at_home: true };
    await h.e.terminal(started, "completed", "native_home_arrival", { recovery: home, recovery_adapter: "return_home" });
    const [event] = h.events();
    expect(event).toMatchObject({ kind: "recovery.completed", dedupe_key: `recovery:${LEASE(1)}:terminal`, actor_generation: 2,
      payload: { execution_lease_id: LEASE(1), activity_id: LEASE(2), activity_version: 1, origin_instance_id: 321, origin_map_id: 189,
        recovery_adapter: "return_home", outcome: "completed", reason: "native_home_arrival", evidence_source: "native_hearthstone_recovery" } });
    expect(event.payload.recovery.at_home).toBe(true);
    // The same claimed lease again never dispatches twice.
    expect(h.claim()).toBe(true);
    await h.e.pump();
    expect(h.e.started).toHaveLength(1);
  });

  test("arrival not observed by the deadline is a failure; a changed state never dispatches", async () => {
    let n = 3;
    const h = await setup(() => ({ adapter: "return_home", lease_id: LEASE(n), activity_id: LEASE(2), activity_version: 1,
      target_id: 321, expires_at_ms: 1_000_000 + 60_000 }));
    h.claim();
    await h.e.pump();
    await h.e.terminal(h.e.started[0]!, "failed", "arrival_not_observed", { recovery: state() });
    expect(h.events()[0]).toMatchObject({ kind: "recovery.failed", payload: { reason: "arrival_not_observed" } });
    n = 4;
    // The body joins a group after the plan was approved: the fresh read differs, the lease never starts.
    const readers = h.e.readers.recovery_state!;
    let reads = 0;
    h.e.readers.recovery_state = (p) => (++reads === 1 ? readers(p) : { ...readers(p), grouped: true, can_return_home: false });
    h.claim();
    await h.e.pump();
    expect(h.e.started).toHaveLength(1);
    expect(h.events()[1]).toMatchObject({ kind: "recovery.failed", payload: { reason: "native_state_changed" } });
  });

  test("leave_instance: walks to the observed trigger; only the completed exit receipt is arrival", async () => {
    const h = await setup(() => ({ adapter: "leave_instance", lease_id: LEASE(5), activity_id: LEASE(6), activity_version: 1,
      target_id: 321, expires_at_ms: 1_000_000 + 300_000 }));
    h.set({ can_return_home: false, exit: { trigger_id: 9, destination_map_id: 0, distance_yards: 100 } });
    h.claim("leave_instance");
    await h.e.pump();
    const started = h.e.started[0]!;
    expect(started.params).toMatchObject({ adapter: "leave_instance", trigger_id: 9, instance_id: 321 });
    expect(started.fence.expires_at_ms).toBe(1_300_000);
    expect(h.events()).toHaveLength(0);
    const arrived = { ...h.current(), map_id: 0, instance_id: 0, in_dungeon: false,
      exit_receipt: { lease_id: LEASE(5), phase: "completed", trigger_id: 9, destination_map_id: 0 } };
    await h.e.terminal(started, "completed", "native_exit_arrival", { recovery: arrived, recovery_adapter: "leave_instance" });
    expect(h.events()[0]).toMatchObject({ kind: "recovery.completed",
      payload: { reason: "native_exit_arrival", recovery_adapter: "leave_instance", evidence_source: "native_instance_exit" } });
  });

  test("restart, relog or a lost start is indeterminate: never a success, never replayed", () => {
    const t = (phase: string, reason?: string, synthetic = false) => ({ lease_id: LEASE(1), phase, reason, receipt: {}, observed_at_ms: 0, synthetic });
    expect(recoveryOutcome(t("revoked", "stale_generation"))).toBeNull();
    expect(recoveryOutcome(t("revoked", "start_unacknowledged", true))).toBeNull();
    expect(recoveryOutcome(t("denied", "stale_boot", true))).toBeNull();
    expect(recoveryOutcome(t("denied", "actor_unavailable", true))).toBeNull();
    expect(recoveryOutcome(t("denied", "snapshot_mismatch", true))).toEqual({ completed: false, reason: "native_state_changed" });
    expect(recoveryOutcome(t("denied", "native_denied", true))).toEqual({ completed: false, reason: "native_use_rejected" });
    expect(recoveryOutcome(t("denied", "native_use_rejected"))).toEqual({ completed: false, reason: "native_use_rejected" });
    expect(recoveryOutcome(t("expired", "expired"))).toEqual({ completed: false, reason: "arrival_not_observed" });
    expect(recoveryOutcome(t("completed", "native_exit_arrival"))).toEqual({ completed: true, reason: "native_exit_arrival" });
  });

  test("a mismapped body or an invalid lease is never dispatched", async () => {
    const h = await setup(() => ({ adapter: "return_home", lease_id: LEASE(7), activity_id: LEASE(2), activity_version: 1,
      target_id: 999, expires_at_ms: 1_000_000 + 60_000 }));
    h.claim();
    await h.e.pump();
    expect(h.e.started).toHaveLength(0); // target is not the observed instance
    const h2 = await setup(() => ({ adapter: "return_home", lease_id: LEASE(8), activity_id: LEASE(2), activity_version: 1,
      target_id: 321, expires_at_ms: 1_000_000 + 60_000 }), { 101: 8 });
    h2.claim();
    await h2.e.pump();
    expect(h2.calls.some((c) => c.path === "/quest-executions/claim")).toBe(false);
  });
});
