// F13 professions / crafting and F14 reagent travel (docs/ADAPTER_PROTOCOL_V2.md,
// "F13/F14"). The timers of the 3.3.5 Lua scripts on the engine's world.snapshot
// cadence:
//   every 5 s   16_profession_preferences, 19_demand_refresh, 21_training_trial,
//               23_purchase_trial (+ the F14 reagent trip), 27_production_trial
//   every 250 ms 38_recipe_demand_scheduler (a bounded batch per snapshot)
// Each part is off unless its 3.3.5 environment enables it. 3.3.5 never hands
// `professions` to the sidecar and keeps the Lua scripts.

import { preferenceTick } from "../professions/observation.ts";
import { demandRefreshTick, productionTrialTick, purchaseTrialTick, schedulerState, schedulerTick, trainingTrialTick } from "../professions/trials.ts";
import { botsInWorld } from "../professions/common.ts";
import type { AdapterContext, Controller } from "../runtime.ts";

export const PROFESSIONS_TICK_MS = 5_000;
export const SCHEDULER_TICK_MS = 250;

interface TickState {
  next: number;
  batch: boolean;
}

function ticks(ctx: AdapterContext): TickState {
  return ctx.state<TickState>("professions-ticks", () => ({ next: 0, batch: false }));
}

function schedulerBatch(ctx: AdapterContext, st: TickState): void {
  const s = schedulerState(ctx);
  if (!s || !s.enabled || st.batch) return;
  st.batch = true;
  ctx.background("recipe-demand-scheduler", async (bg) => {
    try {
      // One snapshot interval of 250 ms turns; the next snapshot starts the next batch.
      for (let i = 0; i < PROFESSIONS_TICK_MS / SCHEDULER_TICK_MS; i++) {
        await schedulerTick(bg);
        await bg.sleep(SCHEDULER_TICK_MS);
      }
    } finally {
      st.batch = false;
    }
  });
}

export const professionsController: Controller<"world.snapshot"> = {
  name: "professions",
  feature: "professions",
  kinds: ["world.snapshot"],
  handle(ctx) {
    const st = ticks(ctx);
    schedulerBatch(ctx, st);
    if (ctx.now() < st.next) return;
    st.next = ctx.now() + PROFESSIONS_TICK_MS;
    preferenceTick(ctx, botsInWorld(ctx));
    demandRefreshTick(ctx);
    ctx.background("training-trial", (bg) => trainingTrialTick(bg));
    ctx.background("purchase-trial", (bg) => purchaseTrialTick(bg));
    ctx.background("production-trial", (bg) => productionTrialTick(bg));
  },
};
