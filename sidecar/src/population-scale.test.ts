import { describe, expect, test } from "bun:test";
import { scaledSoulName, scaledSoulPersona } from "../scripts/scale-living-population.ts";
import { conservativePromptTokens, configuredDailyModelBudgetUsd } from "./model-budget.ts";
import { estimatedModelCostUsd } from "./model-usage.ts";

const scaler = Bun.file(new URL("../scripts/scale-living-population.ts", import.meta.url));

describe("3,000-person population scale", () => {
  test("produces 3,000 stable unique human-readable names without a model", () => {
    const names = Array.from({ length: 3000 }, (_, index) => scaledSoulName(index));
    expect(new Set(names).size).toBe(3000);
    expect(scaledSoulPersona(names[2999]!, 2999).generated_without_model).toBeTrue();
  });

  test("defaults below one dollar and conservatively reserves model calls", () => {
    delete process.env.AI_MMO_DAILY_MODEL_BUDGET_USD;
    expect(configuredDailyModelBudgetUsd()).toBe(0.95);
    const asciiBound = conservativePromptTokens("a".repeat(100), "b".repeat(100));
    const unicodeBound = conservativePromptTokens("😀".repeat(100), "界".repeat(100));
    const schemaBound = conservativePromptTokens("a", "b", { schema: "x".repeat(2000) });
    expect(asciiBound).toBeGreaterThanOrEqual(200);
    expect(unicodeBound).toBeGreaterThan(asciiBound);
    expect(schemaBound).toBeGreaterThan(2000);
    expect(estimatedModelCostUsd("gpt-5.6-luna", 1_000_000, 1_000_000)).toBe(1.4);
    expect(estimatedModelCostUsd("unknown", 1, 1)).toBeNull();
    process.env.AI_MMO_DAILY_MODEL_BUDGET_USD = "NaN";
    expect(() => configuredDailyModelBudgetUsd()).toThrow("must be between 0.01 and 100");
    delete process.env.AI_MMO_DAILY_MODEL_BUDGET_USD;
  });

  test("serializes apply-mode deficit calculation with a database advisory lock", async () => {
    const source = await scaler.text();
    expect(source).toContain("--target-embodied=");
    expect(source).toContain("target_mode");
    expect(source).toContain("soul_playerbot");
    expect(source).toContain("SELECT GET_LOCK(?, 10) AS acquired");
    expect(source).toContain("SELECT RELEASE_LOCK(?)");
    expect(source.indexOf("SELECT GET_LOCK")).toBeLessThan(source.lastIndexOf("populationPlan(connection"));
  });
});
