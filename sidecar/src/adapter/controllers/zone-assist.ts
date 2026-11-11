// Pull level-appropriate soul bots to humans (lua/scripts/bot_zone_assist.lua on
// the 3.3.5 realm). Every 3 min (and once 30 s after engine start), for each
// online human: count the soul-mapped bots on the human's map within 200 yd
// (GetDistance: 3D distance less both bodies' combat reach); while fewer than 8,
// teleport soul bots within 5 levels that are not already near (another map or
// farther than 200 yd) to the human's position with +-15 yd of x/y jitter, in
// world order, until the shortfall is covered. A teleport counts toward the
// shortfall whether or not the engine carries it out (the Lua's pcall).
//
// Forever adds one rule the 3.3.5 realm has no counterpart for: the engine refuses
// to move a body whose PlayerbotV2 soul lease slot another holder owns.
//
// 3.3.5 keeps the script, which is off (AI_MMO.ENABLE_LEGACY_PLAYERBOT_ZONE_ASSIST
// = false in 00_bootstrap.lua) and never hands `zone_assist` to the adapter. On
// Forever the controller is off unless AI_MMO_LEGACY_PLAYERBOT_ZONE_ASSIST=1.

import { soulForBot } from "../bot-souls.ts";
import { bootTimersHello, dueRuns } from "../boot-timers.ts";
import type { ActionBody, BotState, PlayerRef } from "../protocol.ts";
import type { AdapterContext, Controller } from "../runtime.ts";

export const TARGET_NEARBY = 8;
export const NEARBY_RANGE = 200;
export const LEVEL_BAND = 5;
export const TICK_MS = 180_000;
export const FIRST_TICK_MS = 30_000;
export const JITTER = 30;
// Player::GetCombatReach default (DEFAULT_PLAYER_COMBAT_REACH) when a core does not report it.
const DEFAULT_COMBAT_REACH = 1.5;
const LOOKUP_CONCURRENCY = 16;
const TIMERS = "zone-assist";

export function zoneAssistEnabled(source: Record<string, string | undefined> = process.env): boolean {
  return source.AI_MMO_LEGACY_PLAYERBOT_ZONE_ASSIST === "1";
}

type Body = Pick<PlayerRef, "guid" | "level" | "map" | "x" | "y" | "z"> & { combat_reach?: number };

/** WorldObject::GetDistance: exact 3D distance less both combat reaches, never below 0 (map ids only, as the Lua). */
export function gameDistance(a: Body, b: Body): number {
  const d = Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
    - (a.combat_reach ?? DEFAULT_COMBAT_REACH) - (b.combat_reach ?? DEFAULT_COMBAT_REACH);
  return d > 0 ? d : 0;
}

/** One ZoneAssistTick over the humans and the soul-mapped bots (both in world order). */
export function planZoneAssist(
  humans: readonly Body[],
  bots: readonly Body[],
  random: () => number,
): Array<Extract<ActionBody, { kind: "bot.teleport" }>> {
  const out: Array<Extract<ActionBody, { kind: "bot.teleport" }>> = [];
  const live = humans.filter((h) => h.level > 0);
  const souls = bots.filter((b) => b.level > 0);
  if (live.length === 0 || souls.length === 0) return out;
  for (const human of live) {
    let nearby = 0;
    for (const b of souls) {
      if (b.map === human.map && gameDistance(human, b) <= NEARBY_RANGE) nearby += 1;
    }
    if (nearby >= TARGET_NEARBY) continue;
    const needed = TARGET_NEARBY - nearby;
    let pulled = 0;
    for (const b of souls) {
      if (pulled >= needed) break;
      if (Math.abs(b.level - human.level) <= LEVEL_BAND &&
          (b.map !== human.map || gameDistance(human, b) > NEARBY_RANGE)) {
        const dx = (random() - 0.5) * JITTER;
        const dy = (random() - 0.5) * JITTER;
        out.push({ kind: "bot.teleport", bot: b.guid, near: human.guid, dx, dy });
        pulled += 1;
      }
    }
  }
  return out;
}

/** AI_MMO.is_soul_playerbot for each bot, in order, with bounded concurrent lookups. */
async function soulBots(ctx: AdapterContext, bots: readonly BotState[]): Promise<BotState[]> {
  const mapped = new Array<boolean>(bots.length).fill(false);
  let next = 0;
  const worker = async () => {
    while (next < bots.length) {
      const i = next++;
      try {
        mapped[i] = (await soulForBot(ctx, bots[i]!.guid)) !== null;
      } catch {
        mapped[i] = false; // a failed lookup answers nil, as find_playerbot_soul
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(LOOKUP_CONCURRENCY, bots.length) }, worker));
  return bots.filter((_, i) => mapped[i]);
}

export const zoneAssistController: Controller<"adapter.hello" | "world.snapshot"> = {
  name: "zone-assist",
  feature: "zone_assist",
  kinds: ["adapter.hello", "world.snapshot"],
  handle(ctx, event) {
    if (event.kind === "adapter.hello") {
      bootTimersHello(ctx, TIMERS, event.boot_id);
      return;
    }
    if (!zoneAssistEnabled()) return;
    const first = dueRuns(ctx, TIMERS, "first", FIRST_TICK_MS, 1);
    const repeat = dueRuns(ctx, TIMERS, "tick", TICK_MS, 0);
    if (first + repeat === 0) return;
    const humans = event.humans.filter((h) => h.level > 0);
    if (humans.length === 0 || event.bots.length === 0) return;
    const bots = event.bots;
    ctx.background("zone-assist", async (bg) => {
      const souls = await soulBots(bg, bots);
      for (const action of planZoneAssist(humans, souls, () => bg.random())) bg.emit(action);
    });
  },
};
