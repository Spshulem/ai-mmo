import dotenv from "dotenv";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { configuredChatModel } from "./model-usage.ts";
import { configuredDailyModelBudgetUsd, configuredInteractiveModelReserveFraction } from "./model-budget.ts";
import { livingWorldConfig } from "./living-world/config.ts";
import { jevConfig } from "./jev.ts";

// Load the project-root .env (one level up from sidecar/)
const here = dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: resolve(here, "../../.env") });

function required(key: string): string {
  const v = process.env[key];
  if (!v) throw new Error(`missing env var: ${key}`);
  return v;
}

const REASONING_EFFORTS = ["low", "medium", "high"] as const;
export type ReasoningEffort = (typeof REASONING_EFFORTS)[number];

function reasoningEffort(key: string, fallback: ReasoningEffort): ReasoningEffort {
  const value = process.env[key] ?? fallback;
  if (!REASONING_EFFORTS.includes(value as ReasoningEffort)) {
    throw new Error(
      `${key} must be one of: ${REASONING_EFFORTS.join(", ")}`,
    );
  }
  return value as ReasoningEffort;
}

export const env = {
  JEV: jevConfig(),
  LIVING_WORLD: livingWorldConfig(),
  OPENAI_BASE_URL: process.env.OPENAI_BASE_URL?.trim() || undefined,
  OPENAI_API_KEY:
    process.env.OPENAI_API_KEY?.trim() ||
    (process.env.OPENAI_BASE_URL?.trim() ? "local-no-key" : required("OPENAI_API_KEY")),
  SIDECAR_INTERNAL_TOKEN: required("SIDECAR_INTERNAL_TOKEN"),
  MODEL_CHATTER: configuredChatModel("OPENAI_MODEL_CHATTER", "gpt-5.6-luna"),
  MODEL_DM: configuredChatModel("OPENAI_MODEL_DM", "gpt-5.6-luna"),
  REASONING_EFFORT: reasoningEffort("OPENAI_REASONING_EFFORT", "medium"),
  DAILY_MODEL_BUDGET_USD: configuredDailyModelBudgetUsd(),
  INTERACTIVE_MODEL_RESERVE_FRACTION: configuredInteractiveModelReserveFraction(),
  PORT: Number(process.env.SIDECAR_PORT ?? 8787),
};
