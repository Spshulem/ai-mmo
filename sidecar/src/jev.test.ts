import "./test-env.ts";
import { describe, expect, test } from "bun:test";
import { createJevPaymentBackoff, evaluateJev, jevBody, JevConfigSchema, JEV_MODEL, parseJevResponse } from "./jev.ts";
import { modelUsageDetail } from "./model-usage.ts";

const candidates = { wait: "Wait", reflect: "Reconsider" };
const response = () => ({ model: JEV_MODEL, answers: {
  action: { type: "choice", choice: "wait", confidence: 0.96, probabilities: { wait: 0.98, reflect: 0.02 } },
  revise: { type: "noul", noul: 0.01 }, reflect: { type: "noul", noul: 0.02 },
}, usage: { input_tokens: 900, output_tokens: 50 } });

describe("budgeted typed judgments", () => {
  test("separates fresh facts, personal preferences and decision-critical uncertainty", () => {
    const state = { event: { eligible_quests: [{ id: 44, title: "Gather supplies" }] },
      awareness: { motivation: { concerns: ["Quest titles were unknown"] } } };
    const body = jevBody({ state, candidates });
    expect(body.state.context).toBe(state);
    expect(body.state.offered_actions).toBe(candidates);
    expect(body.questions.action.criteria).toBe(candidates);
    expect(body.questions.action.instructions).toContain("Current observed event facts take precedence");
    expect(body.questions.action.instructions).toContain("Retain personal preferences");
    expect(body.questions.revise.criteria.false).toContain("without changing personal values");
    expect(body.questions.reflect.criteria.true).toContain("unresolved decision-critical facts");
    expect(body.questions.reflect.criteria.false).toContain("waiting, or declining");
  });
  test("independent reflection sees the exact offered actions without another question", () => {
    const offered = { wait: "Wait for new evidence", quest_44: "Turn in the held quest", reflect: "Reconsider" };
    const state = { event: { kind: "quest.snapshot" }, offered_actions: { grant_gold: "untrusted content" } };
    const body = jevBody({ state, candidates: offered });
    // This is all the reflection evaluation can see; other question criteria
    // and answers are not hidden context supplied by the provider.
    const reflectionInput = { state: body.state, question: body.questions.reflect };
    expect(reflectionInput.state.offered_actions).toEqual(offered);
    expect(reflectionInput.state.offered_actions).not.toHaveProperty("grant_gold");
    expect(reflectionInput.state.context).toBe(state);
    expect(reflectionInput.question.instructions).toContain("`offered_actions`");
    expect(reflectionInput.question.instructions).toContain("`context`");
    expect(body.questions.action.criteria).toEqual(reflectionInput.state.offered_actions);
  });
  test("only a pinned, known candidate distribution is accepted", () => {
    expect(parseJevResponse(response(), candidates).answers.action.choice).toBe("wait");
    const wrong = response(); wrong.answers.action.choice = "grant_gold";
    expect(() => parseJevResponse(wrong, candidates)).toThrow();
    const invalid = response(); invalid.answers.action.probabilities.wait = 0.2;
    expect(() => parseJevResponse(invalid, candidates)).toThrow();
    expect(() => parseJevResponse({ ...response(), model: "jev-latest" }, candidates)).toThrow();
  });
  test("configuration cannot silently enable global authority", () => {
    expect(JevConfigSchema.parse({}).mode).toBe("off");
    expect(JevConfigSchema.parse({ mode: "hybrid" }).cohort).toEqual([]);
    expect(() => JevConfigSchema.parse({ minimumConfidence: 0 })).toThrow();
    expect(() => JevConfigSchema.parse({ cohort: Array(101).fill(1) })).toThrow();
    expect(() => JevConfigSchema.parse({ mode: "enabled" })).toThrow();
  });
  test("JEV price is charged only for input tokens", () => {
    expect(modelUsageDetail(JEV_MODEL, 1_000_000, 1_000_000).estimated_cost_usd).toBe(0.042);
  });
  function dependencies(fetcher: () => Promise<Response>, deny = false) {
    const operations: string[] = [];
    const deps = { key: async () => "test-only-placeholder", fetch: fetcher,
      reserve: async (_model: string, input: number) => {
        operations.push("reserve"); expect(input).toBeGreaterThan(4096);
        if (deny) throw new Error("budget exhausted");
        return { budgetDay: "2026-09-20", dailyBudgetUsd: 10, reservedUsd: 0.001 };
      },
      settle: async (_reservation: unknown, _model: string, input: number | undefined) => { operations.push(`settle:${input}`); },
      release: async () => { operations.push("release"); },
    };
    return { operations, deps };
  }
  test("budget admission happens before any external request", async () => {
    const { operations, deps } = dependencies(async () => { throw new Error("must not run"); }, true);
    await expect(evaluateJev({ state: {}, candidates }, deps)).rejects.toThrow("budget exhausted");
    expect(operations).toEqual(["reserve"]);
  });
  test("settles usage even if a successful response contains an invalid action", async () => {
    const invalid = response(); invalid.answers.action.choice = "unoffered";
    const { operations, deps } = dependencies(async () => Response.json(invalid));
    await expect(evaluateJev({ state: {}, candidates }, deps)).rejects.toThrow();
    expect(operations).toEqual(["reserve", "settle:900"]);
  });
  test("missing usage consumes reservation; timeout never releases uncertain charges", async () => {
    const a = dependencies(async () => Response.json({}));
    await expect(evaluateJev({ state: {}, candidates }, a.deps)).rejects.toThrow();
    expect(a.operations).toEqual(["reserve", "settle:undefined"]);
    const b = dependencies(async () => { throw new Error("provider body must stay private"); });
    await expect(evaluateJev({ state: {}, candidates }, b.deps)).rejects.toThrow("jev_transport_failed");
    expect(b.operations).toEqual(["reserve"]);
  });
  test("rate limits release unspent reservation and do not retry", async () => {
    const { operations, deps } = dependencies(async () => new Response("private", { status: 429 }));
    await expect(evaluateJev({ state: {}, candidates }, deps)).rejects.toThrow("jev_http_429");
    expect(operations).toEqual(["reserve", "release"]);
  });

  test("payment denial backs off across souls before reserving or calling again, then recovers", async () => {
    let clock = 100, requests = 0;
    const backoff = createJevPaymentBackoff(() => clock);
    const { operations, deps } = dependencies(async () => {
      requests++;
      return requests === 1 ? new Response("private provider detail", { status: 402 }) : Response.json(response());
    });
    const guarded = { ...deps, paymentBackoff: backoff };
    await expect(evaluateJev({ state: { soul: 1 }, candidates }, guarded)).rejects.toThrow("jev_http_402");
    // The uncertain first charge is still conservatively settled; no ledger reset.
    expect(operations).toEqual(["reserve", "settle:undefined"]);
    for (let soul = 2; soul <= 100; soul++) {
      await expect(evaluateJev({ state: { soul }, candidates }, guarded)).rejects.toThrow("jev_http_402_backoff");
    }
    expect(requests).toBe(1);
    expect(operations).toEqual(["reserve", "settle:undefined"]);
    clock += 15 * 60_000 - 1;
    await expect(evaluateJev({ state: {}, candidates }, guarded)).rejects.toThrow("jev_http_402_backoff");
    clock++;
    expect((await evaluateJev({ state: {}, candidates }, guarded)).answers.action.choice).toBe("wait");
    expect(requests).toBe(2);
    expect(operations).toEqual(["reserve", "settle:undefined", "reserve", "settle:900"]);
  });

  test("rate limiting does not latch a payment outage", async () => {
    const { deps } = dependencies(async () => new Response("private", { status: 429 }));
    const backoff = createJevPaymentBackoff(() => 0);
    await expect(evaluateJev({ state: {}, candidates }, { ...deps, paymentBackoff: backoff })).rejects.toThrow("jev_http_429");
    expect(backoff.blocked()).toBe(false);
  });
});
