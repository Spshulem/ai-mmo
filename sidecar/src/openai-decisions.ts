import { z } from "zod";
import { jevBody, validateJudgmentDistribution, type JevRequest, type JevResponse } from "./jev.ts";
import { reserveModelBudget, settleModelBudget, releaseModelBudget } from "./model-budget.ts";

export const DECISIONS_MODEL = "gpt-6-luna";
// Endpoint-qualified identity: Decisions input-only pricing must never price
// generative Luna calls, or be mistaken for independent generative consent.
export const DECISIONS_BUDGET_MODEL = "gpt-6-luna:decisions";
const MAX_REQUEST_BYTES = 24_000;
export type JudgmentResponse = Omit<JevResponse, "model"> & { model: string };
const probability = z.number().finite().min(0).max(1);
const usageSchema = z.object({ input_tokens: z.number().int().nonnegative(), output_tokens: z.number().int().nonnegative() });
const answerSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("choice"), name: z.string(), choice: z.string(), confidence: probability,
    probabilities: z.array(z.object({ value: z.string(), probability })).min(2).max(255) }),
  z.object({ type: z.literal("predicate"), name: z.string(), probability }),
  z.object({ type: z.literal("refusal"), name: z.string().nullable() }),
]);
const responseSchema = z.object({ model: z.literal(DECISIONS_MODEL), answers: z.array(answerSchema).length(3), usage: usageSchema });

export function decisionsBody(input: JevRequest) {
  // Reuse the exact bounded-choice criteria; changing providers does not change
  // motivation, consent, available actions, or the reflection escape hatch.
  const contract = jevBody(input);
  const action = { type: "choice", name: "action", instructions: contract.questions.action.instructions,
    choices: Object.entries(input.candidates).map(([value, description]) => ({ value, description })) };
  const body = { model: DECISIONS_MODEL, input: JSON.stringify(contract.state), questions: [action,
    ...(["revise", "reflect"] as const).map(name => ({ type: "predicate", name,
      instructions: `${contract.questions[name].instructions}\nTrue: ${contract.questions[name].criteria.true}\nFalse: ${contract.questions[name].criteria.false}` })),
  ] };
  if (new TextEncoder().encode(JSON.stringify(body)).byteLength > MAX_REQUEST_BYTES) {
    // Every question already receives the complete exact descriptions in the
    // shared offered_actions. Avoid duplicating them in large option sets;
    // retain every context fact, candidate, uncertainty and reflection criterion.
    // Inputs still above the unchanged bound fail closed before reservation.
    // Use the exact key, with the lookup path stated once above the choices.
    // Repeating a JSON-escaped path per choice can itself push ordinary 22-choice
    // snapshots over the bound. Keep the documented description string field.
    action.instructions += " Each choice's description is its exact key in shared input.offered_actions; read that definition before choosing.";
    action.choices = action.choices.map(({ value }) => ({ value, description: value }));
  }
  return body;
}

export function parseDecisionsResponse(raw: unknown, candidates: Record<string, string>): Omit<JudgmentResponse, "latencyMs"> {
  const parsed = responseSchema.parse(raw);
  if (parsed.answers.some(a => a.type === "refusal")) throw new Error("decisions_refused");
  const action = parsed.answers.find(a => a.name === "action"), revise = parsed.answers.find(a => a.name === "revise"),
    reflect = parsed.answers.find(a => a.name === "reflect");
  if (new Set(parsed.answers.map(a => a.name)).size !== 3 || action?.type !== "choice" ||
      revise?.type !== "predicate" || reflect?.type !== "predicate" ||
      new Set(action.probabilities.map(p => p.value)).size !== action.probabilities.length)
    throw new Error("decisions_invalid_response");
  const normalized = { type: "choice" as const, choice: action.choice, confidence: action.confidence,
    probabilities: Object.fromEntries(action.probabilities.map(p => [p.value, p.probability])) };
  try { validateJudgmentDistribution(normalized, candidates); }
  catch { throw new Error("decisions_invalid_distribution"); }
  return { model: DECISIONS_BUDGET_MODEL, usage: parsed.usage, answers: { action: normalized,
    revise: { type: "noul", noul: revise.probability }, reflect: { type: "noul", noul: reflect.probability } } };
}

export function createDecisionsBackoff(now = () => performance.now()) {
  let retryAt = -Infinity, status = 0;
  return { blocked: () => now() < retryAt ? `decisions_http_${status}_backoff` : null,
    rejected: (code: number) => { status = code; retryAt = now() + (code === 429 ? 60_000 : 15 * 60_000); } };
}
const backoff = createDecisionsBackoff();
export interface DecisionsDependencies {
  fetch(url: string, init: RequestInit): Promise<Response>;
  reserve: typeof reserveModelBudget; settle: typeof settleModelBudget; release: typeof releaseModelBudget;
  key(): Promise<string>; backoff: ReturnType<typeof createDecisionsBackoff>;
}
export async function evaluateDecisions(input: JevRequest, deps: DecisionsDependencies = {
  fetch: globalThis.fetch, reserve: reserveModelBudget, settle: settleModelBudget, release: releaseModelBudget,
  key: async () => process.env.OPENAI_API_KEY ?? "", backoff,
}): Promise<JudgmentResponse> {
  const blocked = deps.backoff.blocked();
  if (blocked) throw new Error(blocked);
  const key = await deps.key();
  if (!key) throw new Error("decisions_key_unavailable");
  const body = JSON.stringify(decisionsBody(input)), bytes = new TextEncoder().encode(body).byteLength;
  if (bytes > MAX_REQUEST_BYTES) throw new Error("decisions_state_too_large");
  const reservation = await deps.reserve(DECISIONS_BUDGET_MODEL, bytes + 4096, 0);
  const start = performance.now();
  let response: Response;
  try {
    response = await deps.fetch("https://api.openai.com/v1/decisions", { method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" }, body,
      signal: AbortSignal.timeout(2500), redirect: "error" });
  } catch {
    await deps.settle(reservation, DECISIONS_BUDGET_MODEL, undefined, undefined);
    throw new Error("decisions_transport_failed");
  }
  if (!response.ok) {
    if ([401, 402, 403, 404, 429].includes(response.status)) deps.backoff.rejected(response.status);
    if ([400, 401, 403, 404, 413, 422, 429].includes(response.status)) await deps.release(reservation);
    else await deps.settle(reservation, DECISIONS_BUDGET_MODEL, undefined, undefined);
    throw new Error(`decisions_http_${response.status}`);
  }
  const raw: unknown = await response.json().catch(() => null);
  const usage = usageSchema.safeParse((raw as { usage?: unknown } | null)?.usage);
  await deps.settle(reservation, DECISIONS_BUDGET_MODEL, usage.success ? usage.data.input_tokens : undefined,
    usage.success ? usage.data.output_tokens : undefined);
  return { ...parseDecisionsResponse(raw, input.candidates), latencyMs: Math.round(performance.now() - start) };
}
