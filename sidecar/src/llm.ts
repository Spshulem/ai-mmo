import OpenAI from "openai";
import { zodResponseFormat } from "openai/helpers/zod";
import type { z } from "zod";
import { env, type ReasoningEffort } from "./env.ts";
import {
  conservativePromptTokens,
  releaseModelBudget,
  reserveModelBudget,
  settleModelBudget,
  type ModelBudgetClass,
} from "./model-budget.ts";

export const openai = new OpenAI({
  apiKey: env.OPENAI_API_KEY,
  ...(env.OPENAI_BASE_URL ? { baseURL: env.OPENAI_BASE_URL } : {}),
});

export class StructuredOutputRefusalError extends Error {
  readonly code = "structured_output_refusal";
  constructor(
    public readonly refusal: string,
    public readonly tokensIn?: number,
    public readonly tokensOut?: number,
  ) {
    super(`structured-output refusal: ${refusal}`);
  }
}

// 1536-dim text-embedding-3-small. ~$0.02/M tokens — ~$0.0001 per 100 rows.
export async function embed(text: string): Promise<number[]> {
  const model = process.env.OPENAI_EMBEDDING_MODEL?.trim() || "text-embedding-3-small";
  const reservation = await reserveModelBudget(model, conservativePromptTokens("", text), 0);
  let providerResponded = false;
  try {
    const res = await openai.embeddings.create({ model, input: text });
    providerResponded = true;
    await settleModelBudget(reservation, model, res.usage?.prompt_tokens ?? res.usage?.total_tokens, 0);
    return res.data[0]!.embedding;
  } catch (error) {
    // Once the provider has responded the call is billable. If settlement or
    // parsing then fails, retain the conservative reservation rather than
    // accidentally releasing a concurrent request's reservation.
    if (!providerResponded) await releaseModelBudget(reservation);
    throw error;
  }
}

export function cosineSimilarity(a: number[], b: number[]): number {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    dot += a[i]! * b[i]!;
    normA += a[i]! * a[i]!;
    normB += b[i]! * b[i]!;
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

export interface CompleteOpts {
  model: string;
  system: string;
  user: string;
  maxTokens?: number;
  signal?: AbortSignal;
  reasoningEffort?: ReasoningEffort;
  budgetClass?: ModelBudgetClass;
}

export async function complete(opts: CompleteOpts): Promise<{
  text: string;
  tokensIn?: number;
  tokensOut?: number;
}> {
  const maxTokens = opts.maxTokens ?? 200;
  const reservation = await reserveModelBudget(
    opts.model, conservativePromptTokens(opts.system, opts.user), maxTokens, opts.budgetClass,
  );
  let providerResponded = false;
  try {
    const res = await openai.chat.completions.create({
      model: opts.model,
      reasoning_effort: opts.reasoningEffort ?? env.REASONING_EFFORT,
      messages: [
        { role: "system", content: opts.system },
        { role: "user", content: opts.user },
      ],
      max_completion_tokens: maxTokens,
    }, opts.signal ? { signal: opts.signal } : undefined);
    providerResponded = true;
    await settleModelBudget(reservation, opts.model, res.usage?.prompt_tokens, res.usage?.completion_tokens);
    return {
      text: res.choices[0]?.message?.content?.trim() ?? "",
      tokensIn: res.usage?.prompt_tokens,
      tokensOut: res.usage?.completion_tokens,
    };
  } catch (error) {
    if (!providerResponded) await releaseModelBudget(reservation);
    throw error;
  }
}

export async function completeStructured<T>(opts: {
  model: string;
  system: string;
  user: string;
  schema: z.ZodType<T>;
  schemaName: string;
  maxTokens?: number;
  signal?: AbortSignal;
  reasoningEffort?: ReasoningEffort;
  budgetClass?: ModelBudgetClass;
}): Promise<{
  parsed: T;
  tokensIn?: number;
  tokensOut?: number;
}> {
  const maxTokens = opts.maxTokens ?? 400;
  const responseFormat = zodResponseFormat(opts.schema, opts.schemaName);
  const reservation = await reserveModelBudget(
    opts.model, conservativePromptTokens(opts.system, opts.user, responseFormat), maxTokens, opts.budgetClass,
  );
  let providerResponded = false;
  try {
    const res = await openai.chat.completions.parse({
      model: opts.model,
      reasoning_effort: opts.reasoningEffort ?? env.REASONING_EFFORT,
      messages: [
        { role: "system", content: opts.system },
        { role: "user", content: opts.user },
      ],
      response_format: responseFormat,
      max_completion_tokens: maxTokens,
    }, opts.signal ? { signal: opts.signal } : undefined);
    providerResponded = true;
    await settleModelBudget(reservation, opts.model, res.usage?.prompt_tokens, res.usage?.completion_tokens);
    const parsed = res.choices[0]?.message?.parsed;
    if (!parsed) {
      const refusal = res.choices[0]?.message?.refusal;
      if (refusal) {
        throw new StructuredOutputRefusalError(
          refusal, res.usage?.prompt_tokens, res.usage?.completion_tokens,
        );
      }
      throw new Error("structured-output parse failed: no parsed content");
    }
    return {
      parsed,
      tokensIn: res.usage?.prompt_tokens,
      tokensOut: res.usage?.completion_tokens,
    };
  } catch (error) {
    if (!providerResponded) await releaseModelBudget(reservation);
    throw error;
  }
}
