import { afterEach, describe, expect, test } from "bun:test";
import type mysql from "mysql2/promise";
import { setPoolForTests } from "./db.ts";
import { playerbotRoute, PlayerbotGroupEventSchema } from "./routes/playerbot.ts";
import { soulProgramRoute } from "./routes/soul-program.ts";
import { createPopulationRoute } from "./routes/population.ts";
import { buildForeverPlayerbotGroupAction } from "./playerbot-group.ts";

const repoRoot = new URL("../../", import.meta.url);
const originalDialect = process.env.AI_MMO_CORE_DIALECT;

interface CapturedQuery {
  sql: string;
  params: unknown[];
}

function installMockPool(
  responder: (sql: string, params: unknown[]) => unknown,
): CapturedQuery[] {
  const queries: CapturedQuery[] = [];
  const fakePool = {
    async execute(sql: string, params: unknown[] = []) {
      queries.push({ sql, params });
      return [responder(sql, params), []];
    },
    async query(sql: string, params: unknown[] = []) {
      queries.push({ sql, params });
      return [responder(sql, params), []];
    },
  } as unknown as mysql.Pool;
  setPoolForTests(fakePool);
  return queries;
}

afterEach(() => {
  setPoolForTests(null);
  if (originalDialect === undefined) {
    delete process.env.AI_MMO_CORE_DIALECT;
  } else {
    process.env.AI_MMO_CORE_DIALECT = originalDialect;
  }
});

