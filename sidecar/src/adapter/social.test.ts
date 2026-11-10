// bot_social.lua (3.3.5 LIVE) behavior of the social adapter controller.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type mysql from "mysql2/promise";
import { setPoolForTests } from "../db.ts";
import { accept } from "./chat-runtime.ts";
import { INVITE_LINE, pickScenario, SCENARIO_PROMPT, SOCIAL_TICK_MS } from "./controllers/social.ts";
import { featureRoutes } from "./feature-routes.ts";
import type { BotState } from "./protocol.ts";
import { deferred, SocialEngine } from "./social-test-engine.ts";

const original = { ...featureRoutes };
beforeEach(() => {
  setPoolForTests({ async execute() { return [[], []]; } } as unknown as mysql.Pool);
});
afterEach(() => {
  Object.assign(featureRoutes, original);
  setPoolForTests(null);
});

const base = { race: 1, map: 0, zone: 12, z: 0, team: 0, instance: 0, phase: 1 };
const human = { ...base, guid: 7, name: "Blah", level: 20, class: 1, x: 100, y: 100 };
const kaelen = { ...base, guid: 900, name: "Kaelen", level: 21, class: 8, x: 105, y: 100, is_bot: true };
const stranger = { ...kaelen, guid: 950, name: "Randobot" };
const state = (b: object): BotState => ({
  hp_pct: 100, mana_pct: 100, in_combat: false, in_group: false, in_lfg: false, in_instance: false,
  moving: false, role: "unknown", o: 0, ...b,
} as BotState);

async function setup(opts: { grouped?: Set<number>; mapped?: Set<number> } = {}) {
  const engine = new SocialEngine(["social"]);
  const grouped = opts.grouped ?? new Set<number>();
  const mapped = opts.mapped ?? new Set([900]);
  const chat: Array<{ body: Record<string, unknown>; reply: (say: string | null) => void }> = [];
  engine.routes["/lookup"] = (b) => ({ json: { soul_id: mapped.has(Number(b.character_guid)) ? 40 : null } });
  engine.routes["/chat"] = async (body) => {
    const d = deferred<{ status?: number; json: unknown }>();
    chat.push({ body, reply: (say) => d.resolve(say === null ? { status: 503, json: {} } : { json: { say } }) });
    return d.promise;
  };
  engine.readers.chat_audience = (guid) => ({
    observed_at_ms: engine.now(), scope: "0:0:0:1:12", can_say: true, in_group: grouped.has(guid), attending: false, shares: [],
  });
  await engine.hello();
  return { engine, chat, grouped };
}

