import { expect, test } from "bun:test";
import { SoulLifeDecisionSchema, SoulLifeEventSchema } from "./continuous-life.ts";
import { validateDungeonConsentSet, type DungeonConsent } from "./dungeon-consent.ts";

function fixture() {
  const nowMs = 1_000_000, bootId = crypto.randomUUID(), run = `dungeon_run:${crypto.randomUUID()}`;
  const roles = ["tank", "healer", "damage", "damage", "damage"];
  const fresh = roles.map((native_role, i) => ({ character_guid: 101 + i, actor_generation: 7,
    native_generation: 22 + i, dungeon_id: 6, dungeon_map_id: 36, level: 20,
    minimum_level: 15, maximum_level: 25, team_id: 0, talent_points: 11, native_role,
    level_in_catalog_range: true, native_lock_present: false, idle_for_lfg: true,
    execution_available: false, evidence_source: "native_lfg_readiness" }));
  const approvals: DungeonConsent[] = fresh.map((row, i) => {
    const soulId = i + 1, activityId = crypto.randomUUID();
    const event = SoulLifeEventSchema.parse({ event_id: crypto.randomUUID(), soul_id: soulId,
      source: { kind: "native", identity: "worldserver.quest", boot_id: bootId }, dedupe_key: "fixture",
      kind: "quest.snapshot", actor_soul_id: soulId, actor_generation: 7,
      occurred_at_ms: nowMs - 100, observed_at_ms: nowMs - 99, audience: "self", authority: "observed",
      payload_version: 1, payload: { dungeon_observation: { ...row }, dungeon_preparation_offer: {
        run_id:run.slice(12),boot_id:bootId,dungeon_id:6,dungeon_map_id:36,window_start_ms:nowMs-100,
        expires_at_ms:nowMs+299900,members:fresh.map((observation,j)=>({soul_id:j+1,observation})),
        preparation_available:true,execution_available:false,evidence_source:"persisted_native_roster" } } });
    const decision = SoulLifeDecisionSchema.parse({ decision_id: crypto.randomUUID(), disposition: "commit",
      motivation: { change: "retain", evidence: [event.event_id] }, relationships: [], speech: null,
      activity: { activity_id: activityId, adapter: "dungeon", purpose: "Attempt one Deadmines run",
        scope: { objective: "Attempt this exact run", target_ids: [6],
          participant_soul_ids: [1, 2, 3, 4, 5].filter(id => id !== soulId),
          item_id: null, quantity: null, max_price_copper: null, constraints: [run] },
        review_after_ms: 5000, expires_after_ms: 240000 },
      attention: { routine_event_kinds: [], review_after_ms: 5000 }, rationale: "My own choice",
      evidence: [event.event_id] });
    return { soulId, activityId, activityVersion: 1, decision, event, model: "gpt-5.6-luna",
      state: "approved", committedAtMs: nowMs - 50, expiresAtMs: nowMs + 10000 };
  });
  return { nowMs, bootId, approvals, fresh: approvals.map(a => structuredClone(a.event)),
    cohort: new Set(Array.from({ length: 100 }, (_, i) => i + 1)) };
}

test("five distinct Luna preparations, separate generations and native roles never grant execution", () => {
  const f = fixture();
  expect(validateDungeonConsentSet(f)).toEqual({ lockOrder: [1, 2, 3, 4, 5],
    expiresAtMs: f.nowMs + 10000, runConstraint: f.approvals[0]!.decision.activity!.scope.constraints[0],
    dungeonId: 6, executionAvailable: false });
  const reversed = { ...f, approvals: f.approvals.slice().reverse(), fresh: f.fresh.slice().reverse() };
  expect(validateDungeonConsentSet(reversed).lockOrder).toEqual([1, 2, 3, 4, 5]);
});