describe("WoW Forever sidecar + AiSoulBridge contracts", () => {
  test("routes /playerbot/lookup and /playerbot/strategy-state against Forever schemas when AI_MMO_CORE_DIALECT=forever", async () => {
    process.env.AI_MMO_CORE_DIALECT = "forever";
    const queries = installMockPool((sql) => {
      if (sql.includes("FROM soul_playerbot sp")) {
        return [{ soul_id: 42, character_name: "KAELEN" }];
      }
      if (sql.includes("playerbot_v2_personality")) {
        return [
          {
            skill_tier: 2,
            verbosity: 0,
            aggression: 3,
            risk_tolerance: 3,
            politeness: 2,
            loyalty: 2,
            activity_pref: 0x1b,
          },
        ];
      }
      return [];
    });

    const lookupRes = await playerbotRoute.request("/lookup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ character_guid: 777 }),
    });
    expect(lookupRes.status).toBe(200);
    expect(await lookupRes.json()).toEqual({
      soul_id: 42,
      character_name: "KAELEN",
      canonical_name: "Kaelen",
    });
    expect(queries[0]?.sql).toContain("JOIN characters.characters ch");
    expect(queries[0]?.sql).not.toContain("acore_characters");

    const stratRes = await playerbotRoute.request("/strategy-state", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ character_guid: 777 }),
    });
    expect(stratRes.status).toBe(200);
    expect(await stratRes.json()).toEqual({
      character_guid: 777,
      non_combat_state: "verbosity=0,politeness=2,loyalty=2,activity_pref=27",
      combat_state: "aggression=3,risk_tolerance=3,skill_tier=2",
    });
    expect(queries[1]?.sql).toContain("FROM characters.playerbot_v2_personality");
  });

  test("preserves acore_playerbots.playerbots_db_store on /playerbot/strategy-state when dialect is default acore", async () => {
    delete process.env.AI_MMO_CORE_DIALECT;
    const queries = installMockPool((sql) => {
      if (sql.includes("playerbots_db_store")) {
        return [
          { key: "nc", value: "+grind,+loot" },
          { key: "co", value: "-flee" },
        ];
      }
      return [];
    });

    const res = await playerbotRoute.request("/strategy-state", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ character_guid: 501 }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      character_guid: 501,
      non_combat_state: "+grind,+loot",
      combat_state: "-flee",
    });
    expect(queries[0]?.sql).toContain("FROM acore_playerbots.playerbots_db_store");
  });

  test("returns v2_plan from /soul/program/current in forever dialect and omits it in acore dialect", async () => {
    const storedProgram = {
      objective: {
        kind: "level_up",
        target_text: "reach level 20 in Westfall",
        target_amount: 20,
        deadline_days: 3,
      },
      pb_strategies: {
        enable: ["grind", "loot"],
        disable: ["pvp"],
      },
      dispositions: {
        aggression: 0.78,
        sociability: 0.85,
        caution: 0.45,
        greed: 0.35,
        bravery: 0.82,
      },
      reactions: [],
    };

    installMockPool((sql) => {
      if (sql.includes("FROM soul s JOIN soul_playerbot sp")) {
        return [
          {
            id: 19,
            name: "Mirabel",
            persona_json: {},
            spawn_zone: "Westfall",
            primary_goal: "clear Deadmines",
          },
        ];
      }
      if (sql.includes("FROM soul_program")) {
        return [
          {
            program_json: JSON.stringify(storedProgram),
            compiled_at: "2026-11-03T12:00:00.000Z",
            trigger: "login",
            model: "gpt-5.6-luna",
          },
        ];
      }
      return [];
    });

    process.env.AI_MMO_CORE_DIALECT = "forever";
    const foreverRes = await soulProgramRoute.request("/current", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ character_guid: 901 }),
    });
    expect(foreverRes.status).toBe(200);
    const foreverJson = (await foreverRes.json()) as {
      v2_plan?: {
        personality: { verbosity: number };
        expected_non_combat_state: string;
        expected_combat_state: string;
      };
    };
    expect(foreverJson.v2_plan).toBeDefined();
    expect(foreverJson.v2_plan?.personality.verbosity).toBe(0);
    expect(foreverJson.v2_plan?.expected_non_combat_state).toStartWith("verbosity=0,");

    process.env.AI_MMO_CORE_DIALECT = "acore";
    const acoreRes = await soulProgramRoute.request("/current", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ character_guid: 901 }),
    });
    expect(acoreRes.status).toBe(200);
    const acoreJson = (await acoreRes.json()) as Record<string, unknown>;
    expect(acoreJson.v2_plan).toBeUndefined();
  });

  test("reconciles offline population rows against characters.characters in forever dialect", async () => {
    process.env.AI_MMO_CORE_DIALECT = "forever";
    const queries = installMockPool((sql) => {
      if (sql.includes("FROM soul_population_state pop")) {
        return [{ soul_id: 7, tier: "hot", admission_reason: "near_human" }];
      }
      return { affectedRows: 1 };
    });

    const popRoute = createPopulationRoute();
    const res = await popRoute.request("/reconcile", { method: "POST" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ reconciled: 1, bounded: false });
    expect(queries[0]?.sql).toContain("JOIN characters.characters ch");
  });

  test("maps Forever group intents to PlayerbotV2 actions and validates group-event telemetry", () => {
    const leaderGroupedCtx = {
      grouped: true,
      bot_in_other_group: false,
      sender_is_leader: true,
      allow_all_proven: true,
      in_lfg: false,
      in_dungeon: false,
      member_count: 2,
    };

    const fillAction = buildForeverPlayerbotGroupAction(
      { kind: "queue" },
      leaderGroupedCtx,
    );
    expect(fillAction.chat_command).toBe("lfg_fill");
    expect(fillAction.completion).toBe("party_filled");

    const roleAction = buildForeverPlayerbotGroupAction(
      { kind: "role", role: "healer" },
      leaderGroupedCtx,
    );
    expect(roleAction.chat_command).toBe("setrole healer");

    for (const cmd of [
      "accept",
      "lfg_fill",
      "setrole tank",
      "setrole healer",
      "setrole dps",
      "setrole clear",
    ] as const) {
      expect(
        PlayerbotGroupEventSchema.parse({
          character_guid: 777,
          outcome: "completed",
          completion: "grouped",
          command: cmd,
          member_count: 2,
          in_lfg: false,
          in_dungeon: false,
          correlation_id: "33333333-3333-4333-8333-333333333333",
        }).command,
      ).toBe(cmd);
    }
  });

  test("enforces C++ AiSoulBridge thread-safety, licensing, INI, and post-delivery ack contracts", async () => {
    const [
      licenseText,
      cmakeText,
      confDistText,
      confDefaultText,
      bridgeCpp,
      adapterCpp,
      chatCpp,
      publicChatTs,
      chatObserveTs,
      scriptsCpp,
      httpCpp,
      patchText,
      setupSh,
    ] = await Promise.all([
      Bun.file(new URL("runtime/forever/modules/AiSoulBridge/LICENSE", repoRoot)).text(),
      Bun.file(new URL("runtime/forever/modules/AiSoulBridge/CMakeLists.txt", repoRoot)).text(),
      Bun.file(new URL("runtime/forever/modules/AiSoulBridge/conf/ai_soul_bridge.conf.dist", repoRoot)).text(),
      Bun.file(new URL("runtime/forever/modules/AiSoulBridge/conf/zz-ai-soul-bridge.conf", repoRoot)).text(),
      Bun.file(new URL("runtime/forever/modules/AiSoulBridge/AiSoulBridge.cpp", repoRoot)).text(),
      Bun.file(new URL("runtime/forever/modules/AiSoulBridge/AiSoulAdapter.cpp", repoRoot)).text(),
      Bun.file(new URL("runtime/forever/modules/AiSoulBridge/AiSoulChat.cpp", repoRoot)).text(),
      Bun.file(new URL("sidecar/src/adapter/controllers/public-chat.ts", repoRoot)).text(),
      Bun.file(new URL("sidecar/src/adapter/chat-observe.ts", repoRoot)).text(),
      Bun.file(new URL("runtime/forever/modules/AiSoulBridge/AiSoulBridgeScripts.cpp", repoRoot)).text(),
      Bun.file(new URL("runtime/forever/modules/AiSoulBridge/AiSoulHttpClient.cpp", repoRoot)).text(),
      Bun.file(new URL("runtime/forever/patches/0001-playerbot-v2-soul-hooks.patch", repoRoot)).text(),
      Bun.file(new URL("scripts/setup-forever-runtime.sh", repoRoot)).text(),
    ]);

    expect(licenseText).toContain("SPDX-License-Identifier: GPL-2.0-or-later");
    expect(licenseText).toContain("GNU General Public License");
    expect(cmakeText).toContain("trinity_add_module(ai-soul-bridge AddSC_ai_soul_bridge");
    expect(confDistText.trimStart()).toStartWith("[ai_soul_bridge]");
    expect(confDefaultText.trimStart()).toStartWith("[ai_soul_bridge]");

    // Map-thread hooks only queue events; world-thread OnBeforeMapsUpdate drains them.
    expect(scriptsCpp).toContain("void OnBeforeMapsUpdate(uint32 diff) override");
    expect(scriptsCpp).toContain("Bridge::Instance().OnWorldUpdate(diff)");

    // Non-reentrant whisper delivery avoids firing sScriptMgr->OnPlayerChat again.
    expect(bridgeCpp).toContain("WorldPackets::Chat::Chat packet;");
    expect(bridgeCpp).toContain("target->SendDirectMessage(packet.Write());");
    expect(bridgeCpp).not.toContain("bot->Whisper(");

    // Public channel lines are acked to the sidecar, which confirms delivery only
    // when the engine reports success.
    // The adapter hands bot.channel to AiSoulChat and reports its error/data as the action.result.
    expect(adapterCpp).toContain("if (Chat::Handles(kind))");
    expect(adapterCpp).toContain("Chat::ActionResult r = Chat::Execute(kind, actionJson);");
    expect(adapterCpp).toContain("error = v2Error.c_str();");
    expect(adapterCpp).toContain("Report(id, error == nullptr, error, resultData);");
    expect(chatCpp).toContain('kind == "bot.channel"');
    expect(chatCpp).toContain("return ChannelLine(a);");
    // General: only a joined channel the bot may speak in (mute, moderation, CanSpeak); every
    // other outcome is an error result, never a silent success.
    expect(chatCpp).toContain('return Fail("channel_unavailable");');
    expect(chatCpp).toContain('return Fail("cannot_say");');
    expect(chatCpp).toContain("general->Say(bot->GetGUID(), text, LANG_UNIVERSAL);");
    expect(chatCpp).toContain('return Bridge::DeliverPublicChannelLine(bot, channel, text) ? ActionResult{} : Fail("channel_unavailable");');
    // The sidecar emits bot.channel acked and confirms /chat-delivery only on an ok result.
    expect(chatObserveTs).toContain("onResult(result) {");
    expect(publicChatTs).toContain('const sent = await acked(ctx, { kind: "bot.channel"');
    const okGate = publicChatTs.indexOf("if (sent?.ok !== true) {");
    const confirm = publicChatTs.indexOf('"/chat-delivery", { delivery_id: deliveryId }');
    expect(okGate).toBeGreaterThan(0);
    expect(confirm).toBeGreaterThan(okGate);
    expect(publicChatTs.slice(okGate, confirm)).toContain("cancel(ctx, deliveryId);");
    expect(publicChatTs.slice(okGate, confirm)).toContain("return;");
    expect(publicChatTs.match(/"\/chat-delivery"/g)?.length).toBe(1);

    // The bridge keeps no legacy sidecar routes: only the soul-bot lookup.
    expect(bridgeCpp).toContain('"/playerbot/lookup"');
    for (const legacy of ["/playerbot/chat", "/soul/observe", "/soul/program", "/population/", "/world/players"]) {
      expect(bridgeCpp).not.toContain(`"${legacy}`);
    }

    // HTTP client strips WoW pipe escape codes and sets Bearer auth.
    expect(httpCpp).toContain("http::field::authorization");
    expect(httpCpp).toContain("Bearer ");

    // PlayerbotV2 patch hydrates playerbot_v2_personality on login and suppresses canned chatter.
    expect(patchText).toContain("FROM playerbot_v2_personality WHERE character_guid_low={}");
    expect(patchText).toContain("SetExternalChatSuppressFn");
    expect(patchText).toContain("IsExternalChatSuppressed");
    expect(setupSh).toContain("0001-playerbot-v2-soul-hooks.patch");
  });
});
