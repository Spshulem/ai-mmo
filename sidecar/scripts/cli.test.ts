import { describe, expect, test } from "bun:test";
import { parsePopulationSeed, parseSoakHours } from "./cli.ts";

describe("population CLI parsing", () => {
  test("accepts bounded soak durations", () => {
    expect(parseSoakHours([])).toBe(24);
    expect(parseSoakHours(["--hours", "0.25"])).toBe(0.25);
  });

  test("rejects missing, non-finite, non-positive, and overlong soak durations", () => {
    for (const args of [["--hours"], ["--hours", "NaN"], ["--hours", "Infinity"], ["--hours", "0"], ["--hours", "25"]]) {
      expect(() => parseSoakHours(args)).toThrow();
    }
  });

  test("never consumes another flag as the population seed", () => {
    expect(parsePopulationSeed([], "stable-default")).toBe("stable-default");
    expect(parsePopulationSeed(["--seed", "demo"], "fallback")).toBe("demo");
    expect(() => parsePopulationSeed(["--seed", "--apply"], "fallback")).toThrow("--seed requires a value");
  });
});
