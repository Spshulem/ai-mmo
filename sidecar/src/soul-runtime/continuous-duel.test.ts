import "../test-env.ts";
import { expect, test } from "bun:test";
import { SoulLifeDecisionSchema, SoulLifeEventSchema, validateDecisionCapabilities } from "./continuous-life.ts";
import { DuelPeerObservationSchema, duelOpportunity, validateDuelPair, validateDuelScope,
  type DuelApproval, type DuelPeerObservation } from "./continuous-duel.ts";

const now = 1_000_000;
function fixture() {
  const cohort = new Set(Array.from({ length: 100 }, (_, i) => i + 1));
  function observation(soul: number, peer: number): DuelPeerObservation {
    return { boot_id: "boot", soul_id: soul, character_guid: soul + 100, actor_generation: 2, native_generation: soul + 10,
      peer_soul_id: peer, peer_character_guid: peer + 100, peer_actor_generation: 2, peer_native_generation: peer + 10,
      map_id: 0, actor_phase_mask: 1, peer_phase_mask: 1, distance_yards: 8, observed_at_ms: now - 1000,
      outdoor_solo_bot_pair: true, execution_available: true, evidence_source: "native_duel_peer" };
  }
  const fresh: [DuelPeerObservation, DuelPeerObservation] = [observation(1, 2), observation(2, 1)];
  const approvals = fresh.map(row => {
    const event = SoulLifeEventSchema.parse({ event_id: crypto.randomUUID(), soul_id: row.soul_id,
      source: { kind: "native", identity: "worldserver.quest", boot_id: "boot" },
      dedupe_key: `duel:${row.soul_id}`, kind: "quest.snapshot", actor_soul_id: row.soul_id, actor_generation: 2,
      occurred_at_ms: now - 1000, observed_at_ms: now - 1000, audience: "self", authority: "observed",
      payload_version: 1, payload: { duel_observations: [row], available_adapters: ["duel"] } });
    const decision = SoulLifeDecisionSchema.parse({ decision_id: crypto.randomUUID(), disposition: "commit",
      motivation: { change: "retain", evidence: [event.event_id] }, relationships: [],
      activity: { activity_id: crypto.randomUUID(), adapter: "duel", purpose: "Practice with this willing peer",
        scope: { objective: "A bounded duel", target_ids: [row.peer_character_guid],
          participant_soul_ids: [row.peer_soul_id], item_id: null, quantity: null, max_price_copper: null, constraints: [] },
        review_after_ms: 30_000, expires_after_ms: 300_000 }, speech: null,
      attention: { routine_event_kinds: [], review_after_ms: 30_000 }, rationale: "Practice", evidence: [event.event_id] });
    return { soulId: row.soul_id, activityId: decision.activity!.activity_id, activityVersion: 1,
      decision, event, model: "gpt-5.6-luna", state: "approved", committedAtMs: now - 500,
      expiresAtMs: now + 200_000 } satisfies DuelApproval;
  }) as [DuelApproval, DuelApproval];
  return { approvals, fresh, cohort, bootId: "boot", nowMs: now };
}

test("duel contract accepts two independent reciprocal approvals with finite ordered claim bounds", () => {
  const f = fixture();
  expect(validateDuelPair(f)).toEqual({ expiresAtMs: now + 120_000, lockOrder: [1, 2] });
  f.approvals.reverse(); f.fresh.reverse();
  f.approvals[0].expiresAtMs = now + 10_000;
  expect(validateDuelPair(f)).toEqual({ expiresAtMs: now + 10_000, lockOrder: [1, 2] });
});

test("one soul, one plan, one decision or one event cannot impersonate mutual consent", () => {
  for (const key of ["soulId", "activityId"] as const) {
    const f = fixture(); f.approvals[1][key] = f.approvals[0][key] as never;
    expect(() => validateDuelPair(f)).toThrow("duel_independent_approval_required");
  }
  for (const key of ["decision_id", "event_id"] as const) {
    const f = fixture();
    if (key === "decision_id") f.approvals[1].decision[key] = f.approvals[0].decision[key];
    else f.approvals[1].event[key] = f.approvals[0].event[key];
    expect(() => validateDuelPair(f)).toThrow("duel_independent_approval_required");
  }
});

