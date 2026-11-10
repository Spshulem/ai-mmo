// Proactive mapped-soul social contact (port of lua/scripts/bot_social.lua, 3.3.5
// LIVE). A global tick (first at 12 s, then every 45 s) shuffles the online bots
// and gives the first one off its 4-minute cooldown with a human near it (same
// chat scope, 60 yd) one social action that fits its state:
//
//   ask_heal / ask_drink / small_talk  a model-composed whisper (/playerbot/chat)
//   invite_group                       the fixed whisper "want to group for quests?",
//                                      then a whisper group offer if it was delivered
//
// Candidate discovery reads the latest world.snapshot. Group membership, which
// 3.3.5 read live (bot:GetGroup()), comes from the engine's chat_audience reader on
// the bot at decision time; the human's comes from the snapshot (humans carry
// in_group). Every async hop re-resolves both actors and re-checks near().

import { featureRoutes } from "../feature-routes.ts";
import { capture, near, offer, resolve, type ActorRef } from "../chat-runtime.ts";
import { acked, generationOf } from "../chat-observe.ts";
import type { BotState, PlayerRef } from "../protocol.ts";
import { callRoute, type AdapterContext, type Controller } from "../runtime.ts";
import { currentBoot, observe } from "../v2.ts";
import { worldView } from "../world-state.ts";
import { cachedSoul, lookupSoul, warmMappedSouls } from "./mapped-souls.ts";

export const SOCIAL_TICK_MS = 45_000;
export const SOCIAL_FIRST_TICK_MS = 12_000;
export const SOCIAL_RANGE = 60;
export const PER_BOT_COOLDOWN_MS = 240_000;
export const INVITE_LINE = "want to group for quests?";

// paladin, priest, shaman, mage, warlock, druid (bot_social.lua ClassName set)
const CASTERS = new Set([2, 5, 7, 8, 9, 11]);

export const SCENARIO_PROMPT = {
  ask_heal: "(your HP is low, you're asking the player nearby for a heal in a quick whisper)",
  ask_drink: "(your mana is low, you're asking nearby player to wait while you drink)",
  invite_group: "(you'd like to group up with the player nearby for some quests/leveling)",
  small_talk: "You see this player nearby. Make a short casual game comment; do not invent a meeting, item, quest or promise.",
} as const;
export type Scenario = keyof typeof SCENARIO_PROMPT;

export interface GroupState {
  bot_in_group: boolean;
  human_in_group: boolean;
}

/** bot_social.lua PickAction: weighted by state; small_talk is always a candidate. */
export function pickScenario(bot: BotState, human: PlayerRef, groups: GroupState, roll: number): Scenario {
  const humanLevel = human.level ?? 0;
  const levelDiff = Math.abs((bot.level || 1) - humanLevel);
  const candidates: Array<[number, Scenario]> = [];
  if (bot.hp_pct < 40) candidates.push([8, "ask_heal"]);
  if (bot.mana_pct < 25 && CASTERS.has(bot.class)) candidates.push([5, "ask_drink"]);
  if (levelDiff <= 4 && humanLevel > 0 && !groups.bot_in_group && !groups.human_in_group) {
    candidates.push([7, "invite_group"]);
  }
  candidates.push([4, "small_talk"]);
  const total = candidates.reduce((sum, [w]) => sum + w, 0);
  const r = roll * total;
  let sum = 0;
  for (const [weight, scenario] of candidates) {
    sum += weight;
    if (r <= sum) return scenario;
  }
  return candidates.at(-1)![1];
}

/**
 * CreateLuaEvent(fn, every, 0) plus CreateLuaEvent(fn, first, 1), both from
 * load: true at `first` and at every multiple of `every` since the first check.
 */
export function luaTimerDue(ctx: AdapterContext, key: string, firstMs: number, everyMs: number): boolean {
  const now = ctx.now();
  const t = ctx.state(key, () => ({ firstAt: now + firstMs, firstDone: false, nextAt: now + everyMs }));
  let fire = false;
  if (!t.firstDone && now >= t.firstAt) {
    t.firstDone = true;
    fire = true;
  }
  if (now >= t.nextAt) {
    while (t.nextAt <= now) t.nextAt += everyMs;
    fire = true;
  }
  return fire;
}

interface SocialState {
  cooldown: Map<number, number>;
  inflight: Set<number>;
}

function socialState(ctx: AdapterContext): SocialState {
  return ctx.state("social", () => ({ cooldown: new Map(), inflight: new Set() }));
}

/** chat_audience on the bot: its live group membership, or null when it cannot be read. */
async function botInGroup(ctx: AdapterContext, bot: PlayerRef): Promise<boolean | null> {
  try {
    const data = await observe(ctx, bot.guid, generationOf(ctx, bot), ["chat_audience"], { peers: [] });
    const audience = data.chat_audience;
    return audience && typeof audience.in_group === "boolean" ? audience.in_group : null;
  } catch {
    return null;
  }
}

