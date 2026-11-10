// Port of lua/tests/directed_say_test.lua and lua/tests/whisper_delivery_test.lua
// (decision assertions), plus the bridge's group whisper path and the held-back
// bot /say rewrite.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { ChatEngine, status, stub, type Call } from "./chat-fixtures.ts";
import { offer } from "./chat-runtime.ts";
import { BRIDGE_LINES, classifyWhisperIntent, MAX_CHAT_QUEUED, whisperHint } from "./controllers/bot-chat.ts";
import { featureRoutes } from "./feature-routes.ts";
import { setActivityDescriber } from "./soul-activity.ts";

const original = { ...featureRoutes };
// Each test starts without soul progress's describer (the 3.3.5 fallback) and puts it back.
let restoreDescriber = () => {};
beforeEach(() => {
  restoreDescriber = setActivityDescriber(null);
});
afterEach(() => {
  Object.assign(featureRoutes, original);
  restoreDescriber();
  delete process.env.AI_MMO_SOUL_AUTHORITY_CHAT_GUIDS;
  delete process.env.AI_MMO_SOUL_DUEL_ENABLED;
});
beforeEach(() => {
  delete process.env.AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED;
});

const human = { guid: 42, name: "Human", level: 20, race: 1, class: 1, o: 0, is_bot: false, map: 0, zone: 1, x: 0, y: 0, z: 0, generation: 1, team: 0 };
const bot = { guid: 7, name: "Bot", level: 21, race: 1, class: 1, o: 0, map: 0, zone: 1, x: 3, y: 0, z: 0, is_bot: true, generation: 1, team: 0 };
const other = { ...bot, guid: 8, name: "Other", x: 4 };
const ungrouped = { grouped: false, bot_in_other_group: false, sender_is_leader: false, allow_all_proven: false, in_lfg: false, in_dungeon: false, member_count: 0 };

interface World {
  engine: ChatEngine;
  calls: Call[];
  selected: number;
  near25: boolean;
  group: typeof ungrouped;
  body: { alive: boolean; in_combat: boolean; moving: boolean; in_group: boolean };
  chat: (body: Record<string, unknown>) => unknown | Promise<unknown>;
}

async function world(humans: object[] = [human]): Promise<World> {
  const engine = new ChatEngine("forever");
  const w: World = {
    engine, calls: [], selected: 0, near25: true, group: ungrouped,
    body: { alive: true, in_combat: false, moving: false, in_group: false },
    chat: () => ({ say: "hey there" }),
  };
  stub("playerbot", w.calls, {
    "/lookup": (b) => ({ soul_id: [7, 8].includes(Number(b.character_guid)) ? 70 + Number(b.character_guid) : null }),
    "/chat": (b) => w.chat(b),
    "/whisper-delivery": () => ({ ok: true }),
  });
  stub("soulAuthority", w.calls, {
    "/decide": () => ({ choice: "decline", action: null, say: "maybe later", reason: "r" }),
    "/delivery": () => ({ recorded: true }),
  });
  engine.readers.chat_authority = (_g, params) => ({
    observed_at_ms: 1, enrolled: true, ledger: "l", snapshot: "s", peer_is_bot: false, peer_alive: true, bot_alive: true,
    peer_in_combat: false, bot_in_combat: false, near15: true, near25: w.near25,
    peer_selected_guid: Number(params.peer) === 42 ? w.selected : 0, group: w.group,
  });
  engine.readers.chat_context = () => ({ ready: false, observed_at_ms: 1 });
  engine.readers.chat_audience = () => ({ observed_at_ms: 1, scope: "0:0:0:0:1", can_say: true, in_group: false, attending: false, shares: [42] });
  engine.readers.body = () => ({ observed_at_ms: 1, snapshot: "body", ...w.body });
  engine.responders["bot.group"] = () => ({ ok: true, data: { status: "dispatched" } });
  await engine.send([{ kind: "world.snapshot", humans, bots: [bot, other], creatures: [] }]);
  return w;
}

