// Ambient chatter: every minute, each human has an even chance of overhearing
// two random souls within 35 yd talk to each other.

import type { Controller } from "../runtime.ts";
import { playConversation } from "../soul-creatures.ts";
import { within, worldView } from "../world-state.ts";

export const CHATTER_TICK_MS = 60_000;
export const CHATTER_FIRST_TICK_MS = 15_000;
const CHATTER_RANGE = 35;
const MAX_CHATTER_INFLIGHT = 2;

export const chatterController: Controller<"world.snapshot"> = {
  name: "chatter",
  feature: "chatter",
  kinds: ["world.snapshot"],
  handle(ctx) {
    const timer = ctx.state("chatter-timer", () => ({ next: ctx.now() + CHATTER_FIRST_TICK_MS }));
    if (ctx.now() < timer.next) return;
    timer.next = ctx.now() + CHATTER_TICK_MS;

    const world = worldView(ctx).current;
    for (const human of world.humans) {
      if (ctx.random() >= 0.5) continue;
      const souls = within(human, world.creatures, CHATTER_RANGE);
      if (souls.length < 2) continue;
      const i = Math.floor(ctx.random() * souls.length);
      let j = Math.floor(ctx.random() * (souls.length - 1));
      if (j >= i) j += 1;
      const a = souls[i]!.guid;
      const b = souls[j]!.guid;
      ctx.background("chatter", async (bg) => {
        await playConversation(bg, a, b, MAX_CHATTER_INFLIGHT);
      });
    }
  },
};
