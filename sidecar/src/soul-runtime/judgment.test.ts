import "../test-env.ts";
import { describe, expect, test } from "bun:test";
import { authorityJudgment, inspectJudgmentOutcomes, lifeJudgment, judge, recordJudgment, type JudgmentInput } from "./judgment.ts";
import { JEV_MODEL, jevBody, type JevResponse } from "../jev.ts";
import { validateChoice, type AuthorityRequest } from "./authority.ts";
import { validateDecisionCapabilities, validateDecisionForEvent } from "./continuous-life.ts";
import type { LifeClaim } from "./continuous-life-store.ts";
import { appraiseNextLifeEvent } from "./continuous-life-route.ts";

const input: JudgmentInput<string> = { soulId: 7, decisionId: crypto.randomUUID(), path: "life", state: {},
  candidates: { wait: { description: "Wait", value: "wait" }, reflect: { description: "Reflect", value: null } }, comparable: v => v };
const config = { mode: "hybrid" as const, samplePercent: 100, cohort: [7], minimumConfidence: 0.9 };
const output = (): JevResponse => ({ model: JEV_MODEL, latencyMs: 100, usage: { input_tokens: 900, output_tokens: 40 }, answers: {
  action: { type: "choice", choice: "wait", confidence: 0.96, probabilities: { wait: 0.98, reflect: 0.02 } },
  revise: { type: "noul", noul: 0.01 }, reflect: { type: "noul", noul: 0.01 },
} });
const claim = (): LifeClaim => ({ inbox_id: 1, claim_token: crypto.randomUUID(), expected_state_version: 1,
  expected_motivation_version: 1, awareness: { motivation: { summary: "Explore" },
    current_activity: { activity_id: crypto.randomUUID(), state: "active", expires_at: new Date(Date.now() + 60_000).toISOString() } },
  event: { event_id: crypto.randomUUID(), soul_id: 7, source: { kind: "native", identity: "worldserver.quest", boot_id: "boot" },
    kind: "quest.snapshot", dedupe_key: "fixture", actor_soul_id: 7, actor_generation: 1, authority: "observed", audience: "self",
    occurred_at_ms: Date.now(), observed_at_ms: Date.now(), payload_version: 1,
    payload: { eligible_target_ids: [44], available_adapters: ["quest"], eligible_quests: [
      { id: 44, title: "A native quest", objectives: "Collect the requested supplies" },
      { id: 999, title: "Injected unavailable quest" },
    ] } } });