const chats = (w: World) => w.calls.filter((c) => c.path === "/chat").map((c) => c.body);
const outcomes = (w: World) => w.calls.filter((c) => c.path === "/whisper-delivery").map((c) => c.body.outcome);

function say(w: World, text: string, selected?: number) {
  return w.engine.send([{ kind: "player.chat", player: human, channel: "say", text, ...(selected ? { selected_guid: selected } : {}) }]);
}
function whisper(w: World, text: string, from: object = human, to: object = bot) {
  return w.engine.send([{ kind: "player.chat", player: from, channel: "whisper", text, target: to }]);
}

describe("directed /say (playerbot_bridge.lua HandleHumanSay)", () => {
  test("only the human's selected player within 25 yd answers, never a nearest-bot chorus", async () => {
    const w = await world();
    await say(w, "hey");
    expect(chats(w)).toEqual([]);
    w.selected = 7;
    w.near25 = false; // 26 yd away, or another phase: the native near(25) fails
    await say(w, "hey", 7);
    expect(chats(w)).toEqual([]);
    w.near25 = true;
    w.selected = 8; // the client selection moved on before the engine read it
    await say(w, "hey", 7);
    expect(chats(w)).toEqual([]);
    w.selected = 7;
    await say(w, "hey", 7);
    expect(chats(w)).toHaveLength(1);
    expect(chats(w)[0]).toMatchObject({ channel: "say", player_guid: 42, character_guid: 7, soul_id: 77, original_msg: "hey", context_lines: [] });
    expect(chats(w)[0]!.activity_context).toBeUndefined();
    expect(String(chats(w)[0]!.conversation_id)).toMatch(/^[0-9a-f-]{36}$/);
    expect(w.engine.of("bot.say")).toEqual([{ kind: "bot.say", bot: 7, text: "hey there", selected_by: 42 }]);
  });

  test("an 8 s cooldown per human; a failed selection does not start it", async () => {
    const w = await world();
    w.selected = 7;
    await say(w, "hey", 7);
    await say(w, "rapid repeat", 7);
    expect(chats(w)).toHaveLength(1);
    w.engine.advance(8_000);
    await say(w, "again", 7);
    expect(chats(w)).toHaveLength(2);
    w.engine.advance(8_000);
    w.near25 = false;
    await say(w, "too far", 7);
    w.near25 = true;
    await say(w, "close again", 7);
    expect(chats(w).map((b) => b.original_msg)).toEqual(["hey", "again", "close again"]);
  });

  test("a changed login epoch cancels the response; an empty answer gets the honest fallback", async () => {
    const w = await world();
    w.selected = 7;
    let release!: (v: unknown) => void;
    w.chat = () => new Promise((r) => { release = r; });
    await say(w, "hey", 7);
    await w.engine.send([{ kind: "actor.session", player: { ...human, generation: 2 }, online: true, generation: 2, native_generation: 0, observed_ms: w.engine.now() }]);
    release({ say: "too late" });
    await w.engine.pump();
    expect(w.engine.of("bot.say")).toEqual([]);

    const v = await world();
    v.selected = 7;
    v.chat = () => status(503, { error: "model_empty_response" });
    await say(v, "hey", 7);
    expect(v.engine.of("bot.say").map((a) => a.text)).toEqual([BRIDGE_LINES.missed]);
  });

  test("activity questions report only observable native state", async () => {
    const w = await world();
    w.selected = 7;
    w.body.moving = true;
    await say(w, "what are you doing", 7);
    w.engine.advance(9_000);
    w.body.in_combat = true;
    await say(w, "what are you doing?", 7);
    w.engine.advance(9_000);
    w.body = { alive: true, in_combat: false, moving: false, in_group: false };
    await say(w, "what are you doing right now?", 7);
    w.engine.advance(9_000);
    w.body.alive = false;
    await say(w, "What are you up to", 7);
    expect(w.engine.of("bot.say").map((a) => [a.text, a.selected_by])).toEqual([
      ["I'm moving around. I can't confirm a specific job right now.", 42],
      ["I'm in a fight right now.", 42],
      ["I'm not fighting right now. I can't confirm a specific job.", 42],
      ["I'm dead right now.", 42],
    ]);
    expect(chats(w)).toEqual([]);
    w.body.alive = true;
    await whisper(w, "what are you doing?");
    await whisper(w, "what did I just ask you, and what is your exact current objective in the game?");
    expect(w.engine.of("bot.whisper").map((a) => a.text)).toEqual([
      "I'm not fighting right now. I can't confirm a specific job.",
      "I'm not fighting right now. I can't confirm a specific job.",
    ]);
    expect(outcomes(w)).toEqual(["fallback_accepted", "fallback_accepted"]);
    for (const line of w.engine.lines()) expect(line).not.toMatch(/malt|farming/);
  });

  test("an installed activity describer (F21) answers and grounds the prompt", async () => {
    const restore = setActivityDescriber(async (_ctx, b) => `${b.name} is gathering copper.`);
    const prev = restoreDescriber;
    restoreDescriber = () => { restore(); prev(); };
    const w = await world();
    w.selected = 7;
    await say(w, "what are you doing", 7);
    expect(w.engine.of("bot.say").map((a) => a.text)).toEqual(["Bot is gathering copper."]);
    w.engine.advance(9_000);
    await say(w, "nice day", 7);
    expect(chats(w)[0]).toMatchObject({
      hint: "Bot is gathering copper.", activity_context: "Bot is gathering copper.",
      context_lines: [{ speaker: "Native activity", text: "Bot is gathering copper." }],
    });
  });
});

