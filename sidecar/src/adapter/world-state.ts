// Latest world.snapshot per core, plus geometry helpers. Controllers read this to
// find who is near whom without asking the engine again.

import type { AdapterContext } from "./runtime.ts";
import type { BotState, CreatureRef, PlayerRef } from "./protocol.ts";

export interface WorldView {
  at: number;
  humans: Array<PlayerRef & { in_group?: boolean }>;
  bots: BotState[];
  creatures: CreatureRef[];
}

const EMPTY: WorldView = { at: 0, humans: [], bots: [], creatures: [] };

export function worldView(ctx: AdapterContext): { current: WorldView } {
  return ctx.state("world-view", () => ({ current: EMPTY }));
}

interface Positioned {
  map: number;
  x: number;
  y: number;
  z: number;
}

export function distance(a: Positioned, b: Positioned): number {
  if (a.map !== b.map) return Number.POSITIVE_INFINITY;
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

export function within<T extends Positioned>(origin: Positioned, items: readonly T[], range: number): T[] {
  return items.filter((item) => distance(origin, item) <= range);
}