describe("social (bot_social.lua)", () => {
  test("PickAction: the LIVE scenario set, weighted by state and group membership", () => {
    const bot = state(kaelen);
    const free = { bot_in_group: false, human_in_group: false };
    expect(pickScenario(state({ ...kaelen, hp_pct: 10 }), human as never, free, 0)).toBe("ask_heal");
    expect(pickScenario(state({ ...kaelen, mana_pct: 10 }), human as never, free, 0)).toBe("ask_drink");
    expect(pickScenario(state({ ...kaelen, class: 1, mana_pct: 10 }), human as never, free, 0)).toBe("invite_group");
    expect(pickScenario(bot, human as never, free, 0)).toBe("invite_group");
    expect(pickScenario(bot, human as never, free, 0.99)).toBe("small_talk");
    expect(pickScenario(bot, human as never, { ...free, bot_in_group: true }, 0)).toBe("small_talk");
    expect(pickScenario(bot, human as never, { ...free, human_in_group: true }, 0)).toBe("small_talk");
    expect(pickScenario(bot, { ...human, level: 30 } as never, free, 0)).toBe("small_talk");
    // 8 + 5 + 7 + 4: the roll walks the weights in order.
    const low = state({ ...kaelen, hp_pct: 10, mana_pct: 10 });
    expect(pickScenario(low, human as never, free, 7.9 / 24)).toBe("ask_heal");
    expect(pickScenario(low, human as never, free, 12.9 / 24)).toBe("ask_drink");
    expect(pickScenario(low, human as never, free, 19.9 / 24)).toBe("invite_group");
    expect(pickScenario(low, human as never, free, 20.1 / 24)).toBe("small_talk");
    expect(Object.keys(SCENARIO_PROMPT).sort()).toEqual(["ask_drink", "ask_heal", "invite_group", "small_talk"]);
  });

  test("invite_group is the fixed whisper, and a delivered one leaves a whisper group offer", async () => {
    const { engine, chat } = await setup();
    await engine.snapshot([human], [stranger, kaelen]);
    engine.advance(11_000);
    await engine.snapshot([human], [stranger, kaelen]);
    expect(engine.of("bot.whisper")).toHaveLength(0);
    engine.advance(1_000);
    await engine.snapshot([human], [stranger, kaelen]);
    expect(engine.of("bot.whisper")).toEqual([{ kind: "bot.whisper", bot: 900, to: 7, text: INVITE_LINE }]);
    expect(chat).toHaveLength(0); // no model call for the invite
    const ctx = await engine.ctx();
    expect(accept(ctx, human as never, kaelen as never, "im down", { human_in_group: false, bot_in_group: false })).toBe("invite me");
  });

  test("an undelivered invite leaves no offer", async () => {
    const { engine } = await setup();
    engine.responders["bot.whisper"] = () => ({ ok: false, error: "whisper_ineligible" });
    await engine.snapshot([human], [kaelen]);
    engine.advance(12_000);
    await engine.snapshot([human], [kaelen]);
    expect(engine.of("bot.whisper")).toHaveLength(1);
    const ctx = await engine.ctx();
    expect(accept(ctx, human as never, kaelen as never, "yes", { human_in_group: false, bot_in_group: false })).toBeNull();
  });

  test("a grouped bot (live chat_audience) gets small_talk through the model, re-checked near before the whisper", async () => {
    const { engine, chat } = await setup({ grouped: new Set([900]) });
    await engine.snapshot([human], [kaelen]);
    engine.advance(12_000);
    await engine.snapshot([human], [kaelen]);
    expect(chat).toHaveLength(1);
    expect(chat[0]!.body).toMatchObject({
      soul_id: 40, character_guid: 900, char_name: "Kaelen", char_class: 8, char_level: 21, player_guid: 7,
      player_name: "Blah", original_msg: "", hint: SCENARIO_PROMPT.small_talk, proactive: true, channel: "whisper",
    });
    chat[0]!.reply("hey, nice weather");
    await engine.pump();
    expect(engine.of("bot.whisper")).toEqual([{ kind: "bot.whisper", bot: 900, to: 7, text: "hey, nice weather" }]);
  });

  test("the whisper is dropped when the human left 60 yd or the bot relogged meanwhile", async () => {
    const { engine, chat } = await setup({ grouped: new Set([900]) });
    await engine.snapshot([human], [kaelen]);
    engine.advance(12_000);
    await engine.snapshot([human], [kaelen]);
    await engine.snapshot([{ ...human, x: 300 }], [kaelen]);
    chat[0]!.reply("hey");
    await engine.pump();
    expect(engine.of("bot.whisper")).toHaveLength(0);

    const again = await setup({ grouped: new Set([900]) });
    await again.engine.snapshot([human], [kaelen]);
    again.engine.advance(12_000);
    await again.engine.snapshot([human], [kaelen]);
    await again.engine.snapshot([human], [{ ...kaelen, generation: 1 }]);
    again.chat[0]!.reply("hey");
    await again.engine.pump();
    expect(again.engine.of("bot.whisper")).toHaveLength(0);
  });

  test("one action per tick, 240 s per bot, 45 s ticks; only a human in the same scope within 60 yd", async () => {
    const { engine, chat } = await setup({ grouped: new Set([900, 950]), mapped: new Set([900, 950]) });
    const far = { ...stranger, x: 170 };
    const otherZone = { ...kaelen, guid: 960, zone: 13 };
    await engine.snapshot([human], [kaelen, far, otherZone]);
    engine.advance(12_000);
    await engine.snapshot([human], [kaelen, far, otherZone]);
    expect(chat.map((c) => c.body.character_guid)).toEqual([900]);
    chat[0]!.reply(null);
    await engine.pump();
    // The repeating timer counts from load: 45 s, not 12 + 45 s.
    engine.advance(SOCIAL_TICK_MS - 12_000);
    await engine.snapshot([human], [kaelen, { ...far, x: 150 }, otherZone]);
    expect(chat.map((c) => c.body.character_guid)).toEqual([900, 950]);
    chat[1]!.reply(null);
    await engine.pump();
    engine.advance(SOCIAL_TICK_MS);
    await engine.snapshot([human], [kaelen, { ...far, x: 150 }, otherZone]);
    expect(chat).toHaveLength(2); // both on cooldown; the other-zone bot is never near
    engine.advance(4 * SOCIAL_TICK_MS);
    await engine.snapshot([human], [kaelen, { ...far, x: 150 }, otherZone]);
    expect(chat).toHaveLength(3);
  });

  test("an unmapped bot makes no model call", async () => {
    const { engine, chat } = await setup({ grouped: new Set([950]), mapped: new Set() });
    await engine.snapshot([human], [stranger]);
    engine.advance(12_000);
    await engine.snapshot([human], [stranger]);
    expect(chat).toHaveLength(0);
    expect(engine.routeCalls("/lookup").length).toBeGreaterThan(0);
  });
});
