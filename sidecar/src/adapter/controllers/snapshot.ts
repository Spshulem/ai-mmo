// Stores the latest world.snapshot. Registered first so later controllers that
// react to the same snapshot see it.

import type { Controller } from "../runtime.ts";
import { worldView } from "../world-state.ts";

export const snapshotController: Controller<"world.snapshot"> = {
  name: "snapshot",
  kinds: ["world.snapshot"],
  handle(ctx, event) {
    worldView(ctx).current = {
      at: ctx.now(),
      humans: event.humans,
      bots: event.bots,
      creatures: event.creatures,
    };
  },
};
