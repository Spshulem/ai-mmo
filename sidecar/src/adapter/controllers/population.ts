// Living-population admission (lua/scripts/living_population.lua on the live
// 3.3.5 line): every 10 s (first pass 5 s after start) up to four bots report what
// they are doing (near a human, fighting, grouped, queued, in a dungeon) so the
// sidecar can tier them; at most 32 bots are examined per pass and a mapping
// lookup costs the same dispatch budget as a report. Unchanged reports are
// skipped; a report for a bot already in flight is coalesced to its latest
// signals. A bot reports once 3 s (+ a guid stagger) after login with no humans
// considered, and all-false on logout. Reconcile runs 7 s after start and then
// every minute.

import { featureRoutes } from "../feature-routes.ts";
import type { BotState } from "../protocol.ts";
import { callRoute, type AdapterContext, type Controller } from "../runtime.ts";
import { knownSoulForBot, soulForBot } from "../bot-souls.ts";
import { distance, worldView } from "../world-state.ts";

export const ADMISSION_TICK_MS = 10_000;
export const RECONCILE_TICK_MS = 60_000;
export const FIRST_ADMISSION_MS = 5_000;
export const FIRST_RECONCILE_MS = 7_000;
const ADMISSION_BATCH = 4;
const MAX_SCANS_PER_TICK = 32;
const NEAR_HUMAN_RANGE = 150;
const LOGIN_REPORT_MS = 3_000;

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
    // Map::IsDungeon on 3.3.5: dungeons and raids, not battlegrounds.
    inInstance: bot.in_dungeon ?? bot.in_instance,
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
  inflight: Set<number>;
  queued: Map<number, Signals>;
  loginReports: Map<number, number>;
}

function populationState(ctx: AdapterContext): PopulationState {
  return ctx.state<PopulationState>("population", () => ({
    nextAdmission: ctx.now() + FIRST_ADMISSION_MS,
    nextReconcile: ctx.now() + FIRST_RECONCILE_MS,
    cursor: 0,
    acked: new Map(),
    inflight: new Set(),
    queued: new Map(),
    loginReports: new Map(),
  }));
}

function send(ctx: AdapterContext, state: PopulationState, botGuid: number, soulId: number, signals: Signals): void {
  const fp = fingerprint(signals);
  state.inflight.add(botGuid);
  ctx.background("population-admission", async (bg) => {
    let status = 0;
    try {
      status = (await callRoute(featureRoutes.population, "/admission", { soul_id: soulId, signals })).status;
    } finally {
      state.inflight.delete(botGuid);
    }
    if (status >= 200 && status < 300) state.acked.set(botGuid, fp);
    const queued = state.queued.get(botGuid);
    state.queued.delete(botGuid);
    if (queued && state.acked.get(botGuid) !== fingerprint(queued)) send(bg, state, botGuid, soulId, queued);
  });
}

/** Report: returns true when it consumed dispatch budget (a report or a mapping lookup). */
function report(ctx: AdapterContext, state: PopulationState, botGuid: number, signals: Signals): boolean {
  const fp = fingerprint(signals);
  if (state.acked.get(botGuid) === fp) return false;
  if (state.inflight.has(botGuid)) {
    state.queued.set(botGuid, signals);
    return false;
  }
  const cached = knownSoulForBot(ctx, botGuid);
  if (cached) {
    send(ctx, state, botGuid, cached, signals);
    return true;
  }
  state.queued.set(botGuid, signals);
  ctx.background("population-lookup", async (bg) => {
    const soulId = await soulForBot(bg, botGuid);
    if (!soulId) {
      state.queued.delete(botGuid);
      return;
    }
    if (state.inflight.has(botGuid)) return;
    const queued = state.queued.get(botGuid);
    state.queued.delete(botGuid);
    if (queued && state.acked.get(botGuid) !== fingerprint(queued)) send(bg, state, botGuid, soulId, queued);
  });
  return true;
}

export const populationController: Controller<"world.snapshot" | "player.login" | "player.logout"> = {
  name: "population",
  feature: "population",
  kinds: ["world.snapshot", "player.login", "player.logout"],
  async handle(ctx, event) {
    const state = populationState(ctx);

    if (event.kind === "player.login") {
      if (event.player.is_bot) state.loginReports.set(event.player.guid, ctx.now() + LOGIN_REPORT_MS + (event.player.guid % 20) * 250);
      return;
    }
    if (event.kind === "player.logout") {
      if (!event.player.is_bot) return;
      state.loginReports.delete(event.player.guid);
      report(ctx, state, event.player.guid, OFFLINE);
      return;
    }

    const now = ctx.now();
    const world = worldView(ctx).current;
    if (now >= state.nextReconcile) {
      state.nextReconcile = now + RECONCILE_TICK_MS;
      ctx.background("population-reconcile", async () => {
        await callRoute(featureRoutes.population, "/reconcile", {});
      });
    }
    if (state.loginReports.size > 0) {
      const byGuid = new Map(world.bots.map((b) => [b.guid, b]));
      for (const [guid, due] of state.loginReports) {
        if (now < due) continue;
        state.loginReports.delete(guid);
        const bot = byGuid.get(guid);
        if (bot) report(ctx, state, guid, signalsFor(bot, []));
      }
    }
    if (now < state.nextAdmission) return;
    state.nextAdmission = now + ADMISSION_TICK_MS;

    const bots = [...world.bots].sort((a, b) => a.guid - b.guid);
    if (bots.length === 0) return;
    const start = state.cursor % bots.length;
    let examined = 0;
    let sent = 0;
    while (examined < bots.length && sent < ADMISSION_BATCH && examined < MAX_SCANS_PER_TICK) {
      const bot = bots[(start + examined) % bots.length]!;
      examined += 1;
      if (report(ctx, state, bot.guid, signalsFor(bot, world.humans))) sent += 1;
    }
    state.cursor = (start + examined) % bots.length;
  },
};
