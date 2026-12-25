// Port of lua/tests/continuous_duel_test.lua: fixed cohort, two approvals, one-shot pair, reciprocal native receipts
// and restart, on protocol v2 (duel_peers reader, duel_pair lease, bot.duel_revoke).

import { afterEach, describe, expect, test } from "bun:test";
import { sessionCohort } from "./controllers/native-sessions.ts";
import { setPoolForTests } from "../db.ts";
import { featureRoutes } from "./feature-routes.ts";
import { agreedReceipts, opportunities, type DuelPair } from "./continuous-duel.ts";
import { duelCohort } from "./duel-cohort.ts";
import { soulForBot } from "./bot-souls.ts";
import { sessionOf, type LeaseTerminal } from "./v2.ts";
import { BOOT, FakeEngine, lifeRouteStub, lookupStub, type StartedLease } from "./test-engine.ts";

const original = { ...featureRoutes };
const originalCohort = sessionCohort.souls;
const originalBodies = duelCohort.bodies;
const ENV = ["AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED", "AI_MMO_SOUL_AUTONOMOUS_DUEL_ENABLED", "AI_MMO_FIXED_COHORT_SIZE",
  "SOUL_JEV_MODE", "SOUL_JEV_COHORT"];
const originalEnv = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
afterEach(() => {
  setPoolForTests(null);
  Object.assign(featureRoutes, original);
  sessionCohort.souls = originalCohort;
  duelCohort.bodies = originalBodies;
  for (const k of ENV) {
    if (originalEnv[k] === undefined) delete process.env[k];
    else process.env[k] = originalEnv[k];
  }
});

const snapshot = { kind: "world.snapshot", humans: [], bots: [], creatures: [] };
const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const BODIES: Record<number, { soul: number; generation: number; native: number }> = {
  101: { soul: 1, generation: 7, native: 9 }, 102: { soul: 2, generation: 8, native: 10 },
};

function nativeRow(guid: number, peer: number, natives: Record<number, number>) {
  return { character_guid: guid, peer_character_guid: peer, native_generation: natives[guid], peer_native_generation: natives[peer],
    map_id: 0, actor_phase_mask: 1, peer_phase_mask: 1, distance_yards: 8, outdoor_solo_bot_pair: true,
    execution_available: true, evidence_source: "native_duel_peer" };
}

function pairFor(n: number, expires: number): DuelPair {
  const ids = [101, 102];
  return {
    pair_id: ID(n),
    bindings: ids.map((guid, i) => {
      const me = BODIES[guid]!, other = BODIES[ids[1 - i]!]!;
      return { pairId: ID(n), leaseId: ID(n * 10 + i + 1), peerLeaseId: ID(n * 10 + 2 - i), bootId: BOOT, soulId: me.soul,
        peerSoulId: other.soul, activityId: ID(n * 10 + 20 + i), activityVersion: 1, characterGuid: guid,
        peerCharacterGuid: ids[1 - i]!, actorGeneration: me.generation, peerActorGeneration: other.generation,
        nativeGeneration: me.native, peerNativeGeneration: other.native, mapId: 0, actorPhaseMask: 1, peerPhaseMask: 1,
        issuedAtMs: expires - 120_000, expiresAtMs: expires, dispatchAuthorizedAtMs: 0 };
    }) as DuelPair["bindings"],
  };
}

function receipt(pair: DuelPair, i: number, patch: Record<string, unknown> = {}) {
  const b = pair.bindings[i]!;
  return { lease_id: b.leaseId, peer_lease_id: b.peerLeaseId, pair_id: pair.pair_id, boot_id: BOOT,
    native_generation: b.nativeGeneration, peer_native_generation: b.peerNativeGeneration, character_guid: b.characterGuid,
    peer_character_guid: b.peerCharacterGuid, map_id: 0, actor_phase_mask: 1, peer_phase_mask: 1, expires_at_ms: b.expiresAtMs,
    admitted_at_ms: 1_000_050, phase: "completed", reason: "native_duel_damage_win", requested_at_ms: 1_000_100,
    started_at_ms: 1_000_200, ended_at_ms: 1_000_300, arbiter_guid: "42", end_type: 1, winner_character_guid: 101,
    native_damage_finish: true, evidence_source: "native_duel_lifecycle", ...patch };
}

