import { describe, expect, test } from "bun:test";

const luaRoot = new URL("../../lua/scripts/", import.meta.url);
const read = (file: string) => Bun.file(new URL(file, luaRoot)).text();

describe("3.3.5 Lua adapter production contracts", () => {
  test("authenticates sidecar calls and fails closed without an internal token", async () => {
    const source = await read("00_bootstrap.lua");
    expect(source).toContain('AI_MMO.SIDECAR_TOKEN = os.getenv("AI_MMO_SIDECAR_TOKEN") or ""');
    expect(source).toContain('requestHeaders.Authorization = "Bearer " .. AI_MMO.SIDECAR_TOKEN');
    expect(source).toContain('error = "internal_token_unavailable"');
    expect(source).toContain('-H "Authorization: Bearer %s"');
  });

  test("only the adapter, the party-command library, and RTS remain as Lua glue", async () => {
    const files = [...new Bun.Glob("*.lua").scanSync(new URL(".", luaRoot).pathname)].sort();
    expect(files).toEqual([
      "00_bootstrap.lua",
      "01_soul_adapter.lua",
      "playerbot_group.lua",
      "rts_bridge.lua",
      "rts_buildings.lua",
      "rts_match.lua",
      "rts_runtime.lua",
      "rts_units.lua",
    ]);
  });

  test("the adapter talks to the sidecar only through ALE HttpRequest, with its own bounded transport", async () => {
    const adapter = await read("01_soul_adapter.lua");
    expect(adapter).toContain('pcall(HttpRequest, "POST", AI_MMO.SIDECAR_URL .. path');
    expect(adapter).toContain('{ Authorization = "Bearer " .. AI_MMO.SIDECAR_TOKEN }');
    expect(adapter).toContain('post("/adapter/v1/events"');
    expect(adapter).toContain('post("/adapter/v1/poll"');
    expect(adapter).not.toContain("AI_MMO.sidecar_post(");
    expect(adapter).not.toContain("io.popen");
  });

  test("uses an acknowledged native whisper boundary and ASCII-safe client text", async () => {
    const bootstrap = await read("00_bootstrap.lua");
    const adapter = await read("01_soul_adapter.lua");
    const alePatch = await Bun.file(new URL("../../runtime/patches/mod-ale-whisper-delivery.patch", import.meta.url)).text();
    const eligibilityPatch = await Bun.file(new URL("../../runtime/patches/mod-ale-whisper-eligibility.patch", import.meta.url)).text();
    const setup = await Bun.file(new URL("../../scripts/setup-playerbots-runtime.sh", import.meta.url)).text();
    expect(bootstrap).toContain("function AI_MMO.client_text(value)");
    expect(bootstrap).toContain('{ "\\226\\128\\153", "\'" }');
    expect(bootstrap).toContain('text = text:gsub("[\\194-\\244][\\128-\\191]*", "?")');
    expect(adapter).toContain("bot:SendWhisperToPlayer(text, to) == false");
    expect(adapter).toContain("local text = AI_MMO.client_text(action.text");
    expect(alePatch).toContain("int SendWhisperToPlayer(lua_State* L, Unit* unit)");
    expect(alePatch).toContain("target->SendDirectMessage(&data)");
    expect(eligibilityPatch).toContain("!target->isAcceptWhispers()");
    expect(eligibilityPatch).toContain("target->GetSocial()->HasIgnore(sender->GetGUID())");
    expect(setup).toContain('"src/LuaEngine/LuaFunctions.cpp" \'"SendWhisperToPlayer"\'');
  });

  test("party commands keep native group state, bounded fanout, and observed outcomes", async () => {
    const source = await read("playerbot_group.lua");
    for (const anchor of [
      "MAX_PARTY_BOTS = 4",
      "GetMostPointsTalentTree",
      "IsUsingLfg",
      "InRandomLfgDungeon",
      "IsLFGGroup",
      "allow_all_proven",
      'pending.completion = "following"',
      'kind = "group.outcome"',
      'record_group_outcome(liveBot, "completed"',
      'record_group_outcome(liveBot, "timeout"',
      'record_group_outcome(bot, "rejected"',
      "resolve_live_player(pending.sender_guid)",
    ]) {
      expect(source).toContain(anchor);
    }
    expect(source).not.toContain("function group.classify");
    expect(source).not.toContain("function group.plan");
  });

  test("uses ALE's pinned event ids", async () => {
    const adapter = await read("01_soul_adapter.lua");
    expect(adapter).toContain("CHAT = 18, WHISPER = 19, GROUP_CHAT = 20");
    expect(adapter).toContain("FIRST_LOGIN = 30, ENTER_COMBAT = 33, COMPLETE_QUEST = 54, CAN_GROUP_INVITE = 55");
    expect(adapter).toContain("COMMAND = 42");
  });
});
