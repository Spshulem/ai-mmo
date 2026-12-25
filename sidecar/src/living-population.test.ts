import { describe, expect, test } from "bun:test";
import { generateSyntheticPlayerProfile, messageHash, normalizeClientText, populationAdmission, profilePrompt, publicChatEligibility } from "./living-population.ts";

describe("living player population", () => {
  test("generates stable, disclosed, bounded fictional profiles", () => {
    const a = generateSyntheticPlayerProfile(42, "demo-seed");
    expect(generateSyntheticPlayerProfile(42, "demo-seed")).toEqual(a);
    expect(generateSyntheticPlayerProfile(43, "demo-seed")).not.toEqual(a);
    expect(a.disclosure_label).toBe("AI-controlled synthetic player");
    expect(a.generation_seed).toBe("demo-seed:42");
    expect(profilePrompt(a)).toContain("never an actual human");
    expect(profilePrompt(a)).toContain(a.timezone_name);
    expect(profilePrompt(a)).toContain(a.preferred_content.join(", "));
    expect(profilePrompt(a)).toContain(a.preferred_roles.join(", "));
    expect(profilePrompt(a)).toContain(a.skill_level);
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
    expect(messageHash(normalizeClientText("I’m ready…"))).toBe(messageHash("I'm ready..."));
    expect(normalizeClientText("group\nnow 😀")).toBe("group now ?");
  });

  test("return replies retain a hard pace while ambient keeps five minutes", () => {
    const base={nowMs:1000000,humansOnline:0,overnightSimulation:true,lastSoulPublicMs:954000};
    expect(publicChatEligibility(base).allowed).toBe(false);
    expect(publicChatEligibility({...base,isReply:true}).allowed).toBe(true);
    expect(publicChatEligibility({...base,isReply:true,lastSoulPublicMs:961000}).reason).toBe("soul_cooldown");
    expect(publicChatEligibility({...base,isReply:true,lastGlobalPublicMs:999000}).reason).toBe("global_cooldown");
    expect(publicChatEligibility({...base,isReply:true,overnightSimulation:false}).reason).toBe("no_humans");
  });

  test("ambient player chat budgets reasoning and fails closed on an empty model response", async () => {
    const source = await Bun.file(new URL("./routes/playerbot.ts", import.meta.url)).text();
    expect(source).toContain("maxTokens: 300");
    expect(source).toContain('error: "model_empty_response"');
    expect(source).toContain('error: "unmapped_public_speaker"');
    expect(source).toContain('playerbotRoute.post("/chat-delivery"');
    expect(source).toContain("FROM soul_public_chat_message");
    expect(source.indexOf("normalizeClientText(text.trim()")).toBeLessThan(source.indexOf("messageHash(reply)"));
    expect(source).toContain("publicChatPrompt(req, CLASS_NAMES)");
    const {publicChatPrompt}=await import("./playerbot-public-context.ts");
    for(const original_msg of ["", "where are you?"]){
      const prompt=publicChatPrompt({channel:"general",original_msg,context_lines:[],hint:"native event fixture",zone_id:12},{});
      expect(prompt).toContain("native event fixture");
      expect(prompt).toContain("Current zone id: 12");
    }
    expect(source.indexOf('playerbotRoute.post("/chat-delivery"')).toBeLessThan(source.indexOf('eventType: "public_chat.posted"'));
  });
});
