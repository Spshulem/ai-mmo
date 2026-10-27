import { expect, test } from "bun:test";
import { inspectQuestLifecycles, QUEST_LIFECYCLE_SQL, summarizeQuestLifecycles } from "./quest-lifecycle.ts";

function fixture() {
  const boot = crypto.randomUUID(), lease = crypto.randomUUID(), activity = crypto.randomUUID();
  const decision = crypto.randomUUID(), trigger = crypto.randomUUID(), event = crypto.randomUUID();
  const scope = { objective: "Finish this quest", target_ids: [44], participant_soul_ids: [],
    item_id: null, quantity: null, max_price_copper: null, constraints: [] };
  const row: Record<string, any> = { lease_id: lease, activity_id: activity, activity_version: 1,
    adapter: "quest", state: "completed", soul_id: 1, character_guid: 101, target_id: 44, boot_id: boot,
    actor_generation: 7, issued_ms: 2000, expiry_ms: 62000, consent_ms: 1500,
    decision_id: decision, parent_id: decision, plan_scope: scope,
    consent_json: { decision_id: decision, disposition: "commit", motivation: { change: "retain", evidence: [trigger] },
      relationships: [], activity: { activity_id: activity, adapter: "quest", purpose: "Finish this quest",
        scope, review_after_ms: 30000, expires_after_ms: 60000 }, speech: null,
      attention: { routine_event_kinds: [], review_after_ms: 30000 }, rationale: "Quest", evidence: [trigger] },
    trigger_id: trigger, trigger_ms: 1000, trigger_boot: boot, trigger_actor: 1, trigger_generation: 7,
    trigger_source: "worldserver.quest", trigger_kind: "native", trigger_authority: "observed",
    acceptance: { at: 3000, guid: 101 }, terminal_id: event, terminal_kind: "quest.completed",
    terminal_source: "worldserver.quest", terminal_source_kind: "native", terminal_audience: "self",
    terminal_boot: boot, terminal_actor: 1, terminal_generation: 7, terminal_authority: "observed",
    terminal_ms: 30000, terminal_observed_ms: 31000, event_lease_id: lease, event_activity_id: activity,
    event_activity_version: 1, event_quest_id: 44, reward_source: "native_quest_reward",
    reward_witness: { lease_id: lease, quest_id: 44, character_guid: 101, actor_generation: 7, boot_id: boot,
      objective_complete_at_ms: 29000, reward_observed_at_ms: 30000, level: 12, xp: 500,
      rewarded: true, evidence_source: "native_owned_quest_reward" },
    reassessed_ms: 32000, retained_rewarded: 1, persisted_level: 12, persisted_xp: 500 };
  return { row, window: { fromMs: 0, toMs: 100000, bootId: boot, cohort: Array.from({ length: 100 }, (_, i) => i + 1) } };
}

test("joins native acquisition, objective completion, reward, retained state and own reassessment", () => {
  const { row, window } = fixture();
  const result = summarizeQuestLifecycles([row], window);
  expect(result).toMatchObject({ native_acquisitions: 1, native_objective_completions: 1, native_rewards: 1,
    retained_reward_progression: 1, reward_reassessments: 1, joined_reassessed_lifecycles: 1,
    lifecycle_certified: true, truncated: false, rejected_witnesses: 0 });
  expect(result.evidence[0]?.reward_event_id).toBe(row.terminal_id);
  expect(JSON.stringify(result)).not.toContain("rationale");
});

test("plans, reward rows, snapshots, failed terminals and mismatched authority cannot certify a quest", () => {
  for (const mutation of [
    (r: any) => r.acceptance = null, (r: any) => r.acceptance.guid++, (r: any) => r.acceptance.at = 61500,
    (r: any) => r.acceptance.at = 1000, (r: any) => r.state = "failed", (r: any) => r.terminal_id = null,
    (r: any) => r.terminal_kind = "quest.snapshot", (r: any) => r.terminal_actor++,
    (r: any) => r.terminal_boot = crypto.randomUUID(), (r: any) => r.terminal_generation++,
    (r: any) => r.terminal_source_kind = "system", (r: any) => r.terminal_audience = "public",
    (r: any) => r.terminal_authority = "claimed", (r: any) => r.event_lease_id = crypto.randomUUID(),
    (r: any) => r.event_activity_id = crypto.randomUUID(), (r: any) => r.event_activity_version++,
    (r: any) => r.event_quest_id++, (r: any) => r.reward_source = "inferred",
    (r: any) => r.reward_witness = null, (r: any) => r.reward_witness.character_guid++,
    (r: any) => r.reward_witness.actor_generation++, (r: any) => r.reward_witness.boot_id = crypto.randomUUID(),
    (r: any) => r.reward_witness.rewarded = false, (r: any) => r.reward_witness.objective_complete_at_ms = 1999,
    (r: any) => r.reward_witness.objective_complete_at_ms = 31000, (r: any) => r.expiry_ms = 30999,
    (r: any) => r.reward_witness.reward_observed_at_ms++, (r: any) => r.retained_rewarded = 0,
    (r: any) => r.persisted_xp = 499, (r: any) => r.persisted_level = 11,
    (r: any) => r.reassessed_ms = null, (r: any) => r.reassessed_ms = 30000,
    (r: any) => r.reassessed_ms = 100001, (r: any) => r.consent_json.disposition = "defer",
    (r: any) => r.consent_json.evidence = [], (r: any) => r.parent_id = crypto.randomUUID(),
    (r: any) => r.plan_scope = { ...r.plan_scope, target_ids: [45] }, (r: any) => r.trigger_actor++,
    (r: any) => r.trigger_source = "untrusted", (r: any) => r.trigger_generation++,
    (r: any) => r.consent_ms = 2001, (r: any) => r.consent_ms = 999,
  ]) { const { row, window } = fixture(); mutation(row);
    expect(summarizeQuestLifecycles([row], window).lifecycle_certified).toBe(false); }
});

