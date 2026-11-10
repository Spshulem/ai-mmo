// Autonomous soul decisions. Every 15 s the souls nearest a human (at most five
// per tick, five in flight, each at most once per 20 s) ask /soul/decide what to
// do next; the chosen intent becomes movement, stance, and speech actions.

import { featureRoutes } from "../feature-routes.ts";
import type { CreatureRef, PlayerRef } from "../protocol.ts";
import { callRoute, type AdapterContext, type Controller } from "../runtime.ts";
import {
  clearWander,
  creatureUnit,
  playConversation,
  playerUnit,
  restoreWander,
  timeOfDay,
  WANDER_RADIUS,
} from "../soul-creatures.ts";
import { distance, within, worldView } from "../world-state.ts";

export const DECIDE_TICK_MS = 15_000;
export const DECIDE_FIRST_TICK_MS = 10_000;
const PER_SOUL_COOLDOWN_MS = 20_000;
const FAILURE_COOLDOWN_MS = 5_000;
const SOUL_DECIDE_RANGE = 50;
const PLAYER_RANGE = 40;
const MAX_DECISIONS_PER_TICK = 5;
const MAX_DECISIONS_INFLIGHT = 5;
const MAX_FOLLOWERS_PER_PLAYER = 2;
const FOLLOW_SLOT_MS = 25_000;
const MAX_CONVERSATIONS_INFLIGHT = 4;

const TRAVEL_LINES: Record<string, readonly string[]> = {
  go_home: ["*off to the house*", "*heading home*", "*back to mind the place*", "*best be home before dark*", "*time I was back*"],
  go_to_work: ["*off to work*", "*back to it*", "*can't sit idle all day*", "*time to earn the day*", "*work calls*"],
  go_to_social: ["*off for a pint*", "*to the inn for a bit*", "*time for a sit-down at the lane*", "*could do with company*", "*to the hearth*"],
};

const APPROACH_PROMPT =
  "(you walked up to them — open with one short in-character line that gives a reason for approaching)";

export interface Decision {
  intent?: string;
  target_creature_guid?: number | null;
  target_player_guid?: number | null;
  target_x?: number | null;
  target_y?: number | null;
  target_z?: number | null;
}

interface DecideState {
  next: Map<number, number>;
  inflight: Set<number>;
  followers: Map<number, Map<number, number>>;
}

function decideState(ctx: AdapterContext): DecideState {
  return ctx.state("decide", () => ({ next: new Map(), inflight: new Set(), followers: new Map() }));
}

function activeFollowers(ctx: AdapterContext, player: number): Map<number, number> {
  const all = decideState(ctx).followers;
  const set = all.get(player) ?? new Map<number, number>();
  const now = ctx.now();
  for (const [soul, expires] of set) if (expires <= now) set.delete(soul);
  all.set(player, set);
  return set;
}