async function setup() {
  process.env.AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED = "1";
  process.env.AI_MMO_SOUL_AUTONOMOUS_DUEL_ENABLED = "1";
  process.env.AI_MMO_FIXED_COHORT_SIZE = "2";
  duelCohort.bodies = async () => [{ soul_id: 1, character_guid: 101 }, { soul_id: 2, character_guid: 102 }];
  const e = new FakeEngine();
  const calls: Array<{ path: string; body: any }> = [];
  const natives: Record<number, number> = { 101: 9, 102: 10, 999: 3 };
  let candidates: Record<string, unknown>[] = [];
  let revocations: Record<string, unknown>[] = [];
  let claim: (body: any) => { status?: number; json: unknown } = () => ({ status: 409, json: { error: "duel_pair_unavailable" } });
  let authorize: (body: any) => { status?: number; json: unknown } = claim;
  featureRoutes.continuousLife = lifeRouteStub(calls, {
    "/duel-pairs/candidates": () => ({ json: { boot_id: BOOT, candidates, revocations } }),
    "/duel-pairs/claim": (b) => claim(b),
    "/duel-pairs/dispatch": (b) => authorize(b),
  });
  featureRoutes.playerbot = lookupStub({ 101: 1, 102: 2, 999: 999 });
  e.readers.duel_peers = (params, guid) => {
    const peer = Number(params?.peer ?? 0);
    if (peer) return { available: true, ...nativeRow(guid!, peer, natives), snapshot: `duel|body=${guid}|peer=${peer}|native=${natives[guid!]}` };
    return { peers: [nativeRow(guid!, 102 === guid ? 101 : 102, natives), nativeRow(guid!, 999, natives)] };
  };
  await e.boot([101, 102, 999].map((guid) => ({ guid, generation: BODIES[guid]?.generation ?? 1, native: natives[guid]! })), [1, 2]);
  await e.send([snapshot]);   // loads the exact cohort
  await e.pump();
  const poll = async () => {
    e.advance(5_000);
    await e.send([snapshot]);
    await e.pump();
  };
  return {
    e, calls, natives, poll,
    setCandidates: (c: Record<string, unknown>[]) => { candidates = c; },
    setRevocations: (r: Record<string, unknown>[]) => { revocations = r; },
    onClaim: (f: typeof claim) => { claim = f; },
    onDispatch: (f: typeof authorize) => { authorize = f; },
    events: () => calls.filter((c) => c.path === "/events").map((c) => c.body),
    leases: (): StartedLease[] => e.started.filter((s) => s.adapter === "duel_pair"),
  };
}

const CANDIDATE = { soul_id: 1, character_guid: 101, actor_generation: 7, peer_soul_id: 2, peer_character_guid: 102,
  peer_actor_generation: 8 };