test("multi-lease lifecycle requires independent exact choices, same body and every stage reassessed", () => {
  const f = fixture(), reward = structuredClone(f.row), acquired = structuredClone(f.row);
  acquired.state = "failed"; acquired.terminal_kind = "quest.execution.failed"; acquired.reward_witness = null; acquired.terminal_ms = 8000;
  acquired.terminal_observed_ms = 8100; acquired.reassessed_ms = 8200; acquired.expiry_ms = 9000;
  reward.lease_id = crypto.randomUUID(); reward.activity_id = crypto.randomUUID(); reward.decision_id = crypto.randomUUID();
  reward.parent_id = reward.decision_id; reward.consent_json.decision_id = reward.decision_id;
  reward.consent_json.activity.activity_id = reward.activity_id; reward.event_activity_id = reward.activity_id;
  reward.event_lease_id = reward.lease_id; reward.reward_witness.lease_id = reward.lease_id;
  reward.issued_ms = 10000; reward.consent_ms = 9500; reward.trigger_ms = 9000; reward.acceptance = null;
  expect(summarizeQuestLifecycles([acquired, reward], f.window).lifecycle_certified).toBe(true);
  for (const change of [{ character_guid: 102 }, { actor_generation: 8 }, { reassessed_ms: null }, { event_lease_id: crypto.randomUUID() },
    { target_id: 45 }, { boot_id: crypto.randomUUID() }])
    expect(summarizeQuestLifecycles([{ ...acquired, ...change }, reward], f.window).lifecycle_certified).toBe(false);
});

test("level rollover retains progression but duplicate/truncated evidence is never a full pass", () => {
  const { row, window } = fixture(); row.persisted_level = 13; row.persisted_xp = 0;
  expect(summarizeQuestLifecycles([row], window).lifecycle_certified).toBe(true);
  expect(summarizeQuestLifecycles([row, row], window).lifecycle_certified).toBe(false);
  expect(summarizeQuestLifecycles(Array(1001).fill(row), window).lifecycle_certified).toBe(false);
  expect(summarizeQuestLifecycles([], window)).toMatchObject({ lifecycle_certified: false, native_rewards: 0 });
});

test("bounded read joins native identity and persisted reward without executing gameplay", async () => {
  const { row, window } = fixture(); let values: unknown;
  const db = { query: async (sql: string, params: unknown) => { expect(sql).toBe(QUEST_LIFECYCLE_SQL); values = params; return [[row], []]; } };
  expect((await inspectQuestLifecycles(db as never, window)).lifecycle_certified).toBe(true);
  expect(values).toEqual([window.toMs, window.bootId, window.cohort, window.fromMs, window.toMs]);
  for (const required of ["LIMIT 1001", "a.actor_soul_id=l.soul_id", "a.actor_generation=l.actor_generation",
    "a.source_boot_id=l.boot_id", "a.authority='observed'", "r.soul_id=l.soul_id", "r.model='gpt-5.6-luna'",
    "JSON_CONTAINS", "character_queststatus_rewarded", "q.guid=l.character_guid AND q.quest=l.target_id"])
    expect(QUEST_LIFECYCLE_SQL).toContain(required);
  expect(QUEST_LIFECYCLE_SQL).not.toMatch(/\b(INSERT|UPDATE|DELETE|CALL)\b/);
  for (const change of [{ cohort: [] }, { cohort: Array(100).fill(1) }, { bootId: "bad" }, { fromMs: -86400000 }]) {
    let called = false;
    const unused = { query: async () => { called = true; return [[], []]; } };
    await expect(inspectQuestLifecycles(unused as never, { ...window, ...change })).rejects.toThrow("invalid_quest_window");
    expect(called).toBe(false);
  }
});

test("malformed optional data remains a gap rather than crashing the monitor", () => {
  for (const change of [{ acceptance: "broken" }, { reward_witness: "broken" }, { consent_json: "broken" },
    { persisted_xp: null }, { persisted_xp: 4294967296 }, { character_guid: null }]) {
    const { row, window } = fixture();
    expect(summarizeQuestLifecycles([{ ...row, ...change }], window).lifecycle_certified).toBe(false);
  }
});