/** Turn a decision into engine actions. Exported for tests. */
export function executeIntent(
  ctx: AdapterContext,
  soul: CreatureRef,
  decision: Decision,
  players: readonly PlayerRef[],
  souls: readonly CreatureRef[],
): void {
  const unit = creatureUnit(soul.guid);
  const intent = decision.intent;
  switch (intent) {
    case "wander":
      restoreWander(ctx, soul.guid);
      ctx.emit({ kind: "unit.move", unit, mode: "random", radius: WANDER_RADIUS });
      return;
    case "rest":
      clearWander(ctx, soul.guid);
      ctx.emit({ kind: "unit.stand", unit, state: "sit" });
      ctx.emit({ kind: "unit.move", unit, mode: "idle" });
      return;
    case "return_home":
      clearWander(ctx, soul.guid);
      ctx.emit({ kind: "unit.stand", unit, state: "stand" });
      ctx.emit({ kind: "unit.move", unit, mode: "home" });
      restoreWander(ctx, soul.guid, 8_000);
      return;
    case "errand": {
      const angle = ctx.random() * 2 * Math.PI;
      const dist = 12 + ctx.random() * 6;
      clearWander(ctx, soul.guid);
      ctx.emit({ kind: "unit.stand", unit, state: "stand" });
      ctx.emit({
        kind: "unit.move",
        unit,
        mode: "point",
        x: soul.x + Math.cos(angle) * dist,
        y: soul.y + Math.sin(angle) * dist,
        z: soul.z,
      });
      restoreWander(ctx, soul.guid, 12_000);
      return;
    }
    case "go_home":
    case "go_to_work":
    case "go_to_social": {
      const { target_x: x, target_y: y, target_z: z } = decision;
      if (x == null || y == null || z == null) return;
      clearWander(ctx, soul.guid);
      ctx.emit({ kind: "unit.stand", unit, state: "stand" });
      ctx.emit({ kind: "unit.move", unit, mode: "point", x, y, z });
      const lines = TRAVEL_LINES[intent]!;
      ctx.emit({ kind: "unit.say", unit, text: lines[Math.floor(ctx.random() * lines.length)]! });
      restoreWander(ctx, soul.guid, 30_000);
      return;
    }
    case "approach_player": {
      const player = players.find((p) => p.guid === decision.target_player_guid);
      if (!player) return;
      const followers = activeFollowers(ctx, player.guid);
      if (followers.size >= MAX_FOLLOWERS_PER_PLAYER) {
        ctx.emit({ kind: "unit.move", unit, mode: "random", radius: WANDER_RADIUS });
        return;
      }
      // Stagger angle and distance per soul so approaching souls do not stack.
      const angle = (((soul.guid * 47) % 360) * Math.PI) / 180;
      const dist = 2.5 + ((soul.guid * 13) % 4) * 0.5;
      clearWander(ctx, soul.guid);
      ctx.emit({ kind: "unit.stand", unit, state: "stand" });
      ctx.emit({ kind: "unit.move", unit, mode: "follow", target: playerUnit(player.guid), dist, angle: angle > Math.PI ? angle - 2 * Math.PI : angle });
      followers.set(soul.guid, ctx.now() + FOLLOW_SLOT_MS);
      const greetDelay = 6_000 + Math.floor(ctx.random() * 6_000);
      ctx.background("approach-greeting", async (bg) => {
        const res = await callRoute<{ say?: string }>(featureRoutes.npcTalk, "/", {
          creature_guid: soul.guid,
          player_guid: player.guid,
          player_name: player.name,
          player_message: APPROACH_PROMPT,
        });
        if (res.status >= 200 && res.status < 300 && res.json?.say) {
          bg.emit({ kind: "unit.say", unit, text: res.json.say }, { delay_ms: greetDelay });
        }
      });
      restoreWander(ctx, soul.guid, FOLLOW_SLOT_MS);
      return;
    }
    case "walk_to_soul": {
      const target = souls.find((s) => s.guid === decision.target_creature_guid);
      if (!target) return;
      clearWander(ctx, soul.guid);
      ctx.emit({ kind: "unit.stand", unit, state: "stand" });
      ctx.emit({ kind: "unit.move", unit, mode: "follow", target: creatureUnit(target.guid), dist: 2.5, angle: 0 });
      restoreWander(ctx, soul.guid, 20_000);
      return;
    }
    case "start_conversation": {
      const target = souls.find((s) => s.guid === decision.target_creature_guid);
      if (!target) return;
      ctx.background("soul-conversation", async (bg) => {
        await playConversation(bg, soul.guid, target.guid, MAX_CONVERSATIONS_INFLIGHT);
      });
      return;
    }
    default:
      return;
  }
}

export const decideController: Controller<"world.snapshot"> = {
  name: "decide",
  feature: "decide",
  kinds: ["world.snapshot"],
  handle(ctx) {
    const timer = ctx.state("decide-timer", () => ({ next: ctx.now() + DECIDE_FIRST_TICK_MS }));
    if (ctx.now() < timer.next) return;
    timer.next = ctx.now() + DECIDE_TICK_MS;

    const world = worldView(ctx).current;
    if (world.humans.length === 0 || world.creatures.length === 0) return;
    const state = decideState(ctx);
    const now = ctx.now();
    const nearestHuman = (c: CreatureRef) => Math.min(...world.humans.map((h) => distance(h, c)));

    const candidates = world.creatures
      .filter((c) => (state.next.get(c.guid) ?? 0) <= now && !state.inflight.has(c.guid))
      .map((c) => ({ c, d: nearestHuman(c) }))
      .sort((a, b) => a.d - b.d);

    let admitted = 0;
    for (const { c: soul } of candidates) {
      if (admitted >= MAX_DECISIONS_PER_TICK || state.inflight.size >= MAX_DECISIONS_INFLIGHT) break;
      admitted += 1;
      state.next.set(soul.guid, now + PER_SOUL_COOLDOWN_MS);
      state.inflight.add(soul.guid);

      const neighbors = within(soul, world.creatures, SOUL_DECIDE_RANGE).filter((n) => n.guid !== soul.guid);
      const players = within(soul, world.humans, PLAYER_RANGE);
      const body = {
        creature_guid: soul.guid,
        nearby: neighbors.slice(0, 20).map((n) => ({
          creature_guid: n.guid,
          soul_id: 0,
          name: n.name || "?",
          distance: distance(soul, n),
        })),
        players: players.slice(0, 8).map((p) => ({ player_guid: p.guid, name: p.name, distance: distance(soul, p) })),
        current_x: soul.x,
        current_y: soul.y,
        time_of_day: timeOfDay(),
      };
      ctx.background("soul-decide", async (bg) => {
        try {
          const res = await callRoute<Decision>(featureRoutes.soulDecide, "/", body);
          if (res.status < 200 || res.status >= 300 || !res.json?.intent) {
            state.next.set(soul.guid, bg.now() + FAILURE_COOLDOWN_MS);
            return;
          }
          executeIntent(bg, soul, res.json, players, neighbors);
        } finally {
          state.inflight.delete(soul.guid);
        }
      });
    }
  },
};