describe("continuous duel (paired authority)", () => {
  test("opportunities: only exact cohort peers with known souls; outside-cohort bodies are never observed", async () => {
    const h = await setup();
    const actor = sessionOf(h.e.ctx, 101)!;
    const reading = { peers: [nativeRow(101, 999, h.natives), nativeRow(101, 102, h.natives)] };
    // A cold mapping cache only hydrates; it never samples or infers consent.
    (h.e.ctx.state("bot-souls", () => new Map()) as Map<number, unknown>).clear();
    expect(opportunities(h.e.ctx, actor, 1, BOOT, reading)).toEqual([]);   // the actor's own mapping first
    await h.e.pump();
    expect(opportunities(h.e.ctx, actor, 1, BOOT, reading)).toEqual([]);   // then the peer's
    await h.e.pump();
    const rows = opportunities(h.e.ctx, actor, 1, BOOT, reading);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ boot_id: BOOT, soul_id: 1, peer_soul_id: 2, character_guid: 101, peer_character_guid: 102,
      actor_generation: 7, peer_actor_generation: 8, native_generation: 9, peer_native_generation: 10,
      evidence_source: "native_duel_peer" });
    expect(Object.keys(rows[0]!).sort()).toEqual(["actor_generation", "actor_phase_mask", "boot_id", "character_guid",
      "distance_yards", "evidence_source", "execution_available", "map_id", "native_generation", "observed_at_ms",
      "outdoor_solo_bot_pair", "peer_actor_generation", "peer_character_guid", "peer_native_generation", "peer_phase_mask",
      "peer_soul_id", "soul_id"]);
    expect(opportunities(h.e.ctx, actor, 3, BOOT, reading)).toEqual([]);   // not this body's soul
  });

  test("a due cohort snapshot carries the duel observations from the duel_peers reader", async () => {
    const h = await setup();
    await soulForBot(h.e.ctx, 101);
    await soulForBot(h.e.ctx, 102);
    h.e.readers.recovery_state = () => ({ map_id: 0, instance_id: 0, in_dungeon: false, grouped: false });
    featureRoutes.continuousLife = lifeRouteStub(h.calls, {
      "/quest-executions/candidates": () => ({ json: { boot_id: BOOT, candidates: [], revocations: [],
        bootstrap_candidates: [{ soul_id: 1, character_guid: 101, observe_duel: true, due_cohort_review: true }] } }),
    });
    await h.poll();
    expect(h.e.observes.some((o) => o.kinds.includes("duel_peers") && o.params?.peer === undefined)).toBe(true);
    const event = h.events().find((ev) => ev.kind === "quest.snapshot")!;
    expect(event.payload.duel_observations).toHaveLength(1);
    expect(event.payload.duel_observations[0]).toMatchObject({ peer_character_guid: 102, observed_at_ms: event.occurred_at_ms });
  });

  test("claim, one-shot authorization and three fresh observations before one duel_pair lease; reciprocal receipts complete it", async () => {
    const h = await setup();
    const pair = pairFor(1, h.e.now() + 120_000);
    let claimBody: any, dispatchBody: any;
    h.onClaim((b) => { claimBody = b; return { json: pair }; });
    h.onDispatch((b) => { dispatchBody = b; return { json: pair }; });
    h.setCandidates([CANDIDATE]);
    await h.poll();
    expect(claimBody.observations.map((o: any) => o.soul_id)).toEqual([1, 2]);
    expect(dispatchBody).toMatchObject({ boot_id: BOOT, pair_id: pair.pair_id });
    expect(h.leases()).toHaveLength(1);
    const started = h.leases()[0]!;
    expect(started).toMatchObject({ lease_id: pair.bindings[0].leaseId,
      fence: { boot_id: BOOT, guid: 101, generation: 7, native_generation: 9, expires_at_ms: pair.bindings[0].expiresAtMs,
        snapshot: "duel|body=101|peer=102|native=9" },
      params: { pair_id: pair.pair_id, peer: 102, peer_lease_id: pair.bindings[0].peerLeaseId, peer_generation: 8,
        native_generation: 9, peer_native_generation: 10, map_id: 0, actor_phase_mask: 1, peer_phase_mask: 1 } });
    expect(h.events()).toHaveLength(0);   // a claim, an authorization and an admission are not duel completion
    await h.poll();
    expect(h.leases()).toHaveLength(1);   // the active pair blocks another claim of the same bodies

    const done = { duel_receipt: receipt(pair, 0), peer_duel_receipt: receipt(pair, 1) };
    h.e.advance(500);
    await h.e.terminal(started, "completed", "native_duel_damage_win", done);
    const events = h.events();
    expect(events.map((ev) => [ev.soul_id, ev.kind, ev.occurred_at_ms, ev.actor_generation])).toEqual([
      [1, "duel.completed", 1_000_300, 7], [2, "duel.completed", 1_000_300, 8]]);
    expect(events[0].dedupe_key).toBe(`continuous-duel:${pair.bindings[0].leaseId}:terminal`);
    expect(events[0].payload).toMatchObject({ execution_lease_id: pair.bindings[0].leaseId, activity_id: pair.bindings[0].activityId,
      activity_version: 1, available_adapters: [] });
    expect(events[0].payload.peer_duel_receipt.lease_id).toBe(pair.bindings[1].leaseId);
    expect(events[1].payload.duel_receipt).toEqual(done.peer_duel_receipt);
    // The same pair answered again (a duplicate claim) never dispatches native work again.
    await h.poll();
    expect(h.leases()).toHaveLength(1);
  });

  test("certification: one-sided, contradictory, foreign or non-native terminals report nothing", async () => {
    const pair = pairFor(2, 1_120_000);
    const t = (phase: string, r: Record<string, unknown>, synthetic = false): LeaseTerminal =>
      ({ lease_id: pair.bindings[0].leaseId, phase, receipt: r, observed_at_ms: 0, synthetic });
    const a = receipt(pair, 0), b = receipt(pair, 1);
    expect(agreedReceipts(t("completed", { duel_receipt: a, peer_duel_receipt: b }), pair, BOOT)).toEqual([a, b]);
    expect(agreedReceipts(t("completed", { duel_receipt: a, peer_duel_receipt: null }), pair, BOOT)).toBeNull();
    expect(agreedReceipts(t("completed", { duel_receipt: a, peer_duel_receipt: { ...b, winner_character_guid: 102 } }), pair, BOOT)).toBeNull();
    expect(agreedReceipts(t("completed", { duel_receipt: a, peer_duel_receipt: { ...b, ended_at_ms: 1_000_301 } }), pair, BOOT)).toBeNull();
    expect(agreedReceipts(t("completed", { duel_receipt: a, peer_duel_receipt: { ...b, lease_id: ID(999) } }), pair, BOOT)).toBeNull();
    expect(agreedReceipts(t("completed", { duel_receipt: { ...a, native_generation: 11 }, peer_duel_receipt: b }), pair, BOOT)).toBeNull();
    expect(agreedReceipts(t("completed", { duel_receipt: a, peer_duel_receipt: b }), pair, ID(5))).toBeNull();
    expect(agreedReceipts(t("revoked", { duel_receipt: a, peer_duel_receipt: b }), pair, BOOT)).toBeNull();
    expect(agreedReceipts(t("completed", { duel_receipt: a, peer_duel_receipt: b }, true), pair, BOOT)).toBeNull();
    const failed = { phase: "failed", reason: "native_duel_interrupted", end_type: 0, winner_character_guid: 0, native_damage_finish: false };
    expect(agreedReceipts(t("failed", { duel_receipt: receipt(pair, 0, failed), peer_duel_receipt: receipt(pair, 1, failed) }), pair, BOOT))
      .not.toBeNull();
    expect(agreedReceipts(t("failed", { duel_receipt: receipt(pair, 0, { ...failed, ended_at_ms: 0 }),
      peer_duel_receipt: receipt(pair, 1, { ...failed, ended_at_ms: 0 }) }), pair, BOOT)).toBeNull();
  });

  test("a contradictory or revoked terminal is reconciliation: no event; a failed pair reports duel.failed to both", async () => {
    const h = await setup();
    const pair = pairFor(3, h.e.now() + 120_000);
    h.onClaim(() => ({ json: pair }));
    h.onDispatch(() => ({ json: pair }));
    h.setCandidates([CANDIDATE]);
    await h.poll();
    await h.e.terminal(h.leases()[0]!, "completed", "native_duel_damage_win",
      { duel_receipt: receipt(pair, 0), peer_duel_receipt: receipt(pair, 1, { winner_character_guid: 102 }) });
    expect(h.events()).toHaveLength(0);
    const next = pairFor(4, h.e.now() + 120_000);
    h.onClaim(() => ({ json: next }));
    h.onDispatch(() => ({ json: next }));
    await h.poll();
    expect(h.leases()).toHaveLength(2);
    const failed = { phase: "failed", reason: "soul_duel_plan_revoked", end_type: -1, winner_character_guid: 0,
      native_damage_finish: false, requested_at_ms: 0, started_at_ms: 0 };
    await h.e.terminal(h.leases()[1]!, "failed", "soul_duel_plan_revoked",
      { duel_receipt: receipt(next, 0, failed), peer_duel_receipt: receipt(next, 1, failed) });
    expect(h.events().map((ev) => [ev.soul_id, ev.kind])).toEqual([[1, "duel.failed"], [2, "duel.failed"]]);
  });

  test("peer replacement or a restart between claim and dispatch denies the whole pair", async () => {
    const h = await setup();
    const pair = pairFor(5, h.e.now() + 120_000);
    h.onClaim(() => {
      sessionOf(h.e.ctx, 102)!.generation = 9;   // the peer relogged after its claim
      return { json: pair };
    });
    h.onDispatch(() => ({ json: pair }));
    h.setCandidates([CANDIDATE]);
    await h.poll();
    expect(h.calls.filter((c) => c.path === "/duel-pairs/dispatch")).toHaveLength(0);
    expect(h.leases()).toHaveLength(0);
    sessionOf(h.e.ctx, 102)!.generation = 8;

    const later = pairFor(6, h.e.now() + 120_000);
    h.onClaim(() => ({ json: later }));
    h.onDispatch(() => {
      h.natives[102] = 11;   // the peer's bot engine instance changed between authorization and admission
      return { json: later };
    });
    await h.poll();
    expect(h.leases()).toHaveLength(0);
    h.natives[102] = 10;

    const restart = pairFor(7, h.e.now() + 120_000);
    h.onClaim(() => {
      (h.e.ctx.state("v2-boot", () => ({})) as { boot_id: string }).boot_id = ID(77);
      return { json: restart };
    });
    await h.poll();
    expect(h.leases()).toHaveLength(0);
  });

  test("claim answers that are not two reciprocal bindings of these origins are refused", async () => {
    const h = await setup();
    const base = pairFor(8, h.e.now() + 120_000);
    const variants = [
      { ...base, bindings: [base.bindings[0]] },
      { ...base, bindings: [base.bindings[0], { ...base.bindings[1], peerLeaseId: ID(1) }] },
      { ...base, bindings: [base.bindings[0], { ...base.bindings[1], expiresAtMs: base.bindings[1].expiresAtMs - 1 }] },
      { ...base, bindings: [{ ...base.bindings[0], expiresAtMs: h.e.now() + 200_000 }, { ...base.bindings[1], expiresAtMs: h.e.now() + 200_000 }] },
      { ...base, bindings: [{ ...base.bindings[0], nativeGeneration: 99 }, base.bindings[1]] },
      { ...base, bindings: [{ ...base.bindings[0], bootId: ID(9) }, base.bindings[1]] },
    ];
    h.setCandidates([CANDIDATE]);
    for (const v of variants) {
      h.onClaim(() => ({ json: v }));
      h.onDispatch(() => ({ json: v }));
      await h.poll();
    }
    expect(h.calls.filter((c) => c.path === "/duel-pairs/dispatch")).toHaveLength(0);
    expect(h.leases()).toHaveLength(0);
    // An authorization whose bindings differ is not a dispatch.
    h.onClaim(() => ({ json: base }));
    h.onDispatch(() => ({ json: { ...base, bindings: [base.bindings[0], { ...base.bindings[1], activityVersion: 2 }] } }));
    await h.poll();
    expect(h.leases()).toHaveLength(0);
  });

  test("revocations of cancelled plans reach the engine as the exact RevokeSoulDuel", async () => {
    const h = await setup();
    await soulForBot(h.e.ctx, 101);
    h.setRevocations([
      { lease_id: ID(41), soul_id: 1, character_guid: 101, actor_generation: 7, native_generation: 9 },
      { lease_id: ID(42), soul_id: 1, character_guid: 101, actor_generation: 6, native_generation: 9 },   // an older login
      { lease_id: ID(43), soul_id: 5, character_guid: 101, actor_generation: 7, native_generation: 9 },   // another soul
      { lease_id: ID(44), soul_id: 999, character_guid: 999, actor_generation: 1, native_generation: 3 }, // outside the cohort
    ]);
    await h.poll();
    expect(h.e.actions.filter((a) => a.kind === "bot.duel_revoke")).toEqual([
      { kind: "bot.duel_revoke", bot: 101, lease_id: ID(41), native_generation: 9 }]);
  });

  test("feature off or an inexact cohort cannot offer or dispatch; adapter.config carries the duel cohort", async () => {
    const h = await setup();
    const config = h.e.actions.find((a) => a.kind === "adapter.config")!;
    expect(config.soul_duel).toEqual({ enabled: true, guids: [101, 102] });
    await soulForBot(h.e.ctx, 101);
    await soulForBot(h.e.ctx, 102);
    const actor = sessionOf(h.e.ctx, 101)!;
    const reading = { peers: [nativeRow(101, 102, h.natives)] };
    expect(opportunities(h.e.ctx, actor, 1, BOOT, reading)).toHaveLength(1);
    process.env.AI_MMO_SOUL_AUTONOMOUS_DUEL_ENABLED = "0";
    expect(opportunities(h.e.ctx, actor, 1, BOOT, reading)).toEqual([]);
    h.onClaim(() => ({ json: pairFor(9, h.e.now() + 120_000) }));
    h.setCandidates([CANDIDATE]);
    await h.poll();
    expect(h.calls.filter((c) => c.path === "/duel-pairs/candidates" || c.path === "/duel-pairs/claim")).toHaveLength(0);
    process.env.AI_MMO_SOUL_AUTONOMOUS_DUEL_ENABLED = "1";
    process.env.AI_MMO_FIXED_COHORT_SIZE = "3";
    expect(opportunities(h.e.ctx, actor, 1, BOOT, reading)).toEqual([]);
  });
});
