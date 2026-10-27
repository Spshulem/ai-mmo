import "../test-env.ts";
import { expect, test } from "bun:test";
import { SoulLifeDecisionSchema, SoulLifeEventSchema, validateDecisionCapabilities } from "./continuous-life.ts";
import { lifeJudgment } from "./judgment.ts";
import { recoveryOpportunity } from "./recovery.ts";
import { ContinuousLifeStore } from "./continuous-life-store.ts";
import { hydrateNativeQuestTargets } from "./continuous-life-route.ts";

const body = { map_id: 189, instance_id: 321, generation: 2, native_generation: 7, home_map_id: 0,
  in_dungeon: true, grouped: false, can_return_home: true, at_home: false };
const event = SoulLifeEventSchema.parse({ event_id: crypto.randomUUID(), soul_id: 7,
  source: { kind: "native", identity: "worldserver.quest", boot_id: crypto.randomUUID() },
  dedupe_key: "recovery-fixture", kind: "quest.snapshot", actor_soul_id: 7, actor_generation: 2,
  occurred_at_ms: 100, observed_at_ms: 100, audience: "self", authority: "observed", payload_version: 1,
  payload: { recovery: body, available_adapters: ["return_home"], eligible_target_ids: [] } });
const claim = { inbox_id: 1, claim_token: crypto.randomUUID(), expected_state_version: 1,
  expected_motivation_version: 1, event, awareness: { motivation: { summary: "Explore with others." } } };
const choice = (source: typeof event = event, adapter: "return_home" | "leave_instance" = "return_home") => {
  const recovery = source.payload.recovery as typeof body & { exit?: { trigger_id: number } };
  return SoulLifeDecisionSchema.parse({ decision_id: crypto.randomUUID(), disposition: "commit",
    motivation: { change: "retain", evidence: [source.event_id] }, relationships: [],
    activity: { activity_id: crypto.randomUUID(), purpose: "Leave the observed instance.", adapter,
      scope: { objective: "Leave the observed instance.",
        target_ids: adapter === "return_home" ? [recovery.instance_id] : [recovery.instance_id, recovery.exit!.trigger_id],
        participant_soul_ids: [], item_id: adapter === "return_home" ? 6948 : null,
        quantity: adapter === "return_home" ? 1 : null, max_price_copper: null, constraints: [] },
      review_after_ms: 60_000, expires_after_ms: 300_000 }, speech: null,
    attention: { routine_event_kinds: [], review_after_ms: 60_000 },
    rationale: "The observed instance recovery supports this bounded exit.", evidence: [source.event_id] });
};

test("new recovery plans stay with Luna while native scope validation remains exact", () => {
  expect(lifeJudgment(claim, crypto.randomUUID(), crypto.randomUUID())).toBeNull();
  const value = choice();
  expect(value.activity?.scope).toMatchObject({ target_ids: [321], item_id: 6948, quantity: 1 });
  expect(() => validateDecisionCapabilities(value, event)).not.toThrow();
  expect(recoveryOpportunity({ ...event, kind: "recovery.completed" })).toBeNull();
});

test("requires native self evidence, readiness, matching generation and exact item/instance scope", () => {
  for (const patch of [{ grouped: true }, { can_return_home: false }, { in_dungeon: false }, { generation: 99 }, { instance_id: 0 }]) {
    const other = { ...event, payload: { ...event.payload, recovery: { ...body, ...patch } } };
    expect(recoveryOpportunity(other)).toBeNull();
    expect(() => validateDecisionCapabilities(choice(), other)).toThrow();
  }
  expect(recoveryOpportunity({ ...event, authority: "claimed" })).toBeNull();
  expect(recoveryOpportunity({ ...event, source: { ...event.source, identity: "chat" } })).toBeNull();
  for (const patch of [{ target_ids: [322] }, { target_ids: [321, 322] }, { item_id: 1 },
    { participant_soul_ids: [8] }, { quantity: 2 }, { max_price_copper: 1 }]) {
    const value = choice(); Object.assign(value.activity!.scope, patch);
    expect(() => validateDecisionCapabilities(value, event)).toThrow("recovery_scope_not_observed");
  }
});

