import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { configuredChatModel, modelUsageDetail, SUPPORTED_CHAT_MODELS } from "./model-usage.ts";

describe("model usage accounting", () => {
  const keys = ["OPENAI_BASE_URL", "OPENAI_MODEL_CHATTER"] as const;
  const saved = new Map<string, string | undefined>();
  beforeEach(() => {
    for (const key of keys) saved.set(key, process.env[key]);
    delete process.env.OPENAI_BASE_URL;
  });
  afterEach(() => {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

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

  test("rejects unpriced configurable chat models at startup", () => {
    expect(SUPPORTED_CHAT_MODELS).toEqual(["gpt-5.6-luna", "gpt-5.6-terra", "gpt-5.6-sol"]);
    process.env.OPENAI_MODEL_CHATTER = "gpt-5.6-luna-2026-08-30";
    expect(() => configuredChatModel("OPENAI_MODEL_CHATTER", "gpt-5.6-luna")).toThrow(
      "OPENAI_MODEL_CHATTER must be one of",
    );
  });

  test("allows custom local or proxy chat model IDs when OPENAI_BASE_URL is set", () => {
    process.env.OPENAI_BASE_URL = "http://host.docker.internal:11434/v1";
    process.env.OPENAI_MODEL_CHATTER = "qwen2.5:7b";
    expect(configuredChatModel("OPENAI_MODEL_CHATTER", "gpt-5.6-luna")).toBe("qwen2.5:7b");
  });
});
