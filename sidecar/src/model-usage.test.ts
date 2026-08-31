import { describe, expect, test } from "bun:test";
import { modelUsageDetail } from "./model-usage.ts";

describe("model usage accounting", () => {
  test("prices Luna standard input and output tokens", () => {
    expect(modelUsageDetail("gpt-5.6-luna", 1_000_000, 1_000_000)).toEqual({
      model: "gpt-5.6-luna",
      tokens_in: 1_000_000,
      tokens_out: 1_000_000,
      estimated_cost_usd: 1.4,
      pricing_version: "openai-standard-2026-08-30",
    });
  });

  test("keeps unknown model usage visible without inventing a price", () => {
    expect(modelUsageDetail("custom-model", 12, 4)).toMatchObject({
      tokens_in: 12,
      tokens_out: 4,
      estimated_cost_usd: 0,
    });
  });
});
