// Proactive bot social contact: every 45 s at most one mapped bot near a human
// (60 yd, same map, not on its 4-minute cooldown) whispers them about something
// that fits its state — low health, a free portal, grouping up, and so on.

import { featureRoutes } from "../feature-routes.ts";
import type { BotState, PlayerRef } from "../protocol.ts";
import { callRoute, type AdapterContext, type Controller } from "../runtime.ts";
import { soulForBot } from "../bot-souls.ts";
import { distance, worldView } from "../world-state.ts";

export const SOCIAL_TICK_MS = 45_000;
export const SOCIAL_FIRST_TICK_MS = 12_000;
const SOCIAL_RANGE = 60;
const PER_BOT_COOLDOWN_MS = 240_000;

const CASTERS = new Set([2, 5, 7, 8, 9, 11]); // paladin, priest, shaman, mage, warlock, druid
const PORTERS = new Set([8, 9]); // mage, warlock

export const SCENARIO_PROMPT = {
  ask_heal: "(your HP is low, you're asking the player nearby for a heal in a quick whisper)",
  ask_drink: "(your mana is low, you're asking nearby player to wait while you drink)",
  offer_port: "(you're high-level and offering the lower-level player nearby a free portal/teleport)",
  invite_group: "(you'd like to group up with the player nearby for some quests/leveling)",
  share_quest: "(you're working a quest, want to invite the nearby player to share it)",
  offer_loot: "(you have spare gear/items and want to offer some to the nearby player)",
  small_talk: "(you just walked up near the player and want to say hello with a brief in-character line)",
  lfg_dungeon: "(you're looking for a group for a level-appropriate dungeon, asking nearby player)",
} as const;
export type Scenario = keyof typeof SCENARIO_PROMPT;

export function pickScenario(bot: BotState, human: PlayerRef, roll: number): Scenario {
  const levelDiff = Math.abs(bot.level - human.level);
  const candidates: Array<[number, Scenario]> = [];
  if (bot.hp_pct < 40) candidates.push([8, "ask_heal"]);
  if (bot.mana_pct < 25 && CASTERS.has(bot.class)) candidates.push([5, "ask_drink"]);
  if (bot.level >= 60 && PORTERS.has(bot.class) && human.level < bot.level - 20) candidates.push([6, "offer_port"]);
  if (levelDiff <= 4 && human.level > 0) candidates.push([7, "invite_group"]);
  if (levelDiff <= 3 && human.level > 0) candidates.push([5, "share_quest"]);
  candidates.push([3, "offer_loot"], [4, "small_talk"]);
  if (bot.level >= 15 && bot.level <= 70 && !bot.in_group) candidates.push([4, "lfg_dungeon"]);
  const total = candidates.reduce((sum, [w]) => sum + w, 0);
  let r = roll * total;
  for (const [weight, scenario] of candidates) {
    r -= weight;
    if (r <= 0) return scenario;
  }
  return candidates.at(-1)![1];
}

function shuffled<T>(ctx: AdapterContext, items: readonly T[]): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(ctx.random() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

export const socialController: Controller<"world.snapshot"> = {
  name: "social",
  feature: "social",
  kinds: ["world.snapshot"],
  async handle(ctx) {
    const timer = ctx.state("social-timer", () => ({ next: ctx.now() + SOCIAL_FIRST_TICK_MS }));
    if (ctx.now() < timer.next) return;
    timer.next = ctx.now() + SOCIAL_TICK_MS;

    const world = worldView(ctx).current;
    if (world.humans.length === 0) return;
    const cooldowns = ctx.state("social-cooldown", () => new Map<number, number>());
    const now = ctx.now();
    for (const bot of shuffled(ctx, world.bots)) {
      if ((cooldowns.get(bot.guid) ?? 0) > now) continue;
      const human = world.humans
        .map((h) => ({ h, d: distance(bot, h) }))
        .filter(({ d }) => d <= SOCIAL_RANGE)
        .sort((a, b) => a.d - b.d)[0]?.h;
      if (!human) continue;
      const soulId = await soulForBot(ctx, bot.guid);
      if (!soulId) continue;
      const scenario = pickScenario(bot, human, ctx.random());
      cooldowns.set(bot.guid, now + PER_BOT_COOLDOWN_MS);
      ctx.background("bot-social", async (bg) => {
        const res = await callRoute<{ say?: string }>(featureRoutes.playerbot, "/chat", {
          soul_id: soulId,
          character_guid: bot.guid,
          char_name: bot.name,
          char_race: bot.race,
          char_class: Math.min(bot.class, 11),
          char_level: Math.min(Math.max(bot.level, 1), 80),
          player_guid: human.guid,
          player_name: human.name,
          original_msg: "",
          hint: SCENARIO_PROMPT[scenario],
          proactive: true,
          channel: "whisper",
        });
        if (res.status >= 200 && res.status < 300 && res.json?.say) {
          bg.emit({ kind: "bot.whisper", bot: bot.guid, to: human.guid, text: res.json.say });
        }
      });
      return;
    }
  },
};