describe("soul judgment routing", () => {
  test("shadow and an unenrolled hybrid soul cannot override Luna", async () => {
    for (const c of [{ ...config, mode: "shadow" as const }, { ...config, cohort: [] }]) {
      const result = await judge(input, async () => output(), c);
      expect(result!.value).toBeNull(); expect(result!.observation.eligible).toBe(true);
      expect(result!.observation.selected).toBe(false);
    }
    expect((await judge(input, async () => output(), config))!.value).toBe("wait");
  });
  test("off mode and unsampled souls never call the provider", async () => {
    const fail = async () => { throw new Error("unexpected inference"); };
    expect(await judge(input, fail, { ...config, mode: "off" })).toBeNull();
    expect(await judge(input, fail, { ...config, mode: "shadow", samplePercent: 0 })).toBeNull();
  });
  test("uncertainty, revision, reflection and provider failures return to reasoning", async () => {
    for (const field of ["confidence", "probability", "revision", "reflection", "reflect_choice"]) {
      const answer = output();
      if (field === "confidence") answer.answers.action.confidence = 0.8;
      if (field === "probability") answer.answers.action.probabilities.wait = 0.8;
      if (field === "revision") answer.answers.revise.noul = 0.11;
      if (field === "reflection") answer.answers.reflect.noul = 0.11;
      if (field === "reflect_choice") answer.answers.action.choice = "reflect";
      expect((await judge(input, async () => answer, config))!.value).toBeNull();
    }
    expect((await judge(input, async () => { throw new Error("private provider detail"); }, config))!.observation.status).toBe("error");
  });
  test("native life judgment retains context but offers only existing-plan choices", () => {
    const c = claim();
    c.awareness.player_profile = { preferred_content: ["pvp", "professions"], competitiveness: 68 };
    c.awareness.execution_experience = { attempts: [{ adapter: "quest", target_id: 44,
      native_outcome: { state: "failed", reason: "lease_expired" }, quest_progress: { objective_credit_delta: 0 } }] };
    const proposed = lifeJudgment(c, crypto.randomUUID(), crypto.randomUUID())!;
    expect((proposed.state as { awareness: { motivation: unknown } }).awareness.motivation).toEqual(c.awareness.motivation);
    expect(JSON.stringify(proposed.state)).toContain("execution_experience");
    // History informs the model; code does not blacklist the observed target.
    expect(Object.keys(proposed.candidates)).toEqual(["continue", "cancel", "reflect"]);
    for (const name of ["continue", "cancel"]) {
      const action = proposed.candidates[name]!.value!;
      expect(() => validateDecisionCapabilities(action, c.event)).not.toThrow();
      expect(() => validateDecisionForEvent(action, c.event)).not.toThrow();
      expect(action.activity).toBeNull();
      expect(action.speech).toBeNull();
    }
  });
  test("twenty observed quest options fit a bounded JEV request without losing progress facts", () => {
    const c = claim();
    const quests = Array.from({ length: 20 }, (_, i) => ({ id: i + 1,
      title: `Quest ${i + 1}`, objectives: "Collect nearby supplies. ".repeat(40),
      stage: "objectives_incomplete", quest_level: 35,
      objective_route_hint: { kind: "unfinished_creature_objective", native_selection_radius_yards: 1500,
        nearest_known_spawn_yards: null, source: "persisted_same_map_spawn_hint", native_path_verified: false },
      progress: [{ kind: "item", slot: 1, current: i, required: 20 }],
    }));
    c.event.payload.eligible_quests = quests;
    c.event.payload.eligible_target_ids = quests.map(q => q.id);
    c.awareness.identity = { persona: "A deliberate explorer. ".repeat(70) };
    const judgment = lifeJudgment(c, crypto.randomUUID(), crypto.randomUUID())!;
    const body = jevBody({ state: judgment.state,
      candidates: Object.fromEntries(Object.entries(judgment.candidates).map(([key, value]) => [key, value.description])) });
    const bytes = new TextEncoder().encode(JSON.stringify(body)).byteLength;
    expect(bytes).toBeLessThanOrEqual(24_000);
    expect(Object.keys(judgment.candidates)).toEqual(["continue", "cancel", "reflect"]);
    const compact = (judgment.state as { event: { payload: { eligible_quests: typeof quests } } })
      .event.payload.eligible_quests;
    expect(compact[19]).toMatchObject({ id: 20, quest_level: 35,
      objective_route_hint: { nearest_known_spawn_yards: null, native_path_verified: false },
      progress: [{ kind: "item", current: 19, required: 20 }] });
    expect(JSON.stringify(compact)).not.toContain("Collect nearby supplies");
  });
  test("new quests and recovery plans require Luna even when JEV sees their native facts", () => {
    const c = claim();
    (c.event.payload.eligible_quests as Record<string, unknown>[])[0]!.stage = "ready_for_turn_in";
    const judgment = lifeJudgment(c, crypto.randomUUID(), crypto.randomUUID())!;
    expect(judgment.candidates.quest_44).toBeUndefined();
    expect(judgment.candidates.return_home).toBeUndefined();
    expect(judgment.comparable({ ...judgment.candidates.continue!.value!, disposition: "commit" })).toBe("reflect");
    c.awareness.current_activity = null;
    expect(lifeJudgment(c, crypto.randomUUID(), crypto.randomUUID())).toBeNull();
  });
  test("initial self-assessment, humans and shared events retain generative decisions", () => {
    for (const change of ["initial", "human", "group", "terminal"]) {
      const c = claim();
      if (change === "initial") c.expected_motivation_version = 0;
      if (change === "human") c.event.source.kind = "human";
      if (change === "group") c.event.audience = "group";
      if (change === "terminal") c.event.kind = "quest.execution.failed";
      expect(lifeJudgment(c, crypto.randomUUID(), crypto.randomUUID())).toBeNull();
    }
  });
  test("continuation cannot extend scope or expiry and wait does not conceal an active plan", () => {
    const c = claim();
    const result = lifeJudgment(c, crypto.randomUUID(), crypto.randomUUID())!;
    expect(result.candidates.wait).toBeUndefined();
    expect(result.candidates.continue!.value!.activity).toBeNull();
    expect(result.candidates.cancel!.value!.disposition).toBe("cancel");
    c.awareness.current_activity = { activity_id: crypto.randomUUID(), state: "expired", expires_at: new Date(Date.now() - 1000).toISOString() };
    expect(lifeJudgment(c, crypto.randomUUID(), crypto.randomUUID())).toBeNull();
  });

  test("native quest pickup can be assessed by JEV without renewing acceptance or completing the plan", () => {
    const c = claim();
    c.event.kind = "quest.accepted";
    (c.event.payload.eligible_quests as Record<string, unknown>[])[0]!.stage = "objectives_incomplete";
    const result = lifeJudgment(c, crypto.randomUUID(), crypto.randomUUID())!;
    expect(result).not.toBeNull();
    expect(result.candidates.continue!.value).toMatchObject({ disposition: "continue", activity: null });
    expect(result.candidates.wait).toBeUndefined();
    expect(result.candidates.quest_44).toBeUndefined();
    c.event.payload.available_adapters = [];
    const unsaved = lifeJudgment(c, crypto.randomUUID(), crypto.randomUUID())!;
    expect(unsaved.candidates.quest_44).toBeUndefined();
    expect(unsaved.candidates.continue!.value!.activity).toBeNull();
    c.event.source.kind = "human";
    expect(lifeJudgment(c, crypto.randomUUID(), crypto.randomUUID())).toBeNull();
  });
  test("activity consent has no canned chat; human messages require speech", () => {
    const q: AuthorityRequest = { decision_id: crypto.randomUUID(), character_guid: 1, player_guid: 1,
      channel: "activity", message: "A queue opportunity", context: "", snapshot: "fresh",
      options: [{ action: "queue_warsong", description: "Try one Warsong match" }] };
    const result = authorityJudgment(q, 1, { persistent_motivation: { summary: "Enjoy PvP" } })!;
    const accepted = result.candidates.queue_warsong!.value!;
    expect(validateChoice(accepted, q.options, true).action).toBe("queue_warsong");
    expect(() => validateChoice(accepted, q.options)).toThrow("chat_requires_speech");
    expect(authorityJudgment({ ...q, channel: "whisper" }, 1, {})).toBeNull();
    expect(result.candidates.decline!.value!.action).toBeNull();
    expect(authorityJudgment(q, 1, {})!.candidates.queue_warsong!.value).toBeNull();
  });
  test("observations persist comparison without prompts, identities or private text", async () => {
    let values: unknown[] = [];
    const db = { execute: async (_sql: string, params: unknown[]) => { values = params; return [[], []]; } };
    const result = await judge({ ...input, state: { private: "private conversation" } }, async () => output(), { ...config, mode: "shadow" });
    await recordJudgment(db as never, input, result!.observation, "wait", true, 900);
    expect(JSON.stringify(values)).not.toContain("private conversation");
    const detail = JSON.parse(String(values[7]));
    expect(detail.agreement).toBe(true); expect(detail.selected).toBe(false);
    expect(detail.candidate_count).toBe(2);
    expect(detail.selected_probability).toBe(0.98);
    expect(detail.fallback_reason).toBeNull();
  });
  test("outcome report joins only verified native receipts and labels its comparison", async () => {
    let query = "", params: unknown[] = [];
    const db = { execute: async (sql: string, values: unknown[]) => {
      query = sql; params = values;
      return [[{ cohort: "jev_cohort", event_kind: "quest.snapshot", model: JEV_MODEL,
        souls: 2, committed_decisions: 3, native_leases: 1, native_completions: 1,
        native_failures: 0, unresolved_leases: 0, tokens_in: 1000, tokens_out: 20 }], []];
    } };
    const result = await inspectJudgmentOutcomes(db as never, config);
    expect(params).toEqual([7]);
    expect(query).toContain("n.event_id IS NOT NULL");
    expect(query).toContain("e.source_kind='native'");
    expect(query).toContain("FROM soul_life_decision d\n    STRAIGHT_JOIN soul_life_event e");
    expect(result.groups[0]).toMatchObject({ cohort: "jev_cohort", native_completions: 1,
      committed_decisions: 3 });
    expect(result.observational_only).toBe(true);
    expect(result.gameplay_certified).toBe(false);
  });
  test("worker commits shadow Luna decisions and enrolled JEV decisions through the same store", async () => {
    for (const mode of ["shadow", "hybrid"] as const) {
      const c = claim();
      c.awareness.execution_experience = { attempts: [{ target_id: 44, lease_state: "expired", native_outcome: null }] };
      let inferred = 0, committed = 0, recorded = 0;
      const store = { claim: async () => c, degrade: async () => true,
        commit: async (_c: unknown, decision: unknown, usage: { model: string }) => {
          committed++;
          validateDecisionCapabilities(validateDecisionForEvent(decision, c.event), c.event);
          expect(usage.model).toBe(mode === "shadow" ? "gpt-5.6-luna" : JEV_MODEL);
          return { committed: true, stale: false, state_version: 2 };
        } };
      const infer = async (request: { user: string }) => { inferred++;
        expect(JSON.parse(request.user).awareness.execution_experience).toEqual(c.awareness.execution_experience);
        return { parsed: lifeJudgment(c, crypto.randomUUID(), crypto.randomUUID())!.candidates.continue!.value, tokensIn: 10, tokensOut: 5 }; };
      const judgment: typeof judge = (i) => {
        expect((i.state as { awareness: { motivation: unknown } }).awareness.motivation).toEqual(c.awareness.motivation);
        return judge(i, async () => {
          const answer = output();
          answer.answers.action.choice = "continue";
          answer.answers.action.probabilities = { continue: 0.98, cancel: 0.01, reflect: 0.01 };
          return answer;
        }, { ...config, mode });
      };
      const record: typeof recordJudgment = async () => { recorded++; };
      await appraiseNextLifeEvent(store as never, infer as never, "fixture", undefined, judgment, record);
      expect(committed).toBe(1); expect(recorded).toBe(1); expect(inferred).toBe(mode === "shadow" ? 1 : 0);
    }
  });
  test("model failure degrades the inbox without a commit or fabricated permission", async () => {
    const c = claim(); let degraded = 0, recorded = 0;
    const store = { claim: async () => c, degrade: async () => { degraded++; return true; },
      commit: async () => { throw new Error("must not commit"); } };
    const judgment: typeof judge = (i) => judge(i, async () => { throw new Error("provider failed"); }, config);
    await expect(appraiseNextLifeEvent(store as never, (async () => { throw new Error("reasoning failed"); }) as never,
      "fixture", undefined, judgment, async () => { recorded++; })).rejects.toThrow("reasoning failed");
    expect(degraded).toBe(1); expect(recorded).toBe(1);
  });
});
