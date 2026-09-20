import { afterEach, describe, expect, test } from "bun:test";
import { configuredDailyModelBudgetUsd } from "./model-budget.ts";

const keys = ["AI_MMO_DAILY_MODEL_BUDGET_USD", "AI_MMO_MODEL_BUDGET_OVERRIDE_UTC_DAY", "AI_MMO_MODEL_BUDGET_OVERRIDE_USD"] as const;
const original = Object.fromEntries(keys.map(key => [key, process.env[key]]));
afterEach(() => { for (const key of keys) {
  if (original[key] === undefined) delete process.env[key]; else process.env[key] = original[key];
} });

describe("dated model trial allowance", () => {
  test("applies only to the authorized UTC day and expires without restart", () => {
    process.env.AI_MMO_DAILY_MODEL_BUDGET_USD = "10";
    process.env.AI_MMO_MODEL_BUDGET_OVERRIDE_UTC_DAY = "2026-09-20";
    process.env.AI_MMO_MODEL_BUDGET_OVERRIDE_USD = "20";
    expect(configuredDailyModelBudgetUsd("2026-09-19")).toBe(10);
    expect(configuredDailyModelBudgetUsd("2026-09-20")).toBe(20);
    expect(configuredDailyModelBudgetUsd("2026-09-21")).toBe(10);
  });
  test("rejects incomplete, invalid or unbounded overrides", () => {
    process.env.AI_MMO_DAILY_MODEL_BUDGET_USD = "10";
    process.env.AI_MMO_MODEL_BUDGET_OVERRIDE_UTC_DAY = "2026-09-20";
    delete process.env.AI_MMO_MODEL_BUDGET_OVERRIDE_USD;
    expect(() => configuredDailyModelBudgetUsd()).toThrow();
    for (const value of ["NaN", "Infinity", "101", "0", "-1"]) {
      process.env.AI_MMO_MODEL_BUDGET_OVERRIDE_USD = value;
      expect(() => configuredDailyModelBudgetUsd()).toThrow();
    }
    process.env.AI_MMO_MODEL_BUDGET_OVERRIDE_USD = "20";
    for (const day of ["2026-02-30", "tomorrow", "2026-9-20", ""]) {
      process.env.AI_MMO_MODEL_BUDGET_OVERRIDE_UTC_DAY = day;
      expect(() => configuredDailyModelBudgetUsd()).toThrow();
    }
  });
});
