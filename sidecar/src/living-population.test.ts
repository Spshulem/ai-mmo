import { describe, expect, test } from "bun:test";
import { generateSyntheticPlayerProfile, messageHash, populationAdmission, profilePrompt, publicChatEligibility } from "./living-population.ts";

describe("living player population", () => {
  test("generates stable, disclosed, bounded fictional profiles", () => {
    const a = generateSyntheticPlayerProfile(42, "demo-seed");
    expect(generateSyntheticPlayerProfile(42, "demo-seed")).toEqual(a);
    expect(generateSyntheticPlayerProfile(43, "demo-seed")).not.toEqual(a);
    expect(a.disclosure_label).toBe("AI-controlled synthetic player");
    expect(a.generation_seed).toBe("demo-seed:42");
    expect(profilePrompt(a)).toContain("never an actual human");
  });

  test("keeps deterministic engine priorities above background simulation", () => {
    expect(populationAdmission({ inCombat: true })).toEqual({ tier: "hot", reason: "combat", priority: 1000 });
    expect(populationAdmission({ inLfg: true }).tier).toBe("hot");
    expect(populationAdmission({ scheduledNow: true }).tier).toBe("embodied");
    expect(populationAdmission({}).tier).toBe("simulated");
  });

  test("rate-limits public chat and rejects normalized duplicates", () => {
    const nowMs = Date.now();
    expect(publicChatEligibility({ nowMs, humansOnline: 0, overnightSimulation: false })).toEqual({ allowed: false, reason: "no_humans" });
    expect(publicChatEligibility({ nowMs, humansOnline: 1, overnightSimulation: false, lastSoulPublicMs: nowMs - 1000 }).reason).toBe("soul_cooldown");
    const hash = messageHash("  LFG   Deadmines ");
    expect(publicChatEligibility({ nowMs, humansOnline: 1, overnightSimulation: false, candidateMessage: "lfg deadmines", recentMessageHashes: [hash] }).reason).toBe("duplicate");
  });

  test("ambient player chat budgets reasoning and fails closed on an empty model response", async () => {
    const source = await Bun.file(new URL("./routes/playerbot.ts", import.meta.url)).text();
    expect(source).toContain("maxTokens: 300");
    expect(source).toContain('if (!reply) return c.json({ error: "model_empty_response" }, 503)');
  });
});