describe("whispers (playerbot_bridge.lua event 19)", () => {
  test("bot-originated whispers never enter human-to-soul conversation", async () => {
    const w = await world();
    await whisper(w, "normal native bot whisper", other, bot);
    expect(chats(w)).toEqual([]);
    expect(w.engine.actions).toEqual([]);
  });

  test("a reply resolves fresh actors and reports the native outcome", async () => {
    const w = await world();
    w.chat = () => ({ say: "yeah, sounds good" });
    await whisper(w, "hey");
    expect(chats(w)[0]).toMatchObject({ channel: "whisper", soul_id: 77, player_guid: 42, hint: whisperHint("hey", bot) });
    expect(chats(w)[0]!.char_class).toBeUndefined();
    expect(w.engine.of("bot.whisper")).toEqual([{ kind: "bot.whisper", bot: 7, to: 42, text: "yeah, sounds good" }]);
    expect(outcomes(w)).toEqual(["native_accepted"]);
    const id = chats(w)[0]!.conversation_id;
    expect(w.calls.find((c) => c.path === "/whisper-delivery")!.body.correlation_id).toBe(id);
  });

  test("an old session's reply is cancelled; a failed answer delivers the honest fallback", async () => {
    const w = await world();
    let release!: (v: unknown) => void;
    w.chat = () => new Promise((r) => { release = r; });
    await whisper(w, "again");
    await w.engine.send([{ kind: "actor.session", player: human, online: false, generation: 1, native_generation: 0, observed_ms: w.engine.now() }]);
    release({ say: "late" });
    await w.engine.pump();
    expect(w.engine.of("bot.whisper")).toEqual([]);
    expect(outcomes(w)).toEqual(["actor_unavailable"]);

    const v = await world();
    v.chat = () => status(503, {});
    await whisper(v, "timeout");
    expect(v.engine.of("bot.whisper").map((a) => a.text)).toEqual([BRIDGE_LINES.missed]);
    expect(outcomes(v)).toEqual(["fallback_accepted"]);

    const x = await world();
    x.engine.responders["bot.whisper"] = () => ({ ok: false, error: "whisper_ineligible" });
    await whisper(x, "hey");
    expect(outcomes(x)).toEqual(["native_rejected"]);
  });

  test("one active request per conversation, four deep; overflow gets a bounded fallback", async () => {
    const w = await world();
    const releases: Array<() => void> = [];
    w.chat = (b) => new Promise((r) => releases.push(() => r({ say: `re: ${b.original_msg}` })));
    for (let i = 1; i <= 5; i++) await whisper(w, `line ${i}`);
    expect(chats(w)).toHaveLength(1);
    expect(w.engine.of("bot.whisper").map((a) => a.text)).toEqual([BRIDGE_LINES.missed]);
    for (let i = 0; i < 4; i++) {
      releases[i]!();
      await w.engine.pump();
    }
    expect(chats(w).map((b) => b.original_msg)).toEqual(["line 1", "line 2", "line 3", "line 4"]);
    expect(w.engine.of("bot.whisper").map((a) => a.text)).toEqual([
      BRIDGE_LINES.missed, "re: line 1", "re: line 2", "re: line 3", "re: line 4",
    ]);
  });

  test("at most 32 conversations wait across all pairs", async () => {
    const humans = Array.from({ length: 9 }, (_, i) => ({ ...human, guid: 100 + i, name: `H${i}` }));
    const w = await world(humans);
    w.chat = () => new Promise(() => {});
    for (const h of humans) for (let i = 0; i < 4; i++) await whisper(w, `m${i}`, h);
    expect(chats(w)).toHaveLength(8);
    expect(w.engine.of("bot.whisper")).toHaveLength(36 - MAX_CHAT_QUEUED);
  });

  test("a group request is planned, described as pending, and re-planned against fresh state", async () => {
    const w = await world();
    w.chat = () => ({ say: "sure, sending it" });
    let fresh = false;
    w.engine.responders["bot.whisper"] = () => {
      // Membership changes between the reply and the dispatch.
      w.group = { ...ungrouped, grouped: true, member_count: 2 };
      fresh = true;
      return { ok: true };
    };
    await whisper(w, "can you invite me");
    const body = chats(w)[0]!;
    expect(body).toMatchObject({ group_intent: "invite", group_correlation_id: body.conversation_id });
    expect(String(body.hint)).toBe(`${whisperHint("can you invite me", bot)} I will send you a party invitation. Do not claim the action has already succeeded; describe it as pending until the observed-state follow-up.`);
    expect(fresh).toBe(true);
    expect(w.engine.of("bot.group")).toEqual([{
      kind: "bot.group", bot: 7, sender: 42, chat_command: null, completion: "grouped",
      acknowledgement: "We are already in a party together.", correlation_id: body.conversation_id as string,
      timeout_ms: 4000, fanout_limit: 1, follow_after_group: false,
    }]);
  });

  test("an undelivered reply never dispatches the group command; a failed answer falls back to its acknowledgement", async () => {
    const w = await world();
    w.chat = () => status(500, {});
    w.engine.responders["bot.whisper"] = () => ({ ok: false, error: "whisper_ineligible" });
    await whisper(w, "join my group");
    expect(w.engine.of("bot.whisper").map((a) => a.text)).toEqual(["I will join your party if an invite or open party slot is available."]);
    expect(w.engine.of("bot.group")).toEqual([]);
    expect(outcomes(w)).toEqual(["native_rejected"]);
  });

  test("a short consent to an observed group offer becomes the invite request", async () => {
    const w = await world();
    w.engine.runtime.register({
      name: "offer-probe", kinds: ["player.command"],
      handle(ctx) { offer(ctx, bot, [human], "general", () => true); },
    });
    await w.engine.send([{ kind: "player.command", player: human, text: ".probe" }]);
    await whisper(w, "yes!");
    expect(chats(w)[0]).toMatchObject({ original_msg: "yes!", group_intent: "invite" });
    expect(w.engine.of("bot.group")[0]).toMatchObject({ chat_command: "invite" });
    await whisper(w, "yes");
    expect(chats(w)[1]!.group_intent).toBeUndefined();
  });

  test("duel talk goes to the duel flow, not the model", async () => {
    const w = await world();
    await whisper(w, "duel me at the gate");
    expect(chats(w)).toEqual([]);
    expect(w.engine.of("bot.whisper").map((a) => a.text)).toEqual([
      "if you want to challenge me here, use /duel or say 'duel me here'; no new challenge sent",
    ]);
  });

  test("an enrolled bot decides through soul authority and reports the whisper delivery", async () => {
    process.env.AI_MMO_SOUL_AUTHORITY_CHAT_GUIDS = "7";
    const w = await world();
    await whisper(w, "hello");
    expect(chats(w)).toEqual([]);
    expect(w.calls.some((c) => c.path === "/decide")).toBe(true);
    expect(w.engine.of("bot.whisper").map((a) => a.text)).toEqual(["maybe later"]);
    expect(outcomes(w)).toEqual(["native_accepted"]);
  });

  test("party chat is coordination's (F4), not bot chat's", async () => {
    const w = await world();
    await w.engine.send([{ kind: "player.chat", player: human, channel: "party", text: "which way?", members: [7] }]);
    expect(chats(w)).toEqual([]);
    expect(w.engine.actions).toEqual([]);
  });
});

