// The 3.3.5 realm's AI_MMO.cached_playerbot_soul for the social controllers: a
// synchronous, never-querying answer, where positive mappings are permanent for
// the process. 3.3.5 fills that cache from lookups made elsewhere (login
// programs, chat); here the cache is warmed in the background from snapshots
// (bounded per snapshot) and from every soulForBot answer these controllers see.

import { soulForBot, knownSoulForBot } from "../bot-souls.ts";
import type { AdapterContext } from "../runtime.ts";
import { worldView } from "../world-state.ts";

const WARM_PER_SNAPSHOT = 32;

interface MappedState {
  positive: Map<number, number>;
  cursor: number;
  warmedAt: number;
}

function state(ctx: AdapterContext): MappedState {
  return ctx.state("mapped-souls", () => ({ positive: new Map(), cursor: 0, warmedAt: -1 }));
}

/** Soul id for a bot when it is known to be mapped; never queries. */
export function cachedSoul(ctx: AdapterContext, guid: number): number | null {
  const s = state(ctx);
  const hit = s.positive.get(guid);
  if (hit) return hit;
  const known = knownSoulForBot(ctx, guid);
  if (known) s.positive.set(guid, known);
  return known;
}

/** soulForBot that also remembers a positive answer for cachedSoul. */
export async function lookupSoul(ctx: AdapterContext, guid: number): Promise<number | null> {
  const soulId = await soulForBot(ctx, guid);
  if (soulId) state(ctx).positive.set(guid, soulId);
  return soulId;
}

/** Look up a bounded slice of the latest snapshot's unmapped-or-unknown bots, once per snapshot. */
export function warmMappedSouls(ctx: AdapterContext): void {
  const s = state(ctx);
  const world = worldView(ctx).current;
  if (s.warmedAt === world.at || world.bots.length === 0) return;
  s.warmedAt = world.at;
  let started = 0;
  let scanned = 0;
  for (; scanned < world.bots.length && started < WARM_PER_SNAPSHOT; scanned++) {
    const bot = world.bots[(s.cursor + scanned) % world.bots.length]!;
    if (s.positive.has(bot.guid)) continue;
    started += 1;
    const guid = bot.guid;
    ctx.background("mapped-souls", async (bg) => {
      await lookupSoul(bg, guid);
    });
  }
  s.cursor = (s.cursor + scanned) % world.bots.length;
}