test("an instanced actor is not offered unexecutable quest plans", async () => {
  const db = { execute: async () => [[{ quest: 44, status: 3, title: "Held quest" }], []] };
  const hydrated = await hydrateNativeQuestTargets(db as never, event);
  expect(hydrated.payload.available_adapters).toEqual(["return_home"]);
  expect(hydrated.payload.eligible_target_ids).toEqual([]);
  const unavailable = await hydrateNativeQuestTargets(db as never, { ...event,
    payload: { recovery: { ...body, can_return_home: false } } });
  expect(unavailable.payload.available_adapters).toEqual([]);
});

test("claim rechecks generations, instance and home before a 60 second lease", async () => {
  let inserted = 0;
  const connection = { beginTransaction: async () => {}, commit: async () => {}, rollback: async () => {}, release: () => {},
    execute: async (sql: string, args: unknown[]) => {
      if (sql.includes("FROM soul_native_runtime")) return [[{ boot_id: event.source.boot_id }]];
      if (sql.includes("FROM soul_activity_plan a")) return [[{ activity_id: crypto.randomUUID(), version: 1,
        parent_decision_id: crypto.randomUUID(), scope_json: choice().activity!.scope,
        expires_at: new Date(Date.now() + 60000), source_boot_id: event.source.boot_id, actor_generation: 2,
        character_guid: 101, payload_json: event.payload }]];
      if (sql.includes("FROM soul_activity_execution_lease WHERE activity_id")) return [[]];
      if (sql.includes("INSERT INTO soul_activity_execution_lease")) {
        inserted++; expect(args[5]).toBe("return_home"); expect(args.at(-1)).toBe(60);
      }
      if (sql.includes("UNIX_TIMESTAMP(expires_at)")) return [[{ expires_at_ms: Date.now() + 60000 }]];
      if (sql.includes("character_queststatus")) throw new Error("instance id must not be queried as a quest");
      return [{ affectedRows: 1 }];
    } };
  const store = new ContinuousLifeStore({ getConnection: async () => connection } as never);
  const input = { soul_id: 7, boot_id: event.source.boot_id, actor_generation: 2, character_guid: 101, recovery: body };
  expect((await store.claimQuestExecution(input)).adapter).toBe("return_home");
  for (const patch of [{ instance_id: 322 }, { grouped: true }, { native_generation: 8 }, { home_map_id: 1 }, { can_return_home: false }])
    await expect(store.claimQuestExecution({ ...input, recovery: { ...body, ...patch } })).rejects.toThrow("execution_target_stale");
  expect(inserted).toBe(1);
});

test("a soul without a hearthstone can choose only the observed walking exit", async () => {
  const observed = { ...event, payload: { recovery: { ...body, can_return_home: false,
    exit: { trigger_id: 9, destination_map_id: 0, distance_yards: 150 } }, available_adapters: ["leave_instance"] } };
  expect(lifeJudgment({ ...claim, event: observed }, crypto.randomUUID(), crypto.randomUUID())).toBeNull();
  expect(recoveryOpportunity(observed)).toBeNull();
  expect(recoveryOpportunity(observed, "leave_instance")).not.toBeNull();
  const value = choice(observed, "leave_instance");
  expect(value.activity?.scope).toMatchObject({ target_ids: [321, 9], item_id: null, quantity: null });
  expect(() => validateDecisionCapabilities(value, observed)).not.toThrow();
  const db = { execute: async () => [[], []] };
  expect((await hydrateNativeQuestTargets(db as never, observed)).payload.available_adapters).toEqual(["leave_instance"]);
  value.activity!.scope.target_ids[1] = 10;
  expect(() => validateDecisionCapabilities(value, observed)).toThrow("recovery_scope_not_observed");
});