function humanInGroup(ctx: AdapterContext, human: PlayerRef): boolean {
  const seen = worldView(ctx).current.humans.find((h) => h.guid === human.guid);
  return seen?.in_group === true;
}

/** bot_social.lua FireAction, from background work. */
async function fire(ctx: AdapterContext, botRef: ActorRef, humanRef: ActorRef, scenario: Scenario): Promise<void> {
  const bot = resolve(ctx, botRef);
  const human = resolve(ctx, humanRef);
  if (!bot || !human) return;
  if (scenario === "invite_group") {
    // The bot's group was read live just before PickAction (the Lua fired in the same tick).
    if (!cachedSoul(ctx, bot.guid) || !near(bot, human, SOCIAL_RANGE) || humanInGroup(ctx, human)) return;
    const result = await acked(ctx, { kind: "bot.whisper", bot: bot.guid, to: human.guid, text: INVITE_LINE });
    if (result?.ok === true) {
      const liveBot = resolve(ctx, botRef);
      const liveHuman = resolve(ctx, humanRef);
      if (liveBot && liveHuman) offer(ctx, liveBot, [liveHuman], "whisper");
    }
    return;
  }
  const s = socialState(ctx);
  if (s.inflight.has(bot.guid)) return;
  s.inflight.add(bot.guid);
  const body = {
    character_guid: bot.guid,
    char_name: bot.name,
    char_race: bot.race,
    char_class: bot.class,
    char_level: bot.level,
    player_guid: human.guid,
    player_name: human.name,
    original_msg: "",
    hint: SCENARIO_PROMPT[scenario],
    proactive: true,
    channel: "whisper",
  };
  let say: string | undefined;
  try {
    const soulId = await lookupSoul(ctx, bot.guid);
    if (!soulId) return;
    const res = await callRoute<{ say?: string }>(featureRoutes.playerbot, "/chat", { ...body, soul_id: soulId });
    if (res.status < 200 || res.status >= 300 || !res.json) return;
    say = typeof res.json.say === "string" ? res.json.say : undefined;
  } finally {
    s.inflight.delete(botRef.guid);
  }
  if (!say) return;
  const liveBot = resolve(ctx, botRef);
  const liveHuman = resolve(ctx, humanRef);
  if (!liveBot || !liveHuman || !near(liveBot, liveHuman, SOCIAL_RANGE)) return;
  const sent = await acked(ctx, { kind: "bot.whisper", bot: liveBot.guid, to: liveHuman.guid, text: say });
  if (sent?.ok !== true) {
    console.log(`[ai-mmo] proactive whisper delivery failed bot=${botRef.name} target=${humanRef.name}`);
  }
}

function shuffled<T>(ctx: AdapterContext, items: readonly T[]): T[] {
  const out = [...items];
  // Lua's Fisher-Yates: j = math.random(i) over 1..i.
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(ctx.random() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

/** bot_social.lua SocialTick. Returns the bot that got an action, for tests. */
export function socialTick(ctx: AdapterContext): number | null {
  const world = worldView(ctx).current;
  const humans = world.humans.filter((h) => (h.level ?? 0) > 0);
  const bots = world.bots.filter((b) => (b.level ?? 0) > 0);
  if (humans.length === 0 || bots.length === 0) return null;
  const s = socialState(ctx);
  const now = ctx.now();
  for (const bot of shuffled(ctx, bots)) {
    if ((s.cooldown.get(bot.guid) ?? 0) > now) continue;
    let nearest: PlayerRef | null = null;
    let nearestDist = Number.POSITIVE_INFINITY;
    for (const h of humans) {
      if (!near(bot, h, SOCIAL_RANGE)) continue;
      const d = Math.hypot(bot.x - h.x, bot.y - h.y, bot.z - h.z);
      if (d < nearestDist) {
        nearest = h;
        nearestDist = d;
      }
    }
    if (!nearest) continue;
    // PickAction always yields a scenario (small_talk), so the bot is committed here.
    s.cooldown.set(bot.guid, now + PER_BOT_COOLDOWN_MS);
    const botRef = capture(bot);
    const humanRef = capture(nearest);
    const human = nearest;
    ctx.background("bot-social", async (bg) => {
      const inGroup = await botInGroup(bg, bot);
      if (inGroup === null) return;
      const scenario = pickScenario(bot, human, { bot_in_group: inGroup, human_in_group: humanInGroup(bg, human) }, bg.random());
      await fire(bg, botRef, humanRef, scenario);
    });
    return bot.guid;
  }
  return null;
}

export const socialController: Controller<"world.snapshot"> = {
  name: "social",
  feature: "social",
  kinds: ["world.snapshot"],
  handle(ctx) {
    // The chat readers this needs exist only on a protocol v2 engine.
    if (!currentBoot(ctx)) return;
    warmMappedSouls(ctx);
    if (!luaTimerDue(ctx, "social-timer", SOCIAL_FIRST_TICK_MS, SOCIAL_TICK_MS)) return;
    socialTick(ctx);
  },
};
