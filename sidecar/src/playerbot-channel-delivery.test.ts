import { describe, expect, test } from "bun:test";

const lua = Bun.file(new URL("../../lua/scripts/bot_alive_chat.lua", import.meta.url));
const corePatch = Bun.file(new URL("../../runtime/patches/azerothcore-channel-chat.patch", import.meta.url));
const patch = Bun.file(new URL("../../runtime/patches/mod-ale-channel-chat.patch", import.meta.url));
const setup = Bun.file(new URL("../../scripts/setup-playerbots-runtime.sh", import.meta.url));

describe("Playerbot public channel delivery", () => {
  test("uses a reproducible ALE binding and acknowledges only a true delivery result", async () => {
    const [luaSource, corePatchSource, patchSource, setupSource] = await Promise.all([
      lua.text(),
      corePatch.text(),
      patch.text(),
      setup.text(),
    ]);
    expect(setupSource).toContain("azerothcore-channel-chat.patch");
    expect(setupSource).toContain("mod-ale-channel-chat.patch");
    expect(corePatchSource).toContain("bool Channel::CanSay(ObjectGuid guid) const");
    expect(corePatchSource).toContain("member->second.IsMuted()");
    expect(corePatchSource).toContain("player && player->CanSpeak()");
    expect(patchSource).toContain('"SendChatMessageToChannel", &LuaUnit::SendChatMessageToChannel');
    expect(patchSource).toContain("ChannelMgr::forTeam(player->GetTeamId())");
    expect(patchSource).not.toContain("ChannelMgr::forTeam(player->GetTeam())");
    expect(patchSource).toContain("channel->CanSay(player->GetGUID())");
    expect(patchSource).toContain("channel->Say(player->GetGUID(), message, LANG_UNIVERSAL)");
    expect(luaSource).toContain("return bot:SendChatMessageToChannel(1, line)");
    expect(luaSource).toContain("if invoked and delivered == true then");
    expect(luaSource.indexOf("delivered == true")).toBeLessThan(luaSource.indexOf('sidecar_post_async("/playerbot/chat-delivery"'));
  });
});
