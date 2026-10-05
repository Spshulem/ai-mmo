import "../test-env.ts";
import { expect, test } from "bun:test";
import { SoulLifeEventSchema, SoulLifeDecisionSchema, validateDecisionCapabilities } from "./continuous-life.ts";
import { PartyDepartureObservationSchema, partyDepartureOpportunity, validatePartyDepartureScope,
  validatePartyDepartureTerminal, validatePartyDepartureClaim } from "./party-departure.ts";

function fixture() {
  const boot = crypto.randomUUID(), now = 1_000_000;
  const origin = PartyDepartureObservationSchema.parse({ boot_id: boot, soul_id: 1, character_guid: 101,
    actor_generation: 7, native_generation: 9, group_guid: 55, map_id: 189, instance_id: 88, phase_mask: 1,
    member_count: 5, lfg_party: true, deserter_possible: true,
    observed_at_ms: now, execution_available: true, evidence_source: "native_party_departure_opportunity" });
  const event = SoulLifeEventSchema.parse({ event_id: crypto.randomUUID(), soul_id: 1,
    source: { kind: "native", identity: "worldserver.quest", boot_id: boot }, dedupe_key: "party:observation",
    kind: "quest.snapshot", actor_soul_id: 1, actor_generation: 7, occurred_at_ms: now, observed_at_ms: now,
    audience: "self", authority: "observed", payload_version: 1,
    payload: { party_departure: origin, available_adapters: ["leave_party"] } });
  const decision = SoulLifeDecisionSchema.parse({ decision_id: crypto.randomUUID(), disposition: "commit",
    motivation: { change: "retain", evidence: [event.event_id] }, relationships: [], speech: null,
    activity: { activity_id: crypto.randomUUID(), adapter: "leave_party", purpose: "Leave my current party and reassess.",
      scope: { objective: "Leave only my own membership", target_ids: [55], participant_soul_ids: [],
        item_id: null, quantity: null, max_price_copper: null, constraints: ["normal_native_deserter_penalty"] }, review_after_ms: 5000, expires_after_ms: 30000 },
    attention: { routine_event_kinds: [], review_after_ms: 5000 }, rationale: "Reassess after leaving.", evidence: [event.event_id] });
  const leaseId = crypto.randomUUID(), activityId = decision.activity!.activity_id;
  const receipt = { lease_id: leaseId, boot_id: boot, character_guid: 101, native_generation: 9, group_guid: 55,
    map_id: 189, instance_id: 88, phase_mask: 1, member_count_before: 5, member_count_after: 4,
    admitted_at_ms: now + 100, departed_at_ms: now + 101, expires_at_ms: now + 30000,
    phase: "completed", reason: "native_self_departure", own_membership_removed: true,
    travel: null, deserter_applied: false, arrival: { map_id: 189, instance_id: 88, x: 0, y: 0, z: 0 },
    peers_retained: true, evidence_source: "native_party_membership_transition" } as const;
  const terminal = { ...event, event_id: crypto.randomUUID(), kind: "party.departed", occurred_at_ms: now + 102,
    observed_at_ms: now + 103, payload: { execution_lease_id: leaseId, activity_id: activityId, activity_version: 1,
      party_departure_receipt: receipt } };
  return { origin, event, decision, receipt, terminal, input: { event: terminal, origin, leaseId, activityId,
    activityVersion: 1, issuedAtMs: now + 50, expiresAtMs: now + 30000 } };
}

test("self-only departure scope cannot become peer removal, disbanding or economic authority", () => {
  const f = fixture();
  expect(partyDepartureOpportunity(f.event)).toEqual(f.origin);
  expect(validatePartyDepartureScope(f.decision, f.event)).toEqual(f.origin);
  expect(() => validateDecisionCapabilities(f.decision, f.event)).not.toThrow();
  for (const change of [{ target_ids: [56] }, { target_ids: [55, 56] }, { participant_soul_ids: [2] },
    { item_id: 6948 }, { quantity: 1 }, { max_price_copper: 0 }]) {
    expect(() => validateDecisionCapabilities({ ...f.decision, activity: { ...f.decision.activity!,
      scope: { ...f.decision.activity!.scope, ...change } } }, f.event)).toThrow();
  }
});

