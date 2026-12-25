// F16 meetings and rendezvous, their operator trial, and the supply / dynamic delivery layer on protocol v2
// (docs/ADAPTER_PROTOCOL_V2.md, "F16 meetings and rendezvous"). Ports lua/scripts/30_meeting_sites.lua …
// 38_dynamic_delivery.lua; the engine side is AiSoulRendezvous.{h,cpp}.
//
// Idle on cores that do not hand `meetings` to the sidecar (3.3.5 keeps its Lua).

import { materialTradeHooks } from "../material-trade.ts";
import type { AdapterContext, Controller } from "../runtime.ts";
import { env } from "./common.ts";
import { sendState } from "./dispatch.ts";
import { meetingSchedulerTick, rendezvousTrialTick } from "./scheduler.ts";
import { discoveryEnabled, discoveryTick } from "./sites.ts";
import { supplyCadence } from "./supply.ts";
import { rendezvousWatchHandoff } from "./watch.ts";

export { considerSupply, currentSupply, supplyPlanning, supplyStatus, configureSupply } from "./supply.ts";
export { meetingSchedulerStatus, rendezvousTrialStatus } from "./scheduler.ts";
export { dynamicDeliveryStatus } from "./delivery.ts";

/**
 * The material trade's authenticated handoff (28_material_trade.lua, right after the rendezvous / meeting-delivery
 * handoff acknowledgment and before its dispatch). The pair lease of that meeting ends both soul holds here, so the
 * trade lease can hold both bodies; then, as on 3.3.5, only the operator trial's watch (AI_MMO.rendezvous_watch) is told.
 */
export function meetingHandoff(ctx: AdapterContext, meetingOperationId: string, meetingEventId: string): void {
  const pair = sendState(ctx).pairs.get(meetingOperationId);
  if (pair) pair.step("handoff").catch(() => { /* a pair lease whose legs already ended holds nothing */ });
  rendezvousWatchHandoff(ctx, meetingOperationId, meetingEventId);
}

materialTradeHooks.handoffConfirmed = meetingHandoff;

interface Cadence {
  trial: number;
  scheduler: number;
  discovery: number;
}

/** The 3.3.5 timers: trial 5 s, meeting scheduler 2 s, site discovery 60 s, supply 5 s / 60 s status. */
export const meetingsController: Controller<"world.snapshot" | "actor.session"> = {
  name: "meetings",
  feature: "meetings",
  kinds: ["world.snapshot", "actor.session"],
  handle(ctx) {
    if (materialTradeHooks.handoffConfirmed !== meetingHandoff) materialTradeHooks.handoffConfirmed = meetingHandoff;
    const c = ctx.state<Cadence>("meetings-cadence", () => ({ trial: 0, scheduler: 0, discovery: ctx.now() + 60_000 }));
    const now = ctx.now();
    if (now >= c.trial) {
      c.trial = now + 5000;
      ctx.queued().background("rendezvous-trial", (bg) => rendezvousTrialTick(bg));
    }
    if (env.dynamic() && now >= c.scheduler) {
      c.scheduler = now + 2000;
      meetingSchedulerTick(ctx);
    }
    if (discoveryEnabled() && now >= c.discovery) {
      c.discovery = now + 60_000;
      ctx.queued().background("meeting-site-discovery", (bg) => discoveryTick(bg));
    }
    supplyCadence(ctx);
  },
};
