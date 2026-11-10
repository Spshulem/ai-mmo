import { describe, expect, test } from "bun:test";

const luaRoot = new URL("../../lua/scripts/", import.meta.url);

describe("active soul Lua async contracts", () => {
  test("keeps every active soul/social timer and event hook off synchronous curl", async () => {
    const activeSources = [
      "bot_alive_chat.lua",
      "bot_social.lua",
      "playerbot_bridge.lua",
      "soul_observe.lua",
    ];

    for (const file of activeSources) {
      const source = await Bun.file(new URL(file, luaRoot)).text();
      expect(source, file).not.toContain("AI_MMO.sidecar_post(");
      expect(source, file).not.toContain("io.popen");
    }
  });

  test("bounds autonomous work and validates async callback targets", async () => {
    const bootstrap = await Bun.file(new URL("00_bootstrap.lua", luaRoot)).text();
    expect(bootstrap).toContain("path:match('^/soul/life/quest%-executions/')");

    const social = await Bun.file(new URL("bot_social.lua", luaRoot)).text();
    expect(social).toContain("SOCIAL_INFLIGHT");
    expect(social).toContain("find_playerbot_soul_async");
    expect(social).toContain("ResolvePlayer");


    // NPC-soul chatter, decisions, and job emotes run in the sidecar adapter;
    // the Lua side only polls and executes bounded actions.
    const adapter = await Bun.file(new URL("01_soul_adapter.lua", luaRoot)).text();
    expect(adapter).toContain("local MAX_OUTBOX = 256");
    expect(adapter).toContain("if A.sending or #A.outbox == 0 then return end");
    expect(adapter).toContain("if A.polling or not A.configured then return end");
    expect(adapter).toContain('pcall(HttpRequest, "POST", AI_MMO.SIDECAR_URL .. path');
    expect(adapter).not.toContain("io.popen");
  });
});
