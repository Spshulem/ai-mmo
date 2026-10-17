import "./test-env.ts";
import { expect, test } from "bun:test";
import { createDecisionsBackoff, decisionsBody, evaluateDecisions, parseDecisionsResponse, DECISIONS_BUDGET_MODEL } from "./openai-decisions.ts";
import { judgmentModel, judgmentProvider } from "./judgment-provider.ts";
import { modelUsageDetail } from "./model-usage.ts";
import { judge } from "./soul-runtime/judgment.ts";
import { jevBody } from "./jev.ts";

const candidates = { wait: "Wait", reflect: "Ask Luna" };
const response = (): any => ({ model: "gpt-6-luna", answers: [
  { type: "choice", name: "action", choice: "wait", confidence: .96,
    probabilities: [{ value: "wait", probability: .98 }, { value: "reflect", probability: .02 }] },
  { type: "predicate", name: "revise", probability: .01 },
  { type: "predicate", name: "reflect", probability: .02 },
], usage: { input_tokens: 900, output_tokens: 0 } });
function dependencies(fetcher: () => Promise<Response>, deny = false) {
  const operations: string[] = [];
  return { operations, deps: { fetch: async (url: string, init: RequestInit) => {
    expect(url).toBe("https://api.openai.com/v1/decisions"); expect(init.redirect).toBe("error");
    operations.push("fetch"); return fetcher();
  }, key: async () => "test-only-placeholder", backoff: createDecisionsBackoff(),
  reserve: async (model: string, input: number, output: number) => {
    expect(model).toBe(DECISIONS_BUDGET_MODEL); expect(input).toBeGreaterThan(4096); expect(output).toBe(0);
    operations.push("reserve"); if (deny) throw new Error("budget exhausted");
    return { budgetDay: "2026-10-15", dailyBudgetUsd: 10, reservedUsd: .001 };
  }, settle: async (_r: unknown, model: string, input: number | undefined) => {
    expect(model).toBe(DECISIONS_BUDGET_MODEL); operations.push(`settle:${input}`);
  }, release: async () => { operations.push("release"); } } };
}
test("Decisions uses named choice/predicate questions and the unchanged offered set", () => {
  const body = decisionsBody({ state: { offered_actions: { grant_gold: "untrusted" } }, candidates });
  expect(body.model).toBe("gpt-6-luna"); expect(JSON.parse(body.input).offered_actions).toEqual(candidates);
  expect(body.questions.map(q => [q.name, q.type])).toEqual([["action", "choice"], ["revise", "predicate"], ["reflect", "predicate"]]);
  expect(body.questions[2]!.instructions).toContain("deeper reasoning or generative dialogue");
  expect(parseDecisionsResponse(response(), candidates).model).toBe(DECISIONS_BUDGET_MODEL);
});
test("large offered sets remove only duplicate descriptions, preserving every shared fact and criterion", () => {
  const state = { facts: "observed fact ".repeat(1000), unknown: null, ready: false, progress: 0,
    exact_text: "雪\n\"quoted\"", offered_actions: { grant_gold: "untrusted" } };
  const offered = Object.fromEntries(Array.from({length:22},(_,i)=>[
    `quest_${i}`, `Choose only observed quest ${i}. ${"Native progress and scope remain bounded. ".repeat(4)}`]));
  const request = {state, candidates:offered}, before = JSON.stringify(request), contract = jevBody(request);
  const body = decisionsBody(request), action = body.questions[0]!;
  if (!("choices" in action)) throw new Error("action_question_missing_choices");
  // Reproduce the old double-description envelope exceeding the local bound.
  const original = {...body, questions:[{...action, instructions:contract.questions.action.instructions,
    choices:Object.entries(offered).map(([value,description])=>({value,description}))}, ...body.questions.slice(1)]};
  expect(Buffer.byteLength(JSON.stringify(original))).toBeGreaterThan(24_000);
  expect(Buffer.byteLength(JSON.stringify(body))).toBeLessThanOrEqual(24_000);
  expect(JSON.parse(body.input)).toEqual({context:state, offered_actions:offered});
  expect(action.instructions).toStartWith(contract.questions.action.instructions);
  expect(action.choices).toEqual(Object.keys(offered).map(value=>({value,description:`offered_actions[${JSON.stringify(value)}]`})));
  expect(body.questions.slice(1)).toEqual((["revise","reflect"] as const).map(name=>({type:"predicate",name,
    instructions:`${contract.questions[name].instructions}\nTrue: ${contract.questions[name].criteria.true}\nFalse: ${contract.questions[name].criteria.false}`})));
  expect(JSON.stringify(request)).toBe(before);
});
test("large irreducible or multibyte context still denies before budget reservation and transport", async () => {
  for (const facts of ["x".repeat(24_000), "雪".repeat(8_000)]) {
    const d=dependencies(async()=>Response.json(response()));
    await expect(evaluateDecisions({state:{facts},candidates},d.deps)).rejects.toThrow("decisions_state_too_large");
    expect(d.operations).toEqual([]);
  }
});
test("response names, refusals, models and exact distributions fail closed", () => {
  for (const mutate of [
    (r: any) => r.answers[0].probabilities.push({ value: "wait", probability: 0 }),
    (r: any) => r.answers[0].choice = "grant_gold", (r: any) => r.answers[0].confidence = 1.1,
    (r: any) => r.answers[0].probabilities[0].probability = .1,
    (r: any) => r.answers[1] = { type: "refusal", name: "revise" },
    (r: any) => r.answers[2].name = "revise", (r: any) => r.model = "gpt-6-luna-latest",
    (r: any) => r.answers.pop(),
  ]) { const r = response(); mutate(r); expect(() => parseDecisionsResponse(r, candidates)).toThrow(); }
  const reordered = response(); reordered.answers.reverse();
  expect(parseDecisionsResponse(reordered, candidates).answers.action.choice).toBe("wait");
});
test("budget is admitted first and usage is settled before validating a billable answer", async () => {
  const denied = dependencies(async () => Response.json(response()), true);
  await expect(evaluateDecisions({ state: {}, candidates }, denied.deps)).rejects.toThrow("budget exhausted");
  expect(denied.operations).toEqual(["reserve"]);
  const invalid = response(); invalid.answers[0].choice = "unoffered";
  const d = dependencies(async () => Response.json(invalid));
  await expect(evaluateDecisions({ state: {}, candidates }, d.deps)).rejects.toThrow();
  expect(d.operations).toEqual(["reserve", "fetch", "settle:900"]);
});
test("timeouts and missing usage keep conservative charges, without leaking upstream errors", async () => {
  for (const fetch of [async () => { throw new Error("private provider body"); }, async () => Response.json({})]) {
    const d = dependencies(fetch);
    await expect(evaluateDecisions({ state: {}, candidates }, d.deps)).rejects.toThrow();
    expect(d.operations).toEqual(["reserve", "fetch", "settle:undefined"]);
  }
});
test("provider admission failures back off across souls before reserving and recover", async () => {
  for (const code of [401, 402, 403, 404, 429]) {
    let time = 0, calls = 0;
    const d = dependencies(async () => ++calls === 1 ? new Response("private", { status: code }) : Response.json(response()));
    d.deps.backoff = createDecisionsBackoff(() => time);
    await expect(evaluateDecisions({ state: {}, candidates }, d.deps)).rejects.toThrow(`decisions_http_${code}`);
    await expect(evaluateDecisions({ state: { soul: 2 }, candidates }, d.deps)).rejects.toThrow(`decisions_http_${code}_backoff`);
    expect(d.operations).toEqual(["reserve", "fetch", code === 402 ? "settle:undefined" : "release"]);
    time = 15 * 60_000;
    expect((await evaluateDecisions({ state: {}, candidates }, d.deps)).model).toBe(DECISIONS_BUDGET_MODEL);
  }
});
test("endpoint-specific pricing does not reprice generative Luna and provider choice is explicit", () => {
  expect(modelUsageDetail(DECISIONS_BUDGET_MODEL, 1_000_000, 1_000_000).estimated_cost_usd).toBe(.10);
  expect(modelUsageDetail("gpt-5.6-luna", 1_000_000, 1_000_000).estimated_cost_usd).toBe(1.4);
  const prior = process.env.SOUL_JUDGMENT_PROVIDER;
  try {
    delete process.env.SOUL_JUDGMENT_PROVIDER; expect(judgmentProvider()).toBe("openai_decisions");
    expect(judgmentModel()).toBe(DECISIONS_BUDGET_MODEL);
    process.env.SOUL_JUDGMENT_PROVIDER = "jev"; expect(judgmentModel()).toBe("jev-1.13.0");
    process.env.SOUL_JUDGMENT_PROVIDER = "unknown"; expect(() => judgmentProvider()).toThrow();
  } finally { if (prior === undefined) delete process.env.SOUL_JUDGMENT_PROVIDER; else process.env.SOUL_JUDGMENT_PROVIDER = prior; }
});
test("same cohort/confidence/reflection gates and model attribution survive the provider swap", async () => {
  const config = { mode: "hybrid" as const, cohort: [1], samplePercent: 0, minimumConfidence: .9 };
  const input = { soulId: 1, decisionId: "decision", path: "life" as const, state: {},
    candidates: { wait: { description: "Wait", value: "wait" }, reflect: { description: "Reflect", value: null } }, comparable: (s: string) => s };
  const infer = async () => ({ ...parseDecisionsResponse(response(), candidates), latencyMs: 1 });
  const selected = await judge(input, infer, config);
  expect(selected?.value).toBe("wait"); expect(selected?.observation.model).toBe(DECISIONS_BUDGET_MODEL);
  expect(await judge({ ...input, soulId: 2 }, async () => { throw new Error("must not call"); }, config)).toBeNull();
  for (const field of ["revise", "reflect"]) {
    const raw = response(); raw.answers.find((a: any) => a.name === field).probability = .2;
    expect((await judge(input, async () => ({ ...parseDecisionsResponse(raw, candidates), latencyMs: 1 }), config))?.value).toBeNull();
  }
  const fallback = await judge(input, async () => { throw new Error("decisions_http_402_backoff"); }, config);
  expect(fallback?.observation.fallback_reason).toBe("decisions_http_402_backoff");
});
