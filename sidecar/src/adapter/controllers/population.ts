// Living-population admission: every 10 s, up to four mapped bots report what
// they are doing (near a human, fighting, grouped, queued, in an instance) so the
// sidecar can tier them. Unchanged reports are skipped. A bot logging out reports
// all-false. Reconcile runs every minute.

import { featureRoutes } from "../feature-routes.ts";
import type { BotState } from "../protocol.ts";
import { callRoute, type AdapterContext, type Controller } from "../runtime.ts";
import { soulForBot } from "../bot-souls.ts";
import { distance, worldView } from "../world-state.ts";

export const ADMISSION_TICK_MS = 10_000;
export const RECONCILE_TICK_MS = 60_000;
const ADMISSION_BATCH = 4;
const LOOKUPS_PER_TICK = 16;
const NEAR_HUMAN_RANGE = 150;

interface Signals {
  nearHuman: boolean;
  inCombat: boolean;
  inGroup: boolean;
  inLfg: boolean;
  inInstance: boolean;
  scheduledNow: boolean;
}

const OFFLINE: Signals = {
  nearHuman: false, inCombat: false, inGroup: false, inLfg: false, inInstance: false, scheduledNow: false,
};

export function signalsFor(bot: BotState, humans: readonly { map: number; x: number; y: number; z: number }[]): Signals {
  return {
    nearHuman: humans.some((h) => distance(bot, h) <= NEAR_HUMAN_RANGE),
    inCombat: bot.in_combat,
    inGroup: bot.in_group,
    inLfg: bot.in_lfg,
    inInstance: bot.in_instance,
    scheduledNow: true,
  };
}

const fingerprint = (s: Signals) =>
  [s.nearHuman, s.inCombat, s.inGroup, s.inLfg, s.inInstance, s.scheduledNow].map((v) => (v ? 1 : 0)).join(":");

interface PopulationState {
  nextAdmission: number;
  nextReconcile: number;
  cursor: number;
  acked: Map<number, string>;
}

function report(ctx: AdapterContext, state: PopulationState, botGuid: number, soulId: number, signals: Signals): void {
  const fp = fingerprint(signals);
  if (state.acked.get(botGuid) === fp) return;
  ctx.background("population-admission", async () => {
    const res = await callRoute(featureRoutes.population, "/admission", { soul_id: soulId, signals });
    if (res.status >= 200 && res.status < 300) state.acked.set(botGuid, fp);
  });
}

export const populationController: Controller<"world.snapshot" | "player.logout"> = {
  name: "population",
  feature: "population",
  kinds: ["world.snapshot", "player.logout"],
  async handle(ctx, event) {
    const state = ctx.state<PopulationState>("population", () => ({
      nextAdmission: ctx.now() + ADMISSION_TICK_MS,
      nextReconcile: ctx.now() + RECONCILE_TICK_MS,
      cursor: 0,
      acked: new Map(),
    }));

    if (event.kind === "player.logout") {
      if (!event.player.is_bot) return;
      const soulId = await soulForBot(ctx, event.player.guid);
      if (soulId) report(ctx, state, event.player.guid, soulId, OFFLINE);
      return;
    }

    const now = ctx.now();
    if (now >= state.nextReconcile) {
      state.nextReconcile = now + RECONCILE_TICK_MS;
      ctx.background("population-reconcile", async () => {
        await callRoute(featureRoutes.population, "/reconcile", {});
      });
    }
    if (now < state.nextAdmission) return;
    state.nextAdmission = now + ADMISSION_TICK_MS;

    const world = worldView(ctx).current;
    const bots = [...world.bots].sort((a, b) => a.guid - b.guid);
    if (bots.length === 0) return;
    const start = state.cursor;
    let scanned = 0;
    let reported = 0;
    while (scanned < Math.min(LOOKUPS_PER_TICK, bots.length) && reported < ADMISSION_BATCH) {
      const bot = bots[(start + scanned) % bots.length]!;
      scanned += 1;
      const soulId = await soulForBot(ctx, bot.guid);
      if (!soulId) continue;
      reported += 1;
      report(ctx, state, bot.guid, soulId, signalsFor(bot, world.humans));
    }
    state.cursor = (start + scanned) % bots.length;
  },
};
