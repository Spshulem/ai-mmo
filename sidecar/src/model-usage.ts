export interface ModelUsageDetail {
  model: string;
  tokens_in: number;
  tokens_out: number;
  estimated_cost_usd: number;
  pricing_version: string;
}

export const SUPPORTED_CHAT_MODELS = [
  "gpt-5.6-luna",
  "gpt-5.6-terra",
  "gpt-5.6-sol",
] as const;
export type SupportedChatModel = (typeof SUPPORTED_CHAT_MODELS)[number];

const STANDARD_PRICING_USD_PER_MILLION: Record<string, { input: number; output: number }> = {
  "jev-1.13.0": { input: 0.042, output: 0 },
  "gpt-6-luna:decisions": { input: 0.10, output: 0 },
  "gpt-5.6-luna": { input: 0.20, output: 1.20 },
  "gpt-5.6-terra": { input: 2.00, output: 12.00 },
  "gpt-5.6-sol": { input: 4.00, output: 20.00 },
  "text-embedding-3-small": { input: 0.02, output: 0 },
};

export function configuredChatModel(key: string, fallback: SupportedChatModel): string {
  const raw = process.env[key]?.trim();
  const value = raw || fallback;
  if (process.env.OPENAI_BASE_URL?.trim()) {
    return value;
  }
  if (!SUPPORTED_CHAT_MODELS.includes(value as SupportedChatModel)) {
    throw new Error(`${key} must be one of: ${SUPPORTED_CHAT_MODELS.join(", ")}`);
  }
  return value;
}

export function estimatedModelCostUsd(
  model: string,
  tokensIn: number,
  tokensOut: number,
): number | null {
  const pricing = STANDARD_PRICING_USD_PER_MILLION[model];
  if (!pricing) return null;
  const input = Math.max(0, Math.trunc(tokensIn));
  const output = Math.max(0, Math.trunc(tokensOut));
  return Number((((input * pricing.input) + (output * pricing.output)) / 1_000_000).toFixed(8));
}

export function modelUsageDetail(
  model: string,
  tokensIn: number | undefined,
  tokensOut: number | undefined,
): ModelUsageDetail {
  const input = Math.max(0, Math.trunc(tokensIn ?? 0));
  const output = Math.max(0, Math.trunc(tokensOut ?? 0));
  const estimatedCost = estimatedModelCostUsd(model, input, output) ?? 0;
  return {
    model,
    tokens_in: input,
    tokens_out: output,
    estimated_cost_usd: estimatedCost,
    pricing_version: model === "jev-1.13.0" ? "typesafe-2026-09-20" : model === "gpt-6-luna:decisions"
      ? "openai-decisions-standard-2026-10-15" : "openai-standard-2026-08-30",
  };
}
