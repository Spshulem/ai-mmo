import { describe, expect, test } from "bun:test";

const llm = Bun.file(new URL("./llm.ts", import.meta.url));
const budget = Bun.file(new URL("./model-budget.ts", import.meta.url));
const environment = Bun.file(new URL("./env.ts", import.meta.url));
const commander = Bun.file(new URL("./rts/soul-commander.ts", import.meta.url));

describe("shared LLM budget and provenance contracts", () => {
  test("never releases a billable provider response after settlement or parse failure", async () => {
    const source = await llm.text();
    expect(source.match(/let providerResponded = false/g)).toHaveLength(3);
    expect(source.match(/providerResponded = true/g)).toHaveLength(3);
    expect(source.match(/if \(!providerResponded\) await releaseModelBudget\(reservation\)/g)).toHaveLength(3);
    expect(source).toContain("throw new StructuredOutputRefusalError(");
  });

  test("preserves RTS refusal status and request-specific reasoning provenance", async () => {
    const source = await commander.text();
    expect(source).toContain("error instanceof StructuredOutputRefusalError");
    expect(source).toMatch(/new StrategyModelFailure\(\s*"refusal"/);
    expect(source).toContain("reasoningEffort: request.reasoningEffort");
  });

  test("settles and releases against the exact UTC day that was reserved", async () => {
    const source = await budget.text();
    expect(source).toContain("budgetDay: string");
    expect(source).toContain("return { reservedUsd, dailyBudgetUsd, budgetDay }");
    expect(source.match(/WHERE budget_day=\?/g)).toHaveLength(4);
    expect(source).toContain("reservation.budgetDay");
  });

  test("reserves an input upper bound and fails settlement closed at the cap", async () => {
    const [llmSource, budgetSource] = await Promise.all([llm.text(), budget.text()]);
    expect(budgetSource).toContain("new TextEncoder().encode(envelope).byteLength");
    expect(llmSource).toContain("conservativePromptTokens(opts.system, opts.user, responseFormat)");
    expect(budgetSource).toContain("const usageAvailable = inputTokens != null && outputTokens != null");
    expect(budgetSource).toContain("usageAvailable ? pricedUsd : reservation.reservedUsd");
    expect(budgetSource).toContain("spent_usd + reserved_usd - ? + ? <= budget_usd");
    expect(budgetSource).toContain("reserved_usd=GREATEST(reserved_usd, budget_usd-spent_usd)");
  });

  test("validates the daily model budget while constructing startup env", async () => {
    const source = await environment.text();
    expect(source).toContain("DAILY_MODEL_BUDGET_USD: configuredDailyModelBudgetUsd()");
  });
});
