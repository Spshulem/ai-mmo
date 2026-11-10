// Shared building blocks for creature-soul controllers: unit targets, wander
// control, nearest-soul lookup, and two-soul conversation playback.

import { featureRoutes } from "./feature-routes.ts";
import type { CreatureRef, PlayerRef, UnitTarget } from "./protocol.ts";
import { callRoute, type AdapterContext } from "./runtime.ts";
import { distance, worldView } from "./world-state.ts";

export const WANDER_RADIUS = 4;

export function creatureUnit(guid: number): UnitTarget {
  return { type: "creature", guid };
}

export function playerUnit(guid: number): UnitTarget {
  return { type: "player", guid };
}

/** Stop random wandering so a purposeful move is not yanked back to the spawn circle. */
export function clearWander(ctx: AdapterContext, soul: number, delay_ms = 0): void {
  ctx.emit({ kind: "unit.wander", unit: creatureUnit(soul), radius: 0 }, { delay_ms });
}

export function restoreWander(ctx: AdapterContext, soul: number, delay_ms = 0): void {
  ctx.emit({ kind: "unit.wander", unit: creatureUnit(soul), radius: WANDER_RADIUS }, { delay_ms });
}

export function nearestSoul(ctx: AdapterContext, player: PlayerRef, range: number): CreatureRef | null {
  let best: CreatureRef | null = null;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const soul of worldView(ctx).current.creatures) {
    const d = distance(player, soul);
    if (d <= range && d < bestDist) {
      best = soul;
      bestDist = d;
    }
  }
  return best;
}

interface InteractionResponse {
  soul_a?: { id?: number };
  soul_b?: { id?: number };
  line_a?: string;
  line_b?: string;
  lines?: Array<{ soul_id?: number; text?: string }>;
}

const FIRST_REPLY_GAP_MS = 4_000;
const TURN_GAP_MIN_MS = 3_500;
const TURN_GAP_JITTER_MS = 2_500;

/**
 * Ask two souls for a short exchange and play it back as timed unit.say actions.
 * Pairs already talking are skipped; at most `maxInflight` exchanges per core.
 */
export async function playConversation(
  ctx: AdapterContext,
  a: number,
  b: number,
  maxInflight: number,
): Promise<boolean> {
  const inflight = ctx.state("conversation-inflight", () => new Set<string>());
  const key = a < b ? `${a}:${b}` : `${b}:${a}`;
  if (inflight.has(key) || inflight.size >= maxInflight) return false;
  inflight.add(key);
  try {
    const res = await callRoute<InteractionResponse>(featureRoutes.soulInteraction, "/", {
      soul_a_creature_guid: a,
      soul_b_creature_guid: b,
    });
    const body = res.json;
    if (res.status < 200 || res.status >= 300 || !body) return false;

    const turns = (body.lines ?? []).filter((t) => t.text && t.soul_id != null);
    if (turns.length === 0) {
      if (!body.line_a) return false;
      ctx.emit({ kind: "unit.say", unit: creatureUnit(a), text: body.line_a });
      if (body.line_b) {
        ctx.emit({ kind: "unit.say", unit: creatureUnit(b), text: body.line_b }, { delay_ms: FIRST_REPLY_GAP_MS });
      }
      return true;
    }
    const soulA = body.soul_a?.id;
    let delay = 0;
    turns.forEach((turn, i) => {
      if (i > 0) delay += TURN_GAP_MIN_MS + Math.floor(ctx.random() * TURN_GAP_JITTER_MS);
      const speaker = turn.soul_id === soulA ? a : b;
      ctx.emit({ kind: "unit.say", unit: creatureUnit(speaker), text: turn.text! }, { delay_ms: delay });
    });
    return true;
  } finally {
    inflight.delete(key);
  }
}

export function timeOfDay(date = new Date()): "morning" | "afternoon" | "evening" | "night" {
  const h = date.getHours();
  if (h < 5 || h >= 22) return "night";
  if (h < 12) return "morning";
  if (h < 17) return "afternoon";
  return "evening";
}
