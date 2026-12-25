// On-demand item demand publication (lua/scripts/18_item_demand.lua AI_MMO.item_demand.publish)
// on protocol v2: read the soul's current demand revision, observe the body's own holdings
// natively (item_holdings: owned incl. bank, usable), and publish one versioned observation to
// /living-world/native/item-demand. Desired stock is policy, not proof of consumption; nothing
// here crafts, buys or moves inventory. One publication in flight per core (F.busy).
//
// Used by the material trade trial (material-trade.ts). The professions family's demand
// refresh / recipe demand scheduler share the same busy slot on 3.3.5.

import { randomUUID } from "node:crypto";
import { soulForBot } from "./bot-souls.ts";
import { tryObserve } from "./continuous-life.ts";
import { nativeSessionConfirmed, nativeSessionsReady, sessionCohort } from "./controllers/native-sessions.ts";
import { featureRoutes } from "./feature-routes.ts";
import { callRoute, type AdapterContext } from "./runtime.ts";
import { sessionOf } from "./v2.ts";

const integer = (n: unknown, min: number, max: number): n is number =>
  typeof n === "number" && Number.isInteger(n) && n >= min && n <= max;

/** Wall-clock timers (CreateLuaEvent). Tests replace `after`. */
export const demandTimers: { after(ms: number, fn: () => void): () => void } = {
  after(ms, fn) {
    const t = setTimeout(fn, ms);
    (t as { unref?: () => void }).unref?.();
    return () => clearTimeout(t);
  },
};

interface DemandState {
  busy: boolean;
}

function demand(ctx: AdapterContext): DemandState {
  return ctx.state<DemandState>("item-demand", () => ({ busy: false }));
}

/** F.busy: a publication is in flight. */
export function itemDemandBusy(ctx: AdapterContext): boolean {
  return demand(ctx).busy;
}

export type DemandResult = Record<string, unknown> | null;

/**
 * F.publish(player, itemId, desired, callback). Resolves false when nothing was started (busy, invalid, body not a
 * confirmed enrolled soul bot); otherwise true, and `callback` later gets the acknowledged demand row or null —
 * only while the same body (boot, generation, soul) is still current.
 */
export async function publishItemDemand(caller: AdapterContext, guid: number, itemId: number, desired: number,
  callback: (result: DemandResult) => void): Promise<boolean> {
  const ctx = caller.queued();
  const st = demand(ctx);
  const session = sessionOf(ctx, guid);
  if (st.busy || typeof callback !== "function" || !integer(itemId, 1, 4294967295) || !integer(desired, 1, 20) ||
    !session || !session.online || !session.player.is_bot || !nativeSessionConfirmed(ctx, guid)) return false;
  st.busy = true;   // claimed before the soul lookup yields; released below when nothing starts
  let soul: number | null = null;
  try {
    soul = await soulForBot(ctx, guid);
  } catch {
    soul = null;
  }
  if (!soul || !sessionCohort.souls().includes(soul)) {
    st.busy = false;
    return false;
  }
  const boot = nativeSessionsReady(ctx);
  const generation = session.generation;
  const current = async (): Promise<boolean> => {
    const s = sessionOf(ctx, guid);
    if (!s || !s.online || !s.player.is_bot || nativeSessionsReady(ctx) !== boot || s.generation !== generation ||
      !nativeSessionConfirmed(ctx, guid)) return false;
    try {
      return (await soulForBot(ctx, guid)) === soul;
    } catch {
      return false;
    }
  };
  let finished = false;
  const finish = async (result: DemandResult): Promise<void> => {
    if (finished) return;
    finished = true;
    st.busy = false;
    if (await current()) callback(result);
  };
  const cancelOverall = demandTimers.after(20_000, () => void finish(null));
  const send = async (): Promise<void> => {
    let res: { status: number; json: Record<string, unknown> | null };
    try {
      res = await callRoute(featureRoutes.livingWorld, `/souls/${soul}/item-demand/${itemId}`, null);
    } catch {
      res = { status: 0, json: null };
    }
    if (finished) return;
    const version = res.json?.version;
    if (res.status !== 200 || !(await current()) || !integer(version, 0, 9007199254740990) || res.json?.soul_id !== soul ||
      res.json?.item_id !== itemId) return finish(null);
    const observed = await tryObserve(ctx, guid, generation, ["item_holdings"], { item_id: itemId });
    const held = observed?.item_holdings;
    const owned = held?.count_with_bank, usable = held?.usable;
    if (finished) return;
    if (!held || !integer(owned, 0, 100000) || typeof usable !== "boolean") return finish(null);
    const body = { event_id: randomUUID(), boot_id: boot, soul_id: soul, character_guid: guid, generation, item_id: itemId,
      expected_version: version, desired_count: desired, owned_count: owned, usable, observed_ms: ctx.now() };
    // Fulfilled and unusable targets must publish too, clearing old shortages.
    for (let attempt = 1; ; attempt++) {
      if (finished) return;
      if (!(await current())) return finish(null);
      const ack = await postWithin(body, 4000);
      if (finished) return;
      if (ack.status === 200 && ack.json?.version === version + 1) return finish(ack.json);
      if ((ack.status === 0 || ack.status === 429 || ack.status >= 500) && attempt < 3) await ctx.sleep(1000);
      else return finish(null);
    }
  };
  void send().catch(() => finish(null)).finally(cancelOverall);
  return true;
}

function postWithin(body: unknown, ms: number): Promise<{ status: number; json: Record<string, unknown> | null }> {
  return new Promise((resolve) => {
    let done = false;
    const cancel = demandTimers.after(ms, () => {
      if (!done) { done = true; resolve({ status: 0, json: null }); }
    });
    callRoute<Record<string, unknown>>(featureRoutes.livingWorld, "/native/item-demand", body)
      .then((r) => { if (!done) { done = true; cancel(); resolve(r); } })
      .catch(() => { if (!done) { done = true; cancel(); resolve({ status: 0, json: null }); } });
  });
}
