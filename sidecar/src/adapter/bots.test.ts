import { afterEach, describe, expect, test } from "bun:test";
import type mysql from "mysql2/promise";
import { Hono } from "hono";
import { setPoolForTests } from "../db.ts";
import { classifyWhisperIntent } from "./controllers/bot-chat.ts";
import { createAdapterRuntime } from "./controllers/index.ts";
import { signalsFor } from "./controllers/population.ts";
import { clampPersonality, commandAcknowledged, idleStalled, splitStrategyCommands } from "./controllers/program.ts";
import { pickScenario } from "./controllers/social.ts";
import { featureRoutes } from "./feature-routes.ts";
import type { AdapterRuntime } from "./runtime.ts";

const original = { ...featureRoutes };
const originalEnv = { ...process.env };
afterEach(() => {
  Object.assign(featureRoutes, original);
  for (const k of ["AI_MMO_PLAYERBOT_PUBLIC_CHAT", "AI_MMO_PLAYERBOT_DINGS", "AI_MMO_CORE_DIALECT"]) {
    if (originalEnv[k] === undefined) delete process.env[k];
    else process.env[k] = originalEnv[k];
  }
  setPoolForTests(null);
});

type Calls = Array<{ path: string; body: Record<string, unknown> }>;

function stubRoute(name: keyof typeof featureRoutes, calls: Calls, replies: Record<string, (body: Record<string, unknown>) => unknown>) {
  const route = new Hono();
  route.post("/*", async (c) => {
    const body = (await c.req.json()) as Record<string, unknown>;
    calls.push({ path: c.req.path, body });
    const reply = replies[c.req.path];
    return reply ? c.json(reply(body) as object) : c.json({ error: "not stubbed" }, 404);
  });
  featureRoutes[name] = route;
}

const MAPPED = new Set([900, 901]);
function playerbotStub(calls: Calls, chat: (body: Record<string, unknown>) => unknown = () => ({ say: "Sure thing." }), extra: Record<string, (b: Record<string, unknown>) => unknown> = {}) {
  stubRoute("population", calls, { "/admission": () => ({ tier: "hot" }), "/reconcile": () => ({ reconciled: 0 }) });
  stubRoute("soulObserve", calls, { "/": () => ({ observers_notified: 0 }) });
  stubRoute("playerbot", calls, {
    "/lookup": (b) => ({ soul_id: MAPPED.has(Number(b.character_guid)) ? 40 + Number(b.character_guid) - 900 : null }),
    "/chat": chat,
    "/chat-delivery": () => ({ ok: true }),
    "/group-event": () => ({ ok: true }),
    ...extra,
  });
}

function clock(start = 1_000_000) {
  let t = start;
  return { now: () => t, advance: (ms: number) => { t += ms; } };
}

const human = { guid: 7, name: "Blah", level: 20, class: 1, map: 0, x: 100, y: 100, z: 50 };
const kaelen = { guid: 900, name: "Kaelen", level: 21, class: 8, race: 1, map: 0, zone: 12, x: 105, y: 100, z: 50, o: 0, is_bot: true };
const stranger = { ...kaelen, guid: 950, name: "Randobot" };
const groupContext = {
  grouped: false, bot_in_other_group: false, sender_is_leader: false, allow_all_proven: false,
  in_lfg: false, in_dungeon: false, member_count: 0,
};

async function snapshot(runtime: AdapterRuntime, bots: object[] = [kaelen], humans: object[] = [human]) {
  const res = await runtime.dispatch("acore", [{ kind: "world.snapshot", humans, bots, creatures: [] }]);
  return res.actions.map((q) => q.action);
}

function drained(runtime: AdapterRuntime) {
  return runtime.drain("acore", 64).map((q) => q.action);
}

