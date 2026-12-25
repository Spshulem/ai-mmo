import { describe, expect, test } from "bun:test";

const sourceFile = Bun.file(new URL("../../lua/scripts/living_population.lua", import.meta.url));

describe("living population Lua bridge", () => {
  test("reports all admission signals asynchronously with bounded work", async () => {
    const source = await sourceFile.text();
    expect(source).toContain('sidecar_post_async("/population/admission"');
    expect(source).not.toMatch(/sidecar_post\s*\(/);
    expect(source).toContain("MAX_UPDATES_PER_TICK = 4");
    expect(source).toContain("AI_MMO.cached_playerbot_soul(guid)");
    expect(source).toContain("BOT_CURSOR");
    for (const signal of ["nearHuman", "inCombat", "inGroup", "inLfg", "inInstance", "scheduledNow"]) {
      expect(source).toContain(signal);
    }
  });

  test("acknowledges public chat only after successful Lua delivery and routes dings through the same path", async () => {
    const source = await Bun.file(new URL("../../lua/scripts/bot_alive_chat.lua", import.meta.url)).text();
    expect(source).toContain('sidecar_post_async("/playerbot/chat-delivery"');
    expect(source).toContain("if invoked and delivered == true then");
    expect(source).toContain("ComposeAndDeliver(player, RealPlayerCount(players)");
    expect(source).not.toContain('string.format("ding %d!"');
  });

  test("reports logout as simulated and only stores acknowledged fingerprints", async () => {
    const source = await sourceFile.text();
    expect(source).toContain("Report(player, {}, false)");
    expect(source).toContain("status >= 200 and status < 300");
    expect(source).toContain("LAST_REPORTED[guid] = fingerprint");
    expect(source).toContain("QUEUED[guid]");
    expect(source).toContain("local queued = QUEUED[guid]");
    expect(source).toContain("SendReport(guid, soulId, queued.signals, queued.fingerprint)");
    expect(source).toContain('sidecar_post_async("/population/reconcile"');
  });
});
