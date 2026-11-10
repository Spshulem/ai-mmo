// Bots chatting in General and LFG so the world reads as populated. Off unless
// AI_MMO_PLAYERBOT_PUBLIC_CHAT=1. The /playerbot/chat route enforces per-soul,
// per-zone, global, and duplicate limits; a line only counts once the engine
// confirms it reached the channel. AI_MMO_PLAYERBOT_DINGS=1 adds level-up lines.

import { featureRoutes } from "../feature-routes.ts";
import type { PlayerRef } from "../protocol.ts";
import { callRoute, type AdapterContext, type Controller } from "../runtime.ts";
import { soulForBot } from "../bot-souls.ts";
import { worldView } from "../world-state.ts";

export const PUBLIC_CHAT_TICK_MS = 60_000;
export const PUBLIC_CHAT_FIRST_TICK_MS = 12_000;
const MAX_CANDIDATE_LOOKUPS = 16;

export interface PublicChatConfig {
  enabled: boolean;
  overnight: boolean;
  dings: boolean;
}

export function publicChatConfig(env: Record<string, string | undefined> = process.env): PublicChatConfig {
  return {
    enabled: env.AI_MMO_PLAYERBOT_PUBLIC_CHAT === "1",
    overnight: env.AI_MMO_PLAYERBOT_OVERNIGHT_CHAT === "1",
    dings: env.AI_MMO_PLAYERBOT_DINGS === "1",
  };
}

function speak(ctx: AdapterContext, bot: PlayerRef, soulId: number, channel: "general" | "lfg", hint: string, cfg: PublicChatConfig): void {
  const humans = worldView(ctx).current.humans.length;
  ctx.background("public-chat", async (bg) => {
    const res = await callRoute<{ say?: string; delivery_id?: string }>(featureRoutes.playerbot, "/chat", {
      soul_id: soulId,
      character_guid: bot.guid,
      char_name: bot.name,
      char_race: bot.race,
      char_class: Math.min(bot.class, 11),
      char_level: Math.min(Math.max(bot.level, 1), 80),
      channel,
      original_msg: "",
      hint,
      zone_id: bot.zone,
      humans_online: humans,
      overnight_simulation: cfg.overnight,
    });
    const say = res.status >= 200 && res.status < 300 ? res.json?.say : undefined;
    if (!say) return;
    const deliveryId = res.json?.delivery_id;
    bg.emit(
      { kind: "bot.channel", bot: bot.guid, channel, text: say, ...(deliveryId ? { delivery_id: deliveryId } : {}) },
      {
        onResult: async (result) => {
          if (result.ok && deliveryId) {
            await callRoute(featureRoutes.playerbot, "/chat-delivery", { delivery_id: deliveryId });
          }
        },
      },
    );
  });
}

export const publicChatController: Controller<"world.snapshot" | "player.level"> = {
  name: "public-chat",
  feature: "public_chat",
  kinds: ["world.snapshot", "player.level"],
  async handle(ctx, event) {
    const cfg = publicChatConfig();
    if (event.kind === "player.level") {
      const bot = event.player;
      if (!cfg.dings || !bot.is_bot || bot.level <= event.old_level) return;
      const soulId = await soulForBot(ctx, bot.guid);
      if (soulId) speak(ctx, bot, soulId, "general", `Just reached level ${bot.level}.`, cfg);
      return;
    }
    if (!cfg.enabled) return;
    const timer = ctx.state("public-chat-timer", () => ({ next: ctx.now() + PUBLIC_CHAT_FIRST_TICK_MS, count: 0 }));
    if (ctx.now() < timer.next) return;
    timer.next = ctx.now() + PUBLIC_CHAT_TICK_MS;

    const world = worldView(ctx).current;
    if (world.humans.length === 0 && !cfg.overnight) return;
    const pool = world.bots.filter((b) => b.level > 0);
    for (let tries = 0; tries < MAX_CANDIDATE_LOOKUPS && pool.length > 0; tries++) {
      const bot = pool.splice(Math.floor(ctx.random() * pool.length), 1)[0]!;
      const soulId = await soulForBot(ctx, bot.guid);
      if (!soulId) continue;
      timer.count += 1;
      speak(ctx, bot, soulId, timer.count % 3 === 0 ? "lfg" : "general", "", cfg);
      return;
    }
  },
};
