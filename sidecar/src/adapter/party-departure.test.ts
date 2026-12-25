// Port of lua/tests/continuous_party_departure_test.lua: one approved self-departure
// on protocol v2 (claim, one-shot dispatch authorization, fresh scope, native receipt).

import { afterEach, describe, expect, test } from "bun:test";
import { sessionCohort } from "./controllers/native-sessions.ts";
import { setPoolForTests } from "../db.ts";
import { featureRoutes } from "./feature-routes.ts";
import { departureOutcome, sameDeparture } from "./party-departure.ts";
import { claimDeparture } from "./party-departure.ts";
import { BOOT, FakeEngine, lifeRouteStub, lookupStub } from "./test-engine.ts";

const original = { ...featureRoutes };
const originalCohort = sessionCohort.souls;
const originalEnv = { ...process.env };
afterEach(() => {
  setPoolForTests(null);
  Object.assign(featureRoutes, original);
  sessionCohort.souls = originalCohort;
  for (const k of ["AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED", "AI_MMO_SOUL_PARTY_DEPARTURE_ENABLED"]) {
    if (originalEnv[k] === undefined) delete process.env[k];
    else process.env[k] = originalEnv[k];
  }
});

const LEASE = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;

async function setup(dispatch: () => { status?: number; json: unknown } = () => ({ json: {} })) {
  process.env.AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED = "1";
  process.env.AI_MMO_SOUL_PARTY_DEPARTURE_ENABLED = "1";
  const e = new FakeEngine();
  const calls: Array<{ path: string; body: any }> = [];
  let lease: Record<string, unknown> = {};
  let source: Record<string, unknown> = {
    available: true, character_guid: 101, native_generation: 9, group_guid: 55, map_id: 0, instance_id: 0, phase_mask: 0,
    member_count: 5, lfg_party: false, deserter_possible: false, execution_available: true,
    evidence_source: "native_party_departure_opportunity",
  };
  featureRoutes.continuousLife = lifeRouteStub(calls, {
    "/party-departures/claim": () => ({ json: lease }),
    "/party-departures/dispatch": dispatch,
  });
  featureRoutes.playerbot = lookupStub({ 101: 7 });
  e.readers.party_departure_opportunity = () => ({ ...source, snapshot: `party:${source.group_guid}:${source.member_count}` });
  await e.boot([{ guid: 101, generation: 2, native: 9 }]);
  const claim = () => claimDeparture({ ctx: e.ctx, boot: BOOT, candidate: { soul_id: 7, character_guid: 101, actor_generation: 2 },
    body: { player: { guid: 101, name: "Body101", is_bot: true, generation: 2 }, online: true, generation: 2, native_generation: 9,
      observed_ms: e.now() } as never });
  return {
    e, calls, claim,
    setLease: (l: Record<string, unknown>) => { lease = l; },
    patchSource: (p: Record<string, unknown>) => { source = { ...source, ...p }; },
    events: () => calls.filter((c) => c.path === "/events").map((c) => c.body),
  };
}

const leaseFor = (n: number, now: number) => ({ adapter: "leave_party", lease_id: LEASE(n), activity_id: LEASE(2), activity_version: 1,
  target_id: 55, expires_at_ms: now + 30_000 });

