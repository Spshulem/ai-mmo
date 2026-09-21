import { expect, test } from "bun:test";
import { questProgressDelta, readExecutionExperience } from "./execution-experience.ts";

const quests = (current = 0, stage = "objectives_incomplete") => [{ id: 44, stage,
  title: "Not copied into history", progress: [{ kind: "item", slot: 1, current, required: 6 }] }];
const row = () => ({ lease_id: "fixture-lease", adapter: "quest", target_id: 44, state: "failed",
  boot_id: "boot-a", actor_generation: 1, issued_at_ms: 100, event_id: "fixture-event",
  event_kind: "quest.execution.failed", terminal_at_ms: 200, reason: "lease_expired",
  before_quests: quests(1), after_quests: quests(3), private_chat: "never include this",
});

test("progress compares the exact target and matching objective counters", () => {
  expect(questProgressDelta(quests(1), quests(3), 44)).toEqual({
    before_stage: "objectives_incomplete", after_stage: "objectives_incomplete", objective_credit_delta: 2 });
  expect(questProgressDelta(JSON.stringify(quests(3)), quests(3), 44)?.objective_credit_delta).toBe(0);
  expect(questProgressDelta(quests(3), quests(2), 44)?.objective_credit_delta).toBe(-1);
  expect(questProgressDelta(quests(6), quests(6, "ready_for_turn_in"), 44)?.after_stage).toBe("ready_for_turn_in");
  for (const after of [null, "invalid", [], [{ id: 44, stage: "objectives_incomplete", progress: [null] }],
    quests(3).map(q => ({ ...q, id: 45 })),
    quests(3).map(q => ({ ...q, progress: [{ kind: "item", slot: 1, current: 3, required: 8 }] })),
    quests(3).map(q => ({ ...q, progress: [{ kind: "item", slot: 2, current: 3, required: 6 }] })), quests(7)])
    expect(questProgressDelta(quests(1), after, 44)).toBeNull();
});

test("history is per-soul, bounded, correlated and excludes prose", async () => {
  let query = "", values: unknown[] = [];
  const db = { execute: async (sql: string, params: unknown[]) => {
    query = sql; values = params; return [Array.from({ length: 8 }, row), []];
  } };
  const history = await readExecutionExperience(db as never, 7, { bootId: "boot-a", generation: 1 });
  expect(values).toEqual([7]);
  for (const constraint of ["WHERE soul_id=?", "LIMIT 6", "e.source_kind='native'", "e.authority='observed'",
    "e.actor_soul_id=l.soul_id", "e.source_boot_id=l.boot_id", "e.actor_generation=l.actor_generation",
    "'$.execution_lease_id'", "'$.activity_id'", "'$.activity_version'"])
    expect(query).toContain(constraint);
  expect(history.attempts).toHaveLength(6);
  expect(history.attempts[0]).toMatchObject({ native_outcome: { state: "failed", reason: "lease_expired" },
    same_session_as_trigger: true, quest_progress: { objective_credit_delta: 2 } });
  expect(JSON.stringify(history)).not.toContain("never include this");
  expect(JSON.stringify(history)).not.toContain("Not copied into history");
  expect(JSON.stringify(history).length).toBeLessThan(4000);
});

test("lease expiry or mismatched event kinds never become observed success or zero progress", async () => {
  for (const change of [{ state: "expired", event_id: null }, { state: "indeterminate", event_id: null },
    { state: "completed", event_id: null }, { state: "completed", event_kind: "quest.execution.failed" }]) {
    const db = { execute: async () => [[{ ...row(), ...change }], []] };
    const value = (await readExecutionExperience(db as never, 7)).attempts[0]!;
    expect(value.native_outcome).toBeNull(); expect(value.quest_progress).toBeNull();
  }
});

test("completed recovery survives a new session as historical evidence only", async () => {
  const db = { execute: async () => [[{ ...row(), adapter: "leave_instance", state: "completed",
    event_kind: "recovery.completed", reason: "native_exit_arrival" }], []] };
  const value = (await readExecutionExperience(db as never, 7, { bootId: "boot-b", generation: 2 })).attempts[0]!;
  expect(value.native_outcome?.state).toBe("completed");
  expect(value.same_session_as_trigger).toBe(false);
  expect(value.quest_progress).toBeNull();
});
