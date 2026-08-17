import OpenAI from "openai";
import { zodResponseFormat } from "openai/helpers/zod";
import type { z } from "zod";
import { env } from "./env.ts";

export const openai = new OpenAI({ apiKey: env.OPENAI_API_KEY });

// 1536-dim text-embedding-3-small. ~$0.02/M tokens — ~$0.0001 per 100 rows.
export async function embed(text: string): Promise<number[]> {
  const res = await openai.embeddings.create({
    model: "text-embedding-3-small",
    input: text,
  });
  return res.data[0]!.embedding;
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
}

export async function complete(opts: CompleteOpts): Promise<{
  text: string;
  tokensIn?: number;
  tokensOut?: number;
}> {
  const res = await openai.chat.completions.create({
    model: opts.model,
    reasoning_effort: env.REASONING_EFFORT,
    messages: [
      { role: "system", content: opts.system },
      { role: "user", content: opts.user },
    ],
    max_completion_tokens: opts.maxTokens ?? 200,
  });
  return {
    text: res.choices[0]?.message?.content?.trim() ?? "",
    tokensIn: res.usage?.prompt_tokens,
    tokensOut: res.usage?.completion_tokens,
  };
}

export async function completeStructured<T extends z.ZodTypeAny>(opts: {
  model: string;
  system: string;
  user: string;
  schema: T;
  schemaName: string;
  maxTokens?: number;
}): Promise<{
  parsed: z.infer<T>;
  tokensIn?: number;
  tokensOut?: number;
}> {
  const res = await openai.chat.completions.parse({
    model: opts.model,
    reasoning_effort: env.REASONING_EFFORT,
    messages: [
      { role: "system", content: opts.system },
      { role: "user", content: opts.user },
    ],
    response_format: zodResponseFormat(opts.schema, opts.schemaName),
    max_completion_tokens: opts.maxTokens ?? 400,
  });
  const parsed = res.choices[0]?.message?.parsed;
  if (!parsed) {
    throw new Error(
      `structured-output parse failed: ${res.choices[0]?.message?.refusal ?? "no parsed content"}`,
    );
  }
  return {
    parsed,
    tokensIn: res.usage?.prompt_tokens,
    tokensOut: res.usage?.completion_tokens,
  };
}
