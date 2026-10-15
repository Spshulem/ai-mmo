import { z } from "zod";
import { evaluateJev, JEV_MODEL, type JevRequest } from "./jev.ts";
import { evaluateDecisions, DECISIONS_BUDGET_MODEL, type JudgmentResponse } from "./openai-decisions.ts";

export function judgmentProvider() {
  return z.enum(["openai_decisions", "jev"]).parse(process.env.SOUL_JUDGMENT_PROVIDER ?? "openai_decisions");
}
export function judgmentModel() { return judgmentProvider() === "openai_decisions" ? DECISIONS_BUDGET_MODEL : JEV_MODEL; }
export function evaluateJudgment(input: JevRequest): Promise<JudgmentResponse> {
  return judgmentProvider() === "openai_decisions" ? evaluateDecisions(input) : evaluateJev(input);
}