describe("continuous party departure", () => {
  test("claim, one-shot authorization and fresh scope before a single fenced lease; the native receipt completes it", async () => {
    let auth: Record<string, unknown> = {};
    const h = await setup(() => ({ json: auth }));
    const l = leaseFor(1, h.e.now());
    h.setLease(l);
    auth = l;
    expect(h.claim()).toBe(true);
    await h.e.pump();
    const claimBody = h.calls.find((c) => c.path === "/party-departures/claim")!.body;
    expect(claimBody.party_departure).toMatchObject({ soul_id: 7, boot_id: BOOT, actor_generation: 2, group_guid: 55, phase_mask: 0 });
    expect(claimBody.party_departure.available).toBeUndefined();
    expect(h.calls.find((c) => c.path === "/party-departures/dispatch")!.body).toMatchObject({ lease_id: LEASE(1), soul_id: 7 });
    expect(h.e.started).toHaveLength(1);
    const started = h.e.started[0]!;
    expect(started).toMatchObject({ adapter: "leave_party", lease_id: LEASE(1),
      params: { group_guid: 55, native_generation: 9, map_id: 0, instance_id: 0, phase_mask: 0, member_count: 5 } });
    expect(started.fence.expires_at_ms).toBe(l.expires_at_ms);
    expect(h.events()).toHaveLength(0); // HTTP and dispatch are not departure completion
    const departed = h.e.now() + 123;
    const receipt = { lease_id: LEASE(1), boot_id: BOOT, phase: "completed", reason: "native_self_departure",
      own_membership_removed: true, peers_retained: true, departed_at_ms: departed };
    await h.e.terminal(started, "completed", "native_self_departure", receipt);
    const [event] = h.events();
    expect(event).toMatchObject({ kind: "party.departed", occurred_at_ms: departed, dedupe_key: `party-departure:${LEASE(1)}:terminal`,
      payload: { execution_lease_id: LEASE(1), group_guid: 55, reason: "native_self_departure" } });
    expect(event.payload.party_departure_receipt).toEqual(receipt);
    // A duplicate claim answer for the same lease never dispatches again.
    h.claim();
    await h.e.pump();
    expect(h.e.started).toHaveLength(1);
  });

  test("a changed scope before dispatch fails after the issuance margin; an unobserved dispatch fails; a restart is indeterminate", async () => {
    let auth: Record<string, unknown> | null = null;
    const h = await setup(() => (auth ? { json: auth } : { status: 409, json: { error: "party_departure_unavailable" } }));
    h.setLease(leaseFor(3, h.e.now()));
    const readers = h.e.readers.party_departure_opportunity!;
    let reads = 0;
    h.e.readers.party_departure_opportunity = (p) => (++reads === 1 ? readers(p) : { ...readers(p), member_count: 4 });
    const t0 = h.e.now();
    h.claim();
    await h.e.pump();
    expect(h.e.started).toHaveLength(0);
    const failed = h.events()[0];
    expect(failed).toMatchObject({ kind: "party.departure.failed", payload: { reason: "native_scope_changed" } });
    expect(failed.occurred_at_ms).toBeGreaterThanOrEqual(t0 + 1000); // never timestamped before issuance

    h.e.readers.party_departure_opportunity = readers;
    h.setLease(leaseFor(4, h.e.now()));
    h.claim();
    await h.e.pump();
    expect(h.events()[1]).toMatchObject({ payload: { reason: "native_dispatch_unobserved" } });
    expect(h.e.started).toHaveLength(0);
  });

  test("terminal mapping: unconfirmed membership, rejected dispatch, changed fence, and indeterminate ends", () => {
    const t = (phase: string, reason?: string, receipt: Record<string, unknown> = {}, synthetic = false) =>
      ({ lease_id: LEASE(1), phase, reason, receipt, observed_at_ms: 0, synthetic });
    expect(departureOutcome(t("completed", "native_self_departure", { phase: "completed", own_membership_removed: true, peers_retained: false })))
      .toEqual({ completed: false, reason: "native_departure_unconfirmed" });
    expect(departureOutcome(t("failed", "native_self_departure_unconfirmed", { phase: "failed" })))
      .toEqual({ completed: false, reason: "native_departure_unconfirmed" });
    expect(departureOutcome(t("denied", "native_denied", {}, true))).toEqual({ completed: false, reason: "native_dispatch_rejected" });
    expect(departureOutcome(t("denied", "snapshot_mismatch", {}, true))).toEqual({ completed: false, reason: "native_scope_changed" });
    expect(departureOutcome(t("expired", "expired"))).toEqual({ completed: false, reason: "native_deadline_expired" });
    expect(departureOutcome(t("revoked", "actor_unavailable"))).toBeNull();
    expect(departureOutcome(t("denied", "stale_boot", {}, true))).toBeNull();
  });

  test("same() compares every scoped fact and the travel destination", () => {
    const a = { boot_id: BOOT, soul_id: 7, character_guid: 101, actor_generation: 2, native_generation: 9, group_guid: 55, map_id: 0,
      instance_id: 0, phase_mask: 0, member_count: 5, lfg_party: false, deserter_possible: false } as never;
    expect(sameDeparture(a, { ...(a as object) } as never)).toBe(true);
    for (const key of ["group_guid", "member_count", "phase_mask", "native_generation", "actor_generation"]) {
      expect(sameDeparture(a, { ...(a as object), [key]: 99 } as never)).toBe(false);
    }
    expect(sameDeparture(a, { ...(a as object), travel: { map_id: 0 } } as never)).toBe(false);
  });

  test("disabled without the party departure switch", async () => {
    const h = await setup();
    process.env.AI_MMO_SOUL_PARTY_DEPARTURE_ENABLED = "0";
    expect(h.claim()).toBe(false);
  });
});