describe("held-back bot /say (3.3.5 adapter bot.chat_out)", () => {
  test("rewritten near a human, released unchanged when nobody is near or unmapped, silent while attending", async () => {
    const w = await world();
    w.chat = () => ({ say: "Lovely weather for murlocs." });
    await w.engine.send([{ kind: "bot.chat_out", bot, channel: "say", text: "hello" }]);
    expect(w.engine.of("bot.say")).toEqual([{ kind: "bot.say", bot: 7, text: "Lovely weather for murlocs." }]);
    expect(chats(w)[0]).toMatchObject({ proactive: true, hint: "You were about to say aloud: hello", original_msg: "", player_guid: 42 });

    await w.engine.send([{ kind: "bot.chat_out", bot: { ...bot, x: 900 }, channel: "say", text: "hi" }]);
    const stranger = { ...bot, guid: 950, name: "Randobot" };
    await w.engine.send([{ kind: "world.snapshot", humans: [human], bots: [bot, other, stranger], creatures: [] }]);
    await w.engine.send([{ kind: "bot.chat_out", bot: stranger, channel: "say", text: "unmapped" }]);
    expect(w.engine.of("bot.say").slice(1).map((a) => a.text)).toEqual(["hi", "unmapped"]);

    w.selected = 7;
    await say(w, "hey", 7); // the directed conversation makes the bot attend for 120 s
    const before = w.engine.of("bot.say").length;
    await w.engine.send([{ kind: "bot.chat_out", bot, channel: "say", text: "canned" }]);
    expect(w.engine.of("bot.say")).toHaveLength(before);
  });
});