test("JEV, stale boot, uncommitted plans and outside-cohort peers cannot authorize a duel", () => {
  for (const mutate of [
    (f: ReturnType<typeof fixture>) => { f.approvals[1].model = "jev"; },
    (f: ReturnType<typeof fixture>) => { f.approvals[1].decision.disposition = "propose"; },
    (f: ReturnType<typeof fixture>) => { f.approvals[1].event.source.boot_id = "old-boot"; },
    (f: ReturnType<typeof fixture>) => { f.cohort.delete(2); f.cohort.add(101); },
    (f: ReturnType<typeof fixture>) => { f.approvals[1].decision.evidence = [crypto.randomUUID()]; },
  ]) { const f = fixture(); mutate(f); expect(() => validateDuelPair(f)).toThrow(); }
  const f = fixture(); f.cohort.delete(100);
  expect(() => validateDuelPair(f)).toThrow("duel_rollout_invalid");
});

test("claim rechecks freshness, body identity, both generations, map and phase without renewal", () => {
  for (const change of [{ observed_at_ms: now - 5001 }, { observed_at_ms: now + 1 },
    { boot_id: "old-boot" }, { character_guid: 999 }, { native_generation: 99 }, { actor_generation: 3 },
    { peer_native_generation: 99 }, { peer_actor_generation: 3 }, { map_id: 1 }, { actor_phase_mask: 3 },
    { distance_yards: 16 }, { execution_available: false }, { outdoor_solo_bot_pair: false }]) {
    const f = fixture(); Object.assign(f.fresh[0], change);
    expect(() => validateDuelPair(f)).toThrow();
  }
  for (const change of [{ expiresAtMs: now }, { expiresAtMs: now + 400_000 },
    { committedAtMs: now + 1 }, { committedAtMs: now - 2000 }, { activityVersion: 0 }]) {
    const f = fixture(); Object.assign(f.approvals[0], change);
    expect(() => validateDuelPair(f)).toThrow();
  }
});

test("native peer scope cannot expand to arbitrary humans, multiple peers or economic effects", () => {
  const f = fixture(); const a = f.approvals[0];
  expect(validateDuelScope(a.decision, a.event)).toEqual(f.fresh[0]);
  expect(() => validateDecisionCapabilities(a.decision, a.event)).not.toThrow();
  for (const change of [{ target_ids: [103] }, { target_ids: [102, 103] },
    { participant_soul_ids: [] }, { participant_soul_ids: [2, 3] }, { participant_soul_ids: [3] },
    { item_id: 1 }, { quantity: 1 }, { max_price_copper: 0 }]) {
    const scope = { ...a.decision.activity!.scope, ...change };
    expect(() => validateDuelScope({ ...a.decision, activity: { ...a.decision.activity!, scope } }, a.event)).toThrow();
    expect(() => validateDecisionCapabilities({ ...a.decision, activity: { ...a.decision.activity!, scope } }, a.event)).toThrow();
  }
  expect(duelOpportunity({ ...a.event, source: { ...a.event.source, kind: "human" } }, 102)).toBeNull();
  expect(DuelPeerObservationSchema.safeParse({ ...f.fresh[0], peer_character_guid: 101 }).success).toBe(false);
  expect(DuelPeerObservationSchema.safeParse({ ...f.fresh[0], peer_phase_mask: 2 }).success).toBe(false);
});

test("two individually approved plans still must describe the same reciprocal native pair", () => {
  const f = fixture();
  const row = { ...f.fresh[1], peer_soul_id: 3, peer_character_guid: 103, peer_native_generation: 13 };
  f.fresh[1] = row;
  f.approvals[1].event.payload.duel_observations = [row];
  f.approvals[1].decision.activity!.scope.target_ids = [103];
  f.approvals[1].decision.activity!.scope.participant_soul_ids = [3];
  expect(() => validateDuelPair(f)).toThrow("duel_reciprocal_pair_required");
});
