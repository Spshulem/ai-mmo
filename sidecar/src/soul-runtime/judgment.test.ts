import "../test-env.ts";
import { describe, expect, test } from "bun:test";
import { authorityJudgment, lifeJudgment, judge, recordJudgment, type JudgmentInput } from "./judgment.ts";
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
  expected_motivation_version: 1, awareness: { motivation: { summary: "Explore" }, current_activity: null },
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
  test("current native quest candidates bind one allowed target and retain evidence", () => {
    const c = claim();
    c.awareness.player_profile = { preferred_content: ["pvp", "professions"], competitiveness: 68 };
    c.awareness.execution_experience = { attempts: [{ adapter: "quest", target_id: 44,
      native_outcome: { state: "failed", reason: "lease_expired" }, quest_progress: { objective_credit_delta: 0 } }] };
    const proposed = lifeJudgment(c, crypto.randomUUID(), crypto.randomUUID())!;
    expect((proposed.state as { awareness: unknown }).awareness).toBe(c.awareness);
    expect(JSON.stringify(proposed.state)).toContain("execution_experience");
    // History informs the model; code does not blacklist the observed target.
    expect(Object.keys(proposed.candidates)).toEqual(["reflect", "wait", "quest_44"]);
    const action = proposed.candidates.quest_44!.value!;
    expect(() => validateDecisionCapabilities(action, c.event)).not.toThrow();
    expect(() => validateDecisionForEvent(action, c.event)).not.toThrow();
    expect(action.activity!.expires_after_ms).toBe(300_000);
    expect(action.speech).toBeNull();
  });
  test("twenty observed quest options fit a bounded JEV request without losing progress facts", () => {
    const c = claim();
    const quests = Array.from({ length: 20 }, (_, i) => ({ id: i + 1,
      title: `Quest ${i + 1}`, objectives: "Collect nearby supplies. ".repeat(40),
      stage: "objectives_incomplete", quest_level: 35,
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
    expect(Object.keys(judgment.candidates)).toHaveLength(22);
    const compact = (judgment.state as { event: { payload: { eligible_quests: typeof quests } } })
      .event.payload.eligible_quests;
    expect(compact[19]).toMatchObject({ id: 20, quest_level: 35,
      progress: [{ kind: "item", current: 19, required: 20 }] });
    expect(JSON.stringify(compact)).not.toContain("Collect nearby supplies");
  });
  test("JEV can choose a reward-stage quest without extending authority or inventing a reward", () => {
    const c = claim();
    (c.event.payload.eligible_quests as Record<string, unknown>[])[0]!.stage = "ready_for_turn_in";
    const candidate = lifeJudgment(c, crypto.randomUUID(), crypto.randomUUID())!.candidates.quest_44!;
    expect(candidate.description).toContain("reward has not been observed");
    expect(candidate.value!.activity!.purpose).toBe("Turn in A native quest");
    expect(candidate.value!.activity!.expires_after_ms).toBe(300_000);
    expect(candidate.value!.activity!.scope.target_ids).toEqual([44]);
    expect(candidate.value!.speech).toBeNull();
    expect(() => validateDecisionCapabilities(candidate.value!, c.event)).not.toThrow();
  });
  test("initial self-assessment, humans and shared events retain generative decisions", () => {
    for (const change of ["initial", "human", "group"]) {
      const c = claim();
      if (change === "initial") c.expected_motivation_version = 0;
      if (change === "human") c.event.source.kind = "human";
      if (change === "group") c.event.audience = "group";
      expect(lifeJudgment(c, crypto.randomUUID(), crypto.randomUUID())).toBeNull();
    }
  });
  test("continuation cannot extend scope or expiry and wait does not conceal an active plan", () => {
    const c = claim(); c.awareness.current_activity = { activity_id: crypto.randomUUID() };
    const result = lifeJudgment(c, crypto.randomUUID(), crypto.randomUUID())!;
    expect(result.candidates.wait).toBeUndefined();
    expect(result.candidates.continue!.value!.activity).toBeNull();
    expect(result.candidates.cancel!.value!.disposition).toBe("cancel");
  });

  test("native quest pickup can be assessed by JEV without renewing acceptance or completing the plan", () => {
    const c = claim();
    c.event.kind = "quest.accepted";
    c.awareness.current_activity = { activity_id: crypto.randomUUID() };
    (c.event.payload.eligible_quests as Record<string, unknown>[])[0]!.stage = "objectives_incomplete";
    const result = lifeJudgment(c, crypto.randomUUID(), crypto.randomUUID())!;
    expect(result).not.toBeNull();
    expect(result.candidates.continue!.value).toMatchObject({ disposition: "continue", activity: null });
    expect(result.candidates.wait).toBeUndefined();
    expect(result.candidates.quest_44!.value!.activity!.purpose).toBe("Attempt A native quest");
    expect(result.candidates.quest_44!.value!.activity!.scope.constraints[0]).toContain("currently held quest");
    expect(result.candidates.quest_44!.value!.activity!.expires_after_ms).toBe(300_000);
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
        return { parsed: lifeJudgment(c, crypto.randomUUID(), crypto.randomUUID())!.candidates.wait!.value, tokensIn: 10, tokensOut: 5 }; };
      const judgment: typeof judge = (i) => {
        expect((i.state as { awareness: unknown }).awareness).toBe(c.awareness);
        return judge(i, async () => output(), { ...config, mode });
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