test("one peer's plan, model ranking, expired approval and restart cannot replace independent consent", () => {
  for (const patch of [{ model: "jev" }, { state: "active" }, { soulId: 101 },
    { activityVersion: 0 }, { committedAtMs: 1_000_001 }, { expiresAtMs: 1_000_000 },
    { expiresAtMs: 1_400_000 }, { activityId: crypto.randomUUID() }]) {
    const f = fixture();
    Object.assign(f.approvals[2]!, patch);
    expect(() => validateDungeonConsentSet(f)).toThrow();
  }
  for (const patch of [{ nowMs: 1_005_000 }, { bootId: crypto.randomUUID() },
    { cohort: new Set(Array.from({ length: 99 }, (_, i) => i + 1)) }]) {
    expect(() => validateDungeonConsentSet({ ...fixture(), ...patch })).toThrow();
  }
  for (const key of ["soulId", "activityId"] as const) {
    const f = fixture(); (f.approvals[1] as any)[key] = f.approvals[0]![key];
    expect(() => validateDungeonConsentSet(f)).toThrow();
  }
  for (const key of ["decision_id", "event_id"] as const) {
    const f = fixture();
    if (key === "decision_id") f.approvals[1]!.decision.decision_id = f.approvals[0]!.decision.decision_id;
    else f.approvals[1]!.event.event_id = f.approvals[0]!.event.event_id;
    expect(() => validateDungeonConsentSet(f)).toThrow();
  }
  for (const count of [0, 4, 6]) {
    const f = fixture(); f.approvals = Array.from({ length: count }, (_, i) => f.approvals[i % 5]!);
    expect(() => validateDungeonConsentSet(f)).toThrow();
  }
});

test("content, roster and shared run must be the same exact finite scope for all five", () => {
  for (const patch of [{ target_ids: [7] }, { target_ids: [6, 7] }, { participant_soul_ids: [1, 2, 4] },
    { participant_soul_ids: [1, 2, 4, 4] }, { participant_soul_ids: [1, 2, 4, 101] },
    { item_id: 1 }, { quantity: 1 }, { max_price_copper: 1 }, { constraints: [] },
    { constraints: [`dungeon_run:${crypto.randomUUID()}`] }]) {
    const f = fixture(); Object.assign(f.approvals[2]!.decision.activity!.scope, patch);
    expect(() => validateDungeonConsentSet(f)).toThrow();
  }
  const f = fixture(); f.approvals[0]!.decision.activity!.expires_after_ms = 300001;
  expect(() => validateDungeonConsentSet(f)).toThrow();
});

test("native eligibility and body/actor/authority identity remain independent hard gates", () => {
  for (const patch of [{ character_guid: 999 }, { actor_generation: 8 }, { native_generation: 99 },
    { native_generation: 0 }, { level_in_catalog_range: false, level: 80 }, { native_lock_present: true },
    { idle_for_lfg: false }, { talent_points: 0 }, { native_role: "unknown" }, { native_role: "tank" },
    { team_id: 1 }, { execution_available: true }]) {
    const f = fixture(); Object.assign(f.fresh[2]!.payload.dungeon_observation as object, patch);
    expect(() => validateDungeonConsentSet(f)).toThrow();
    // Matching origin does not make genuinely ineligible native facts valid.
    f.approvals[2]!.event.payload.dungeon_observation = f.fresh[2]!.payload.dungeon_observation;
    if (!["character_guid", "actor_generation", "native_generation"].some(key => key in patch) || "native_generation" in patch && patch.native_generation === 0)
      expect(() => validateDungeonConsentSet(f)).toThrow();
  }
  for (const patch of [{ audience: "public" }, { authority: "claimed" }, { actor_soul_id: 2 },
    { source: { kind: "system", identity: "worldserver.quest", boot_id: "fixture" } }]) {
    const f = fixture(); Object.assign(f.approvals[2]!.event, patch);
    expect(() => validateDungeonConsentSet(f)).toThrow();
  }
  const f = fixture();
  (f.fresh[1]!.payload.dungeon_observation as any).character_guid = (f.fresh[0]!.payload.dungeon_observation as any).character_guid;
  expect(() => validateDungeonConsentSet(f)).toThrow();
});

test("approval age is distinct from fresh native revalidation, allowing independent model latency", () => {
  const f = fixture(); f.nowMs += 6000;
  for (const event of f.fresh) {
    event.occurred_at_ms = f.nowMs - 1; event.observed_at_ms = f.nowMs;
  }
  expect(validateDungeonConsentSet(f).executionAvailable).toBe(false);
  for (const patch of [{ observed_at_ms: f.nowMs + 1 }, { actor_generation: 8 },
    { audience: "public" }, { source: { kind: "native", identity: "worldserver.quest", boot_id: crypto.randomUUID() } }]) {
    const changed = structuredClone(f); Object.assign(changed.fresh[0]!, patch);
    expect(() => validateDungeonConsentSet(changed)).toThrow();
  }
});
