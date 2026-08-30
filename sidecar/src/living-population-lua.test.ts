import { describe, expect, test } from "bun:test";

const sourceFile = Bun.file(new URL("../../lua/scripts/living_population.lua", import.meta.url));

describe("living population Lua bridge", () => {
  test("reports all admission signals asynchronously with bounded work", async () => {
    const source = await sourceFile.text();
    expect(source).toContain('sidecar_post_async("/population/admission"');
    expect(source).not.toMatch(/sidecar_post\s*\(/);
    expect(source).toContain("MAX_UPDATES_PER_TICK = 4");
    for (const signal of ["nearHuman", "inCombat", "inGroup", "inLfg", "inInstance", "scheduledNow"]) {
      expect(source).toContain(signal);
    }
  });

  test("reports logout as simulated and only stores acknowledged fingerprints", async () => {
    const source = await sourceFile.text();
    expect(source).toContain("Report(player, {}, false)");
    expect(source).toContain("status >= 200 and status < 300");
    expect(source).toContain("LAST_REPORTED[guid] = fingerprint");
  });
});