describe("bot chat", () => {
  test("whisper to a mapped bot replies in character and forwards the party command", async () => {
    const calls: Calls = [];
    const correlation = "11111111-1111-4111-8111-111111111111";
    playerbotStub(calls, () => ({
      say: "Sending an invite.",
      correlation_id: correlation,
      group_action: { chat_command: "invite", completion: "grouped", acknowledgement: "Inviting.", timeout_ms: 5000, fanout_limit: 1, follow_after_group: false },
    }));
    const runtime = createAdapterRuntime();
    await runtime.dispatch("acore", [{ kind: "player.chat", player: human, channel: "whisper", text: "inv me please", target: kaelen, group_context: groupContext }]);
    await runtime.settle();
    const chat = calls.find((c) => c.path === "/chat")!;
    expect(chat.body).toMatchObject({
      soul_id: 40, character_guid: 900, player_guid: 7, original_msg: "inv me please", channel: "whisper", group_context: groupContext,
    });
    expect(String(chat.body.hint)).toContain("player wants to group");
    expect(drained(runtime)).toEqual([
      { kind: "bot.whisper", bot: 900, to: 7, text: "Sending an invite." },
      {
        kind: "bot.group", bot: 900, sender: 7, chat_command: "invite", completion: "grouped", acknowledgement: "Inviting.",
        correlation_id: correlation, timeout_ms: 5000, fanout_limit: 1, follow_after_group: false,
      },
    ]);
  });

  test("unmapped bots, bot senders, and command-like whispers get nothing", async () => {
    const calls: Calls = [];
    playerbotStub(calls);
    const runtime = createAdapterRuntime();
    await runtime.dispatch("acore", [
      { kind: "player.chat", player: human, channel: "whisper", text: "hello", target: stranger },
      { kind: "player.chat", player: { ...kaelen, guid: 901 }, channel: "whisper", text: "hello", target: kaelen },
      { kind: "player.chat", player: human, channel: "whisper", text: ".bot help", target: kaelen },
    ]);
    await runtime.settle();
    expect(calls.filter((c) => c.path === "/chat")).toHaveLength(0);
    expect(drained(runtime)).toEqual([]);
  });

  test("replies to one pair stay in order", async () => {
    const calls: Calls = [];
    const order: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    playerbotStub(calls, (b) => {
      order.push(String(b.original_msg));
      return { say: `re: ${b.original_msg}` };
    });
    const slowFirst = featureRoutes.playerbot;
    const wrapped = new Hono();
    wrapped.post("/*", async (c) => {
      const body = await c.req.json();
      if (c.req.path === "/chat" && body.original_msg === "first") await gate;
      return slowFirst.request(c.req.path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    });
    featureRoutes.playerbot = wrapped;
    const runtime = createAdapterRuntime();
    await runtime.dispatch("acore", [
      { kind: "player.chat", player: human, channel: "whisper", text: "first", target: kaelen },
      { kind: "player.chat", player: human, channel: "whisper", text: "second", target: kaelen },
    ]);
    setTimeout(release, 20);
    await runtime.settle();
    expect(order).toEqual(["first", "second"]);
    expect(drained(runtime).map((a) => (a as { text: string }).text)).toEqual(["re: first", "re: second"]);
  });

  test("/say naming a nearby mapped bot gets a bot.say reply", async () => {
    const calls: Calls = [];
    playerbotStub(calls, () => ({ say: "You called?" }));
    const runtime = createAdapterRuntime();
    await snapshot(runtime, [stranger, { ...kaelen, x: 120 }]);
    await runtime.dispatch("acore", [{ kind: "player.chat", player: human, channel: "say", text: "hey kaelen, got a sec" }]);
    await runtime.settle();
    expect(drained(runtime)).toEqual([{ kind: "bot.say", bot: 900, text: "You called?" }]);
  });

  test("a party question is answered by the first mapped bot in the group", async () => {
    const calls: Calls = [];
    playerbotStub(calls, () => ({ say: "Left at the fork." }));
    const runtime = createAdapterRuntime();
    await snapshot(runtime, [stranger, kaelen]);
    await runtime.dispatch("acore", [{ kind: "player.chat", player: human, channel: "party", text: "which way?", members: [7, 950, 900] }]);
    await runtime.dispatch("acore", [{ kind: "player.chat", player: human, channel: "party", text: "no question", members: [900] }]);
    await runtime.settle();
    expect(drained(runtime)).toEqual([{ kind: "bot.party", bot: 900, text: "Left at the fork." }]);
  });

  test("a held-back bot /say is rewritten near a human, else released unchanged", async () => {
    const calls: Calls = [];
    playerbotStub(calls, () => ({ say: "Lovely weather for murlocs." }));
    const runtime = createAdapterRuntime();
    await snapshot(runtime);
    await runtime.dispatch("acore", [{ kind: "bot.chat_out", bot: kaelen, channel: "say", text: "hello" }]);
    await runtime.settle();
    expect(drained(runtime)).toEqual([{ kind: "bot.say", bot: 900, text: "Lovely weather for murlocs." }]);
    expect(calls.find((c) => c.path === "/chat")!.body).toMatchObject({ proactive: true, hint: "You were about to say aloud: hello" });

    const far = await runtime.dispatch("acore", [{ kind: "bot.chat_out", bot: { ...kaelen, x: 900 }, channel: "say", text: "hi" }]);
    expect(far.actions.map((a) => a.action)).toEqual([{ kind: "bot.say", bot: 900, text: "hi" }]);
  });

  test("whisper intent classifier matches the Lua table", () => {
    expect(classifyWhisperIntent("can you carry me")).toBe("boost_request");
    expect(classifyWhisperIntent("need a rez")).toBe("heal_request");
    expect(classifyWhisperIntent("port to IF?")).toBe("port_request");
    expect(classifyWhisperIntent("WTS ore")).toBe("trade_inquiry");
    expect(classifyWhisperIntent("where is the inn?")).toBe("question");
    expect(classifyWhisperIntent("hi")).toBe("smalltalk");
  });

  test("group outcomes are recorded", async () => {
    const calls: Calls = [];
    playerbotStub(calls);
    const runtime = createAdapterRuntime();
    await runtime.dispatch("acore", [{
      kind: "group.outcome", bot: kaelen, correlation_id: "11111111-1111-4111-8111-111111111111",
      outcome: "completed", completion: "grouped", command: "invite", member_count: 2,
    }]);
    expect(calls.find((c) => c.path === "/group-event")!.body).toEqual({
      character_guid: 900, outcome: "completed", completion: "grouped", command: "invite",
      member_count: 2, in_lfg: false, in_dungeon: false, correlation_id: "11111111-1111-4111-8111-111111111111",
    });
  });
});

describe("social, public chat, population", () => {
  test("social scenarios follow the bot's state", () => {
    const bot = { ...kaelen, hp_pct: 100, mana_pct: 100, in_combat: false, in_group: false, in_lfg: false, in_instance: false, moving: false, role: "unknown" as const };
    expect(pickScenario({ ...bot, hp_pct: 10 }, human as never, 0)).toBe("ask_heal");
    expect(pickScenario({ ...bot, level: 70 }, { ...human, level: 10 } as never, 0.0)).toBe("offer_port");
    expect(pickScenario(bot, human as never, 0.99)).toBe("lfg_dungeon");
  });

  test("the social tick whispers one nearby human from one mapped bot", async () => {
    const calls: Calls = [];
    playerbotStub(calls, () => ({ say: "Need a hand?" }));
    const c = clock();
    const runtime = createAdapterRuntime({ clock: c.now, random: () => 0 });
    await snapshot(runtime, [stranger, kaelen]);
    c.advance(12_000);
    await snapshot(runtime, [stranger, kaelen]);
    await runtime.settle();
    expect(drained(runtime)).toEqual([{ kind: "bot.whisper", bot: 900, to: 7, text: "Need a hand?" }]);
    expect(calls.find((x) => x.path === "/chat")!.body).toMatchObject({ proactive: true, channel: "whisper" });
  });

  test("public chat is off by default; on, delivery is confirmed only after the engine acks", async () => {
    const calls: Calls = [];
    const delivery = "22222222-2222-4222-8222-222222222222";
    playerbotStub(calls, () => ({ say: "LFG Deadmines", delivery_id: delivery }));
    const c = clock();
    const runtime = createAdapterRuntime({ clock: c.now, random: () => 0 });
    await snapshot(runtime);
    c.advance(60_000);
    await snapshot(runtime);
    await runtime.settle();
    expect(calls.filter((x) => x.path === "/chat" && x.body.channel !== "whisper")).toHaveLength(0);

    process.env.AI_MMO_PLAYERBOT_PUBLIC_CHAT = "1";
    const on = createAdapterRuntime({ clock: c.now, random: () => 0 });
    await snapshot(on);
    c.advance(12_000);
    await snapshot(on);
    await on.settle();
    const action = on.drain("acore", 10).find((q) => q.action.kind === "bot.channel");
    expect(action!.action).toEqual({ kind: "bot.channel", bot: 900, channel: "general", text: "LFG Deadmines", delivery_id: delivery });
    expect(action!.ack).toBe(true);
    expect(calls.some((x) => x.path === "/chat-delivery")).toBe(false);
    await on.dispatch("acore", [{ kind: "action.result", action_id: action!.id, ok: true }]);
    expect(calls.find((x) => x.path === "/chat-delivery")!.body).toEqual({ delivery_id: delivery });
  });

  test("population reports mapped bots once per change, and logout as offline", async () => {
    const calls: Calls = [];
    playerbotStub(calls);
    stubRoute("population", calls, { "/admission": () => ({ tier: "hot" }), "/reconcile": () => ({ reconciled: 0 }) });
    const c = clock();
    const runtime = createAdapterRuntime({ clock: c.now });
    await snapshot(runtime, [stranger, kaelen]);
    c.advance(10_000);
    await snapshot(runtime, [stranger, kaelen]);
    await runtime.settle();
    c.advance(10_000);
    await snapshot(runtime, [stranger, kaelen]);
    await runtime.settle();
    const admissions = calls.filter((x) => x.path === "/admission");
    expect(admissions).toHaveLength(1);
    expect(admissions[0]!.body).toEqual({
      soul_id: 40,
      signals: { nearHuman: true, inCombat: false, inGroup: false, inLfg: false, inInstance: false, scheduledNow: true },
    });
    await runtime.dispatch("acore", [{ kind: "player.logout", player: kaelen }]);
    await runtime.settle();
    expect(calls.filter((x) => x.path === "/admission").at(-1)!.body).toMatchObject({ signals: { scheduledNow: false } });
  });

  test("signals use a 150 yd human radius", () => {
    const bot = { ...kaelen, x: 249, hp_pct: 100, mana_pct: 100, in_combat: true, in_group: false, in_lfg: false, in_instance: false, moving: false, role: "unknown" as const };
    expect(signalsFor(bot, [human as never])).toMatchObject({ nearHuman: true, inCombat: true });
    expect(signalsFor({ ...bot, x: 251 }, [human as never]).nearHuman).toBe(false);
  });
});

describe("soul programs", () => {
  test("strategy helpers split and verify nc/co commands", () => {
    expect(splitStrategyCommands("nc +rpg, -grind")).toEqual(["nc +rpg", "nc -grind"]);
    expect(splitStrategyCommands("")).toEqual([]);
    expect(commandAcknowledged("nc +rpg", "+rpg,+quest", "")).toBe(true);
    expect(commandAcknowledged("nc -grind", "+rpg", "")).toBe(true);
    expect(commandAcknowledged("co +flee", "", "+dps")).toBe(false);
  });

  test("personality values are clamped like the C++ bridge did", () => {
    expect(clampPersonality({ skill_tier: 9, verbosity: -1, activity_pref: 0xff })).toMatchObject({
      skill_tier: 3, verbosity: 0, activity_pref: 63, aggression: 2, mistake_rate: 2,
    });
  });

  test("3.3.5: login applies the stored program one verified command at a time", async () => {
    const calls: Calls = [];
    let state = { non_combat_state: "+grind", combat_state: "" };
    playerbotStub(calls, undefined, { "/strategy-state": () => state });
    stubRoute("soulProgram", calls, {
      "/current": () => ({ status: "ready", compiled_at: "v1", strategy_plan: { non_combat_command: "nc +rpg,-grind", combat_command: "" } }),
    });
    const c = clock();
    const runtime = createAdapterRuntime({
      clock: c.now,
      sleep: async () => { state = { non_combat_state: "+rpg", combat_state: "" }; },
    });
    await runtime.dispatch("acore", [{ kind: "player.login", player: kaelen }]);
    c.advance(5_000);
    await snapshot(runtime);
    await runtime.settle();
    expect(drained(runtime).filter((a) => a.kind === "bot.strategy")).toEqual([
      { kind: "bot.strategy", bot: 900, acore_commands: ["nc +rpg"] },
      { kind: "bot.strategy", bot: 900, acore_commands: ["nc -grind"] },
    ]);
    c.advance(60_000);
    await snapshot(runtime);
    await runtime.settle();
    expect(calls.filter((x) => x.path === "/current")).toHaveLength(1);
  });

  test("Forever: a missing program compiles, writes the PlayerbotV2 row, and sends the stance", async () => {
    process.env.AI_MMO_CORE_DIALECT = "forever";
    const sql: Array<{ sql: string; params: unknown[] }> = [];
    setPoolForTests({
      async execute(q: string, params: unknown[] = []) { sql.push({ sql: q, params }); return [{ affectedRows: 1 }, []]; },
    } as unknown as mysql.Pool);
    const calls: Calls = [];
    playerbotStub(calls);
    stubRoute("soulProgram", calls, {
      "/current": () => ({ status: "missing" }),
      "/": () => ({ status: "ready", v2_plan: { personality: { aggression: 3 }, stance_order: "passive" } }),
    });
    const c = clock();
    const runtime = createAdapterRuntime({ clock: c.now });
    await runtime.dispatch("forever", [{ kind: "player.login", player: kaelen }]);
    c.advance(5_000);
    await runtime.dispatch("forever", [{ kind: "world.snapshot", humans: [human], bots: [kaelen], creatures: [] }]);
    await runtime.settle();
    // ApplyStoredOrCompile: a missing program compiles with no trigger (CompileAndApply(bot, nil)).
    const compiled = calls.find((x) => x.path === "/")!.body;
    expect(compiled).toMatchObject({ level: 21 });
    expect(compiled.trigger).toBeUndefined();
    const insert = sql.find((q) => q.sql.includes("playerbot_v2_personality"))!;
    expect(insert.sql).toContain("characters.playerbot_v2_personality");
    expect(insert.params.slice(0, 4)).toEqual([900, 1, 0, 3]);
    expect(runtime.drain("forever", 10).map((q) => q.action)).toEqual([{ kind: "bot.strategy", bot: 900, stance_order: "passive" }]);
  });

  test("level 5 and the third death recompile", async () => {
    const calls: Calls = [];
    playerbotStub(calls, undefined, { "/strategy-state": () => ({ non_combat_state: "", combat_state: "" }) });
    stubRoute("soulProgram", calls, { "/": (b) => ({ status: "ready", strategy_plan: { non_combat_command: "", combat_command: "" }, echo: b.trigger }) });
    const c = clock();
    const runtime = createAdapterRuntime({ clock: c.now });
    await runtime.dispatch("acore", [{ kind: "player.level", player: { ...kaelen, level: 25 }, old_level: 24 }]);
    c.advance(1_000);
    await snapshot(runtime);
    await runtime.settle();
    for (let i = 0; i < 3; i++) await runtime.dispatch("acore", [{ kind: "player.killed_by_creature", player: kaelen }]);
    c.advance(2_000);
    await snapshot(runtime);
    await runtime.settle();
    expect(calls.filter((x) => x.path === "/").map((x) => x.body.trigger)).toEqual(["leveled_5", "died_3x"]);
  });

  test("idle stall fires after 5 minutes still, then backs off", () => {
    const entry = { intentionalRest: false, idle: null } as never as Parameters<typeof idleStalled>[0];
    const bot = { ...kaelen, hp_pct: 100, mana_pct: 100, in_combat: false, in_group: false, in_lfg: false, in_instance: false, moving: false, role: "unknown" as const };
    expect(idleStalled(entry, bot, 0)).toBe(false);
    expect(idleStalled(entry, bot, 4 * 60_000)).toBe(false);
    expect(idleStalled(entry, bot, 5 * 60_000)).toBe(true);
    expect(idleStalled(entry, bot, 11 * 60_000)).toBe(false);
    expect(idleStalled(entry, { ...bot, x: 200 }, 12 * 60_000)).toBe(false);
  });
});