test("native LFG entry-point travel requires explicit consent and an exact observed arrival", () => {
  const f = fixture();
  const travel = { map_id: 0, instance_id: 0 as const, x: 10, y: 20, z: 30, orientation: 1,
    method: "normal_native_entry_point" as const };
  const origin = { ...f.origin, travel }, event = { ...f.event, payload: { ...f.event.payload, party_departure: origin } };
  expect(() => validatePartyDepartureScope(f.decision, event)).toThrow();
  const decision = { ...f.decision, activity: { ...f.decision.activity!, scope: { ...f.decision.activity!.scope,
    constraints: ["normal_native_entry_point_travel", "normal_native_deserter_penalty"] } } };
  expect(validatePartyDepartureScope(decision, event)).toEqual(origin);
  const receipt = { ...f.receipt, travel, deserter_applied: true, arrival: { map_id: 0, instance_id: 0, x: 10, y: 20, z: 30 } };
  const input = { ...f.input, origin, event: { ...f.terminal, payload: { ...f.terminal.payload, party_departure_receipt: receipt } } };
  expect(validatePartyDepartureTerminal(input)).toEqual(receipt);
  for (const arrival of [{ ...receipt.arrival, map_id: 1 }, { ...receipt.arrival, instance_id: 88 }, { ...receipt.arrival, x: 13 }])
    expect(() => validatePartyDepartureTerminal({ ...input, event: { ...input.event,
      payload: { ...input.event.payload, party_departure_receipt: { ...receipt, arrival } } } })).toThrow();
  expect(() => validatePartyDepartureTerminal({ ...input, event: { ...input.event,
    payload: { ...input.event.payload, party_departure_receipt: { ...receipt, travel: { ...travel, x: 11 } } } } })).toThrow();
  expect(() => validatePartyDepartureScope({ ...decision, activity: { ...decision.activity,
    scope: { ...decision.activity.scope, constraints: ["normal_native_entry_point_travel"] } } }, event)).toThrow();
  const claim = { decision, event, model: "gpt-5.6-luna", fresh: origin, bootId: origin.boot_id,
    cohort: new Set(Array.from({length:100},(_,i)=>i+1)), committedAtMs: 1_000_001,
    expiresAtMs: 1_030_000, nowMs: 1_000_002 };
  expect(validatePartyDepartureClaim(claim).origin.travel).toEqual(travel);
  for (const changed of [null, {...travel,x:11}, {...travel,map_id:1}, {...travel,orientation:2}])
    expect(() => validatePartyDepartureClaim({...claim,fresh:{...origin,travel:changed}})).toThrow();
});

test("group rows and stale observations cannot mint a self-departure opportunity", () => {
  const f = fixture();
  for (const change of [{ group_guid: 0 }, { member_count: 2 }, { member_count: 41 },
    { actor_generation: 8 }, { boot_id: crypto.randomUUID() }, { soul_id: 2 },
    { execution_available: false }, { observed_at_ms: 1 }]) {
    expect(partyDepartureOpportunity({ ...f.event, payload: { ...f.event.payload,
      party_departure: { ...f.origin, ...change } } })).toBeNull();
  }
  expect(partyDepartureOpportunity({ ...f.event, source: { ...f.event.source, kind: "system" } })).toBeNull();
  expect(partyDepartureOpportunity({ ...f.event, authority: "claimed" })).toBeNull();
});

test("only exact leased native self-removal with retained peers is a terminal departure", () => {
  const f = fixture();
  expect(validatePartyDepartureTerminal(f.input)).toEqual(f.receipt);
  for (const change of [{ lease_id: crypto.randomUUID() }, { boot_id: crypto.randomUUID() },
    { character_guid: 102 }, { native_generation: 10 }, { group_guid: 56 }, { map_id: 0 }, { instance_id: 0 },
    { phase_mask: 2 }, { member_count_before: 6 }, { member_count_after: 0 }, { member_count_after: 3 },
    { admitted_at_ms: 1_000_049 }, { departed_at_ms: 1_030_000 }, { expires_at_ms: 1_030_001 },
    { own_membership_removed: false }, { peers_retained: false }, { evidence_source: "group_row" }]) {
    expect(() => validatePartyDepartureTerminal({ ...f.input, event: { ...f.terminal,
      payload: { ...f.terminal.payload, party_departure_receipt: { ...f.receipt, ...change } } } })).toThrow();
  }
  for (const change of [{ kind: "dungeon.completed" }, { actor_generation: 8 }, { actor_soul_id: 2 },
    { soul_id: 2 }, { occurred_at_ms: 1_030_000 }, { occurred_at_ms: 1_000_100 }]) {
    expect(() => validatePartyDepartureTerminal({ ...f.input, event: { ...f.terminal, ...change } })).toThrow();
  }
});

test("initial departure consent belongs to Luna and cannot escape the fixed cohort or fresh native scope", () => {
  const f = fixture();
  const claim = { decision: f.decision, event: f.event, model: "gpt-5.6-luna", fresh: f.origin,
    bootId: f.origin.boot_id, cohort: new Set(Array.from({ length: 100 }, (_, i) => i + 1)),
    committedAtMs: 1_000_001, expiresAtMs: 1_030_000, nowMs: 1_000_002 };
  expect(validatePartyDepartureClaim(claim).expiresAtMs).toBe(1_030_000);
  for (const change of [{ model: "jev" }, { bootId: crypto.randomUUID() }, { nowMs: 1_006_000 },
    { committedAtMs: 999_999 }, { expiresAtMs: 1_000_002 }, { expiresAtMs: 1_030_002 },
    { decision: { ...f.decision, disposition: "propose" as const } },
    { cohort: new Set(Array.from({ length: 100 }, (_, i) => i + 2)) }]) {
    expect(() => validatePartyDepartureClaim({ ...claim, ...change })).toThrow();
  }
  for (const change of [{ group_guid: 56 }, { character_guid: 102 }, { native_generation: 10 },
    { actor_generation: 8 }, { map_id: 0 }, { instance_id: 0 }, { phase_mask: 2 }, { member_count: 4 },
    { lfg_party: false }, { deserter_possible: false }]) {
    expect(() => validatePartyDepartureClaim({ ...claim, fresh: { ...f.origin, ...change } })).toThrow();
  }
});
