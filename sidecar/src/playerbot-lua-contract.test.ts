import { describe, expect, test } from "bun:test";

const luaRoot = new URL("../../lua/scripts/", import.meta.url);

describe("Playerbot Lua production contracts", () => {
  test("native current-consent endpoint reaches installed and existing runtimes without enabling execution", async () => {
    for (const path of ["runtime/docker-compose.override.yml", "runtime/community-policy.override.yml"]) {
      const source=await Bun.file(new URL(`../../${path}`,import.meta.url)).text();
      const section=source.split(/^  (?=[a-z][a-z-]*:)/m).find(value=>value.startsWith("ac-worldserver:"));
      expect(section).toContain('AI_MMO_SOUL_NATIVE_CONSENT_IPV4: "${AI_MMO_SOUL_NATIVE_CONSENT_IPV4:-}"');
      expect(section).toContain('AI_MMO_SOUL_NATIVE_CONSENT_PORT: "${AI_MMO_SOUL_NATIVE_CONSENT_PORT:-8787}"');
      expect(section).not.toContain('AI_MMO_SOUL_DUNGEON_ENABLED: "1"');
      expect(section).not.toContain('AI_MMO_SOUL_DUNGEON_MOTOR_ENABLED: "1"');
    }
  });
  test("crafting trials reach both containers and stay disabled by default", async () => {
    for (const path of ["runtime/docker-compose.override.yml", "runtime/community-policy.override.yml"]) {
      const source=await Bun.file(new URL(`../../${path}`,import.meta.url)).text();
      const sections=source.split(/^  (?=[a-z][a-z-]*:)/m);
      for (const service of ["ac-worldserver", "ai-mmo-sidecar"]) {
        const section=sections.find(value=>value.startsWith(`${service}:`));
        expect(section).toContain('LIVING_WORLD_PRODUCTION_TRIAL_ID: "${LIVING_WORLD_PRODUCTION_TRIAL_ID:-}"');
        if (service==="ac-worldserver") {
          for (const suffix of ["SOUL_ID", "BUYER_SOUL_ID", "SPELL_ID", "DESIRED_COUNT", "REAGENT_RESERVE", "DEADLINE_UNIX"]) {
            const key=`LIVING_WORLD_PRODUCTION_${suffix}`;
            expect(section).toContain(`${key}: "\${${key}:-}"`);
          }
        }
      }
    }
  });
  test("normal-travel trials disable native group auto-summoning at every setup layer", async () => {
    const setup=await Bun.file(new URL("../../scripts/setup-playerbots-runtime.sh",import.meta.url)).text();
    const compose=await Bun.file(new URL("../../runtime/docker-compose.override.yml",import.meta.url)).text();
    const pairing=await Bun.file(new URL("02_quest_pairing.lua",luaRoot)).text();
    expect(setup).toContain('set_conf "AiPlayerbot.SummonWhenGroup" "0"');
    expect(compose).toContain('AC_AI_PLAYERBOT_SUMMON_WHEN_GROUP: "0"');
    expect(pairing).toContain("os.getenv('AC_AI_PLAYERBOT_SUMMON_WHEN_GROUP')~='0'");
    const launcher=await Bun.file(new URL("../../scripts/compose.sh",import.meta.url)).text();
    const policy=await Bun.file(new URL("../../runtime/community-policy.override.yml",import.meta.url)).text();
    expect(launcher).toContain('-f "$PROJECT_ROOT/runtime/community-policy.override.yml"');
    expect(policy).toContain('AC_AI_PLAYERBOT_SUMMON_WHEN_GROUP: "0"');
  });
  test("authenticates sidecar calls and fails closed without an internal token", async () => {
    const source = await Bun.file(new URL("00_bootstrap.lua", luaRoot)).text();
    expect(source).toContain('AI_MMO.SIDECAR_TOKEN = os.getenv("AI_MMO_SIDECAR_TOKEN") or ""');
    expect(source).toContain('requestHeaders.Authorization = "Bearer " .. AI_MMO.SIDECAR_TOKEN');
    expect(source).toContain('error = "internal_token_unavailable"');
    expect(source).toContain('function AI_MMO.sidecar_get(path)');
    expect(source).toContain("local function write_private_temp(contents)");
    expect(source).toContain('os.execute(string.format("chmod 600 %q", path))');
    expect(source).toContain("--header @%q");
    expect(source).not.toContain('-H "Authorization: Bearer %s"');
  });

  test("serializes strategy changes and verifies persisted acknowledgements", async () => {
    const source = await Bun.file(new URL("playerbot_program.lua", luaRoot)).text();
    expect(source).toContain("SplitStrategyCommands");
    expect(source).toContain("/playerbot/strategy-state");
    expect(source).toContain("CommandIsAcknowledged");
    expect(source).toContain("verified soul program");
    expect(source).toContain("VERIFY_ATTEMPTS = 5");
    expect(source).toContain("VERIFY_BASE_DELAY_MS = 1000");
    expect(source).toContain("VERIFY_MAX_DELAY_MS = 8000");
    expect(source).toContain("pending.index = pending.index + 1");
  });

  test("recovers a stalled autonomous bot but preserves intentional rest", async () => {
    const source = await Bun.file(new URL("playerbot_program.lua", luaRoot)).text();
    expect(source).toContain("STALLED_SECONDS");
    expect(source).toContain("INTENTIONAL_REST");
    expect(source).toContain('objective_kind") == "rest_recover"');
    expect(source).toContain("idle recovery:");
    expect(source).toContain("ApplyStoredOrCompile(bot)");
    expect(source).toContain("AI_MMO.with_playerbot_request");
    expect(source).not.toContain("AI_MMO.sidecar_post(");
    expect(source).toContain("RECOVERY_BASE_COOLDOWN_SECONDS");
    expect(source).toContain("RECOVERY_MAX_COOLDOWN_SECONDS");
    expect(source).toContain("current.nextRecoveryAt = now + cooldown");
  });

  test("propagates authoritative bot/player identities for whispers and near-bot say", async () => {
    const source = await Bun.file(new URL("playerbot_bridge.lua", luaRoot)).text();
    expect(source).toContain("local CHAT_MSG_SAY = 0x01");
    expect(source).toContain("chatType~=CHAT_MSG_SAY");
    expect(source).toContain("character_guid = speaker:GetGUIDLow()");
    expect(source).toContain("FindNearestRealPlayer");
    expect(source).toContain("body.proactive = true");
    expect(source).toContain("body.player_guid = addressingPlayer:GetGUIDLow()");
  });

  test("uses an acknowledged native whisper boundary and ASCII-safe client text", async () => {
    const bootstrap = await Bun.file(new URL("00_bootstrap.lua", luaRoot)).text();
    const bridge = await Bun.file(new URL("playerbot_bridge.lua", luaRoot)).text();
    const alePatch = await Bun.file(new URL(
      "../../runtime/patches/mod-ale-whisper-delivery.patch",
      import.meta.url,
    )).text();
    const eligibilityPatch = await Bun.file(new URL(
      "../../runtime/patches/mod-ale-whisper-eligibility.patch",
      import.meta.url,
    )).text();
    const setup = await Bun.file(new URL("../../scripts/setup-playerbots-runtime.sh", import.meta.url)).text();
    expect(bootstrap).toContain("function AI_MMO.client_text(value)");
    expect(bootstrap).toContain('{ "\\226\\128\\153", "\'" }');
    expect(bootstrap).toContain('{ "\\226\\128\\166", "..." }');
    expect(bootstrap).toContain('text = text:gsub("[\\194-\\244][\\128-\\191]*", "?")');
    expect(bridge).toContain("SendWhisperToPlayer(safeText, target)");
    expect(bridge).toContain('delivered ~= true');
    expect(bridge).toContain("mapped player whisper received bytes=%d");
    expect(bridge).toContain("IsNativeReadyCheckInventory");
    expect(bridge).toContain("suppressed native Playerbot ready-check inventory chatter");
    expect(bridge).not.toContain("whisper from %s to %s: %s");
    expect(bridge).not.toContain("bot:Yell(text, 0)");
    expect(alePatch).toContain("int SendWhisperToPlayer(lua_State* L, Unit* unit)");
    expect(alePatch).toContain('{ "SendWhisperToPlayer", &LuaUnit::SendWhisperToPlayer }');
    expect(alePatch).toContain("target->SendDirectMessage(&data)");
    expect(eligibilityPatch).toContain("!target->isAcceptWhispers()");
    expect(eligibilityPatch).toContain("target->GetSocial()->HasIgnore(sender->GetGUID())");
    expect(eligibilityPatch).toContain('ALEIncludes.h');
    expect(eligibilityPatch).toContain('#include "SocialMgr.h"');
    expect(alePatch).toContain("ALE::Push(L, true)");
    expect(setup).toContain('"src/LuaEngine/LuaFunctions.cpp" \'"SendWhisperToPlayer"\'');
    expect(setup).toContain('"src/LuaEngine/methods/UnitMethods.h" "target->isAcceptWhispers()"');
  });

  test("keeps registered soul conversation hooks on ALE HttpRequest", async () => {
    for (const file of ["playerbot_bridge.lua", "npc_chat.lua", "soul_trade.lua", "soul_observe.lua"]) {
      const source = await Bun.file(new URL(file, luaRoot)).text();
      expect(source).toContain("AI_MMO.sidecar_post_async(");
      expect(source).not.toContain("AI_MMO.sidecar_post(");
    }
    const bridge = await Bun.file(new URL("playerbot_bridge.lua", luaRoot)).text();
    expect(bridge).toContain("find_playerbot_soul_async");
    expect(bridge).toContain("The asynchronous durable mapping below is authoritative");
    expect(bridge).not.toContain("not AI_MMO.is_playerbot_session(target)");
    expect(bridge).toContain("StartNextConversation");
    expect(bridge).toContain("return false");
  });

  test("uses native group state, bounded fanout, and ownership-gated follow", async () => {
    const source = await Bun.file(new URL("playerbot_group.lua", luaRoot)).text();
    for (const anchor of [
      "MAX_PARTY_BOTS = 4",
      "find_playerbot_soul_async",
      "GetMostPointsTalentTree",
      "IsUsingLfg",
      "InRandomLfgDungeon",
      "IsLFGGroup",
      "IsLeader",
      "allow_all_proven",
      'pending.completion = "following"',
      'sidecar_post_async("/playerbot/group-event"',
      'record_group_outcome(liveBot, "completed"',
      'record_group_outcome(liveBot, "timeout"',
      'record_group_outcome(bot, "rejected"',
      "correlation_id = decision and decision.correlation_id",
      "sender_guid = senderGuid",
      "resolve_live_player(pending.sender_guid)",
    ]) {
      expect(source).toContain(anchor);
    }
    const bridge = await Bun.file(new URL("playerbot_bridge.lua", luaRoot)).text();
    expect(bridge).toContain("NewGroupCorrelationId");
    expect(bridge).toContain("body.group_correlation_id = correlationId");
    expect(bridge).toContain("groupDecision.decision.correlation_id = correlationId");
  });

  test("uses the pinned ALE event ids for every observation milestone", async () => {
    const source = await Bun.file(new URL("soul_observe.lua", luaRoot)).text();
    expect(source).not.toContain("RegisterPlayerEvent(55,");
    expect(source).not.toContain("RegisterPlayerEvent(20,");
    for (const eventId of [33, 13, 8, 6, 54, 63]) {
      expect(source).toContain(`RegisterPlayerEvent(${eventId}`);
    }
    expect(source).not.toContain("RegisterPlayerEvent(12");
  });

  test("routes party, raid and battleground chat through grounded native coordination", async () => {
    const source = await Bun.file(new URL("06_playerbot_coordination.lua", luaRoot)).text();
    for (const anchor of [
      "RegisterPlayerEvent(20,handle)", "MAX_READERS, MAX_ACTORS", "MAX_ACTORS, POLL_MS, POLLS = 40, 8",
      "do attack enemy flag carrier", "do bg protect fc", "do bg tactics", "do attack my target",
      "go 857.674;1146.16;11.529", "go 1144.9;850.049;-110.522",
      "GetQuestStatus", "already finished that quest", "quest_link_required",
      "coordination-event", "'issued'", "'completed'", "'timeout'",
      "group_context", "A suggested tactic is a proposal", "Model output is dialogue only",
      "[2]='party'", "[3]='raid'", "channel=='raid' and 3 or 2",
      "kind='tank_lead'", "group:SetLeader(tank:GetGUID())", "is_leader(group,tank)",
      "the human party leader has to hand off lead", "the whole party needs to be together inside the dungeon",
    ]) expect(source).toContain(anchor);
    expect(source).not.toContain("handle(20,bot,line");
    const bridge = await Bun.file(new URL("playerbot_bridge.lua", luaRoot)).text();
    expect(bridge).not.toContain("RegisterPlayerEvent(20, HandleGroupChat)");
  });

  test("does not invoke ALE Player tostring while throttling observations", async () => {
    const source = await Bun.file(new URL("soul_observe.lua", luaRoot)).text();
    expect(source).toContain('string.format("%u:%s", tonumber(pid) or 0, eventKind)');
    expect(source).not.toContain('tostring(pid) .. ":" .. eventKind');
    expect(source).not.toContain('string.format("%s (level %d)", name, lvl)');
  });
});
