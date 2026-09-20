import { describe, expect, test } from "bun:test";

const luaRoot = new URL("../../lua/scripts/", import.meta.url);

describe("active soul Lua async contracts", () => {
  test("keeps every active soul/social timer and event hook off synchronous curl", async () => {
    const activeSources = [
      "bot_alive_chat.lua",
      "bot_social.lua",
      "npc_chat.lua",
      "playerbot_bridge.lua",
      "soul_chatter.lua",
      "soul_decide.lua",
      "soul_jobs.lua",
      "soul_observe.lua",
      "soul_trade.lua",
      "world_events.lua",
      "world_presence.lua",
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

    const chatter = await Bun.file(new URL("soul_chatter.lua", luaRoot)).text();
    expect(chatter).toContain("MAX_CHATTER_INFLIGHT");
    expect(chatter).toContain("chatterInflight");
    expect(chatter).toContain("IsLiveCreature");

    const decide = await Bun.file(new URL("soul_decide.lua", luaRoot)).text();
    expect(decide).toContain("MAX_DECISIONS_INFLIGHT");
    expect(decide).toContain("decisionInflight");
    expect(decide).toContain("conversationInflight");
    expect(decide).toContain("approachChatInflight");
    expect(decide).toContain("IsLiveCreature");

    const jobs = await Bun.file(new URL("soul_jobs.lua", luaRoot)).text();
    expect(jobs).toContain("EMOTE_INFLIGHT");
    expect(jobs).toContain("sidecar_post_async");
  });
});
