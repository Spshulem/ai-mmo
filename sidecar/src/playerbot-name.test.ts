import { describe, expect, test } from "bun:test";
import {
  canonicalizePlayerbotLookupName,
  isCanonicalPlayerbotName,
  materializePlayerbotName,
} from "./playerbot-name.ts";

describe("materializePlayerbotName", () => {
  test("matches AzerothCore's one-leading-capital lookup form", () => {
    expect(materializePlayerbotName("Test Bot Alpha")).toBe("Testbotalpha");
    expect(materializePlayerbotName("Test Bot Beta")).toBe("Testbotbeta");
    expect(canonicalizePlayerbotLookupName("TestBotAlpha")).toBe("Testbotalpha");
  });

  test("creates deterministic collision suffixes without exceeding 12 characters", () => {
    expect(materializePlayerbotName("Test Bot Alpha", 1)).toBe("Testbotalph1");
    expect(materializePlayerbotName("Test Bot Alpha", 27)).toBe("Testbotalp27");
    expect(materializePlayerbotName("Test Bot Alpha", 27)).toBe(
      materializePlayerbotName("Test Bot Alpha", 27),
    );
  });

  test("sanitizes short and mixed-case inputs into canonical names", () => {
    for (const name of [
      materializePlayerbotName("A!"),
      materializePlayerbotName("tESt-bOT-gAMMA"),
      materializePlayerbotName("Long Adventurer Name", 99),
    ]) {
      expect(isCanonicalPlayerbotName(name)).toBeTrue();
      expect(name.length).toBeLessThanOrEqual(12);
    }
  });

  test("rejects invalid suffixes", () => {
    expect(() => materializePlayerbotName("Test Bot", -1)).toThrow();
  });
});