describe("feature ownership", () => {
  test("a core that keeps bot chat (3.3.5) gets nothing from this controller", async () => {
    const engine = new ChatEngine("acore", ["presence", "economy"]);
    const calls: Call[] = [];
    stub("playerbot", calls, { "/lookup": () => ({ soul_id: 77 }), "/chat": () => ({ say: "x" }) });
    await engine.send([{ kind: "world.snapshot", humans: [human], bots: [bot], creatures: [] }]);
    await engine.send([
      { kind: "player.chat", player: human, channel: "whisper", text: "hey", target: bot },
      { kind: "player.chat", player: human, channel: "say", text: "hey", selected_guid: 7 },
      { kind: "bot.chat_out", bot, channel: "say", text: "hello" },
      { kind: "duel.event", phase: "requested", challenger: bot, target: human },
    ]);
    expect(calls).toEqual([]);
    expect(engine.actions).toEqual([]);
  });
});

describe("whisper intent", () => {
  test("classifier and prompt match the Lua table", () => {
    expect(classifyWhisperIntent("can you carry me")).toBe("boost_request");
    expect(classifyWhisperIntent("need a rez")).toBe("heal_request");
    expect(classifyWhisperIntent("port to IF?")).toBe("port_request");
    expect(classifyWhisperIntent("WTS ore")).toBe("trade_inquiry");
    expect(classifyWhisperIntent("inv me")).toBe("group_request");
    expect(classifyWhisperIntent("where is the inn?")).toBe("question");
    expect(classifyWhisperIntent("hi")).toBe("smalltalk");
    expect(whisperHint("WTS ore", { ...bot, level: 80 })).toBe("(player wants to trade. respond as a level 80 warrior with what you might sell or want)");
    expect(whisperHint("hi", { ...bot, class: 10 })).toBe("(player whispered you. respond briefly, in character — class adventurer level 21)");
  });
});
