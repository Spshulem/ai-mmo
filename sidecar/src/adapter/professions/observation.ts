// F13 observation and demand on protocol v2. Ports, call for call:
//   lua/scripts/16_profession_preferences.lua  beginPreference / the 5 s preference timer
//   lua/scripts/17_profession_observation.lua  replenishment, planReplenishment, plan, planCurrent,
//                                              planSupplyCurrent, snapshot
//   lua/scripts/18_item_demand.lua             ../item-demand.ts publishItemDemand (shared with material trade)
//   lua/scripts/25_profession_readiness.lua    bodyReady
// The decisions stay in the shared living-world stores behind the same routes the
// 3.3.5 realm posts to (/living-world/native/profession-preference, -plan,
// -plan-current, /native/item-demand, /souls/:id/...); the engine readers
// craft_inventory (this family's), item_holdings and body_ready (shared with
// the material-trade family) replace the ALE natives.
//
// These are also the inventory interfaces the material-trade / supply family
// reads (snapshot, planSupplyCurrent, holdings); `supplyHook` is its
// AI_MMO.supply_jobs.consider entry point.

import { resolveCoreDialect } from "../../core-dialect.ts";
import type { AdapterContext } from "../runtime.ts";
import { capture, current, get, integer, post, read, sessions, uuid, type Body, type Json } from "./common.ts";

export interface Recipe {
  spell_id: number;
  skill_id: number;
  required_rank: number;
  output: { item_id: number; count: number };
  reagents: Array<{ item_id: number; count: number }>;
}

interface ObservationState {
  preferenceBusy: boolean;
  preferenceDone: Set<number>;
  preferenceTries: Map<number, number>;
  preferenceCursor: number;
  planBusy: boolean;
}

export function observationState(ctx: AdapterContext): ObservationState {
  return ctx.state<ObservationState>("professions-observation", () => ({
    preferenceBusy: false, preferenceDone: new Set(), preferenceTries: new Map(), preferenceCursor: 0,
    planBusy: false,
  }));
}

/** AI_MMO.supply_jobs.consider (36_supply_jobs.lua), registered by the supply family when it is ported. */
export const supplyHook: { consider: ((ctx: AdapterContext, body: Body, plan: Json | null, version: number,
  reserves: Record<number, number>) => void) | null } = { consider: null };

// ---------- 25_profession_readiness.lua --------------------------------------

/** AI_MMO.profession_body_ready: alive, out of combat, still, not in flight, not casting (and ungrouped). */
export async function bodyReady(ctx: AdapterContext, body: Body, ungrouped: boolean): Promise<boolean> {
  const r = await read(ctx, body, "body_ready", { ungrouped });
  return r?.ready === true;
}

// ---------- 16_profession_preferences.lua ------------------------------------

export function preferencesEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.LIVING_WORLD_PROFESSION_PREFERENCES_ENABLED === "1";
}

/** F.begin(p): seed a stable starting taste from the body's known professions, once per soul (3 tries). */
export function beginPreference(ctx: AdapterContext, guid: number, now = () => ctx.now()): boolean {
  const st = observationState(ctx);
  if (!preferencesEnabled() || st.preferenceBusy || !sessions.boot(ctx)) return false;
  const body = capture(ctx, guid);
  if (!body || st.preferenceDone.has(body.soul) || (st.preferenceTries.get(body.soul) ?? 0) >= 3) return false;
  st.preferenceBusy = true;
  st.preferenceTries.set(body.soul, (st.preferenceTries.get(body.soul) ?? 0) + 1);
  let finished = false;
  const finish = () => { if (!finished) { finished = true; st.preferenceBusy = false; } };
  const deadline = setTimeout(finish, 10_000);
  (deadline as { unref?: () => void }).unref?.();
  ctx.background("profession-preference", async (bg) => {
    try {
      const res = await get(`/souls/${body.soul}/profession-preferences`);
      const version = res.json?.version;
      if (finished || res.status !== 200 || !current(bg, body) || res.json?.soul_id !== body.soul || !integer(version, 0, Number.MAX_SAFE_INTEGER)) return;
      if (version > 0) { st.preferenceDone.add(body.soul); return; } // includes an explicit empty preference
      const skills = resolveCoreDialect().professionSkillIds;
      const observed = await read(bg, body, "craft_inventory", { skill_ids: [...skills] });
      if (finished || !observed || !current(bg, body)) return;
      const ranks = new Map<number, number>((observed.skill_values as Array<{ skill_id: number; rank: number }>).map((s) => [s.skill_id, s.rank]));
      const known = skills.filter((s) => (ranks.get(s) ?? 0) > 0);
      if (known.length === 0) return;
      // Stable, varied starting taste, not a grant or profit-maximizing job.
      const offset = body.soul % known.length;
      const preferred: number[] = [];
      for (let i = 0; i < Math.min(2, known.length); i++) preferred.push(known[(offset + i) % known.length]!);
      const ack = await post("/native/profession-preference", { event_id: uuid(), boot_id: body.boot, soul_id: body.soul,
        character_guid: body.guid, generation: body.generation, expected_version: 0, observed_ms: Math.floor(now() / 1000) * 1000,
        preferred_skills: preferred });
      if (!finished && ack.status >= 200 && ack.status < 300 && ack.json?.version === 1) st.preferenceDone.add(body.soul);
    } finally {
      clearTimeout(deadline);
      finish();
    }
  });
  return true;
}

/** The 5 s preference timer: try at most 32 bodies from a rotating cursor, start one. */
export function preferenceTick(ctx: AdapterContext, players: readonly number[]): void {
  const st = observationState(ctx);
  if (!preferencesEnabled() || st.preferenceBusy) return;
  const count = players.length;
  for (let i = 0; i < Math.min(count, 32); i++) {
    st.preferenceCursor = (st.preferenceCursor % count) + 1;
    if (beginPreference(ctx, players[st.preferenceCursor - 1]!)) return;
  }
}

// ---------- 17_profession_observation.lua ------------------------------------

export interface ProfessionSnapshot {
  observed_ms: number;
  recipes: Recipe[];
  skills: Array<{ skill_id: number; rank: number }>;
  inventory: Array<{ item_id: number; count: number }>;
  reserves: Array<{ item_id: number; count: number }>;
}

const validIds = (ids: unknown, max = 16): ids is number[] =>
  Array.isArray(ids) && ids.length <= max && ids.every((id) => integer(id, 1, 4294967295)) && new Set(ids).size === ids.length;

/**
 * F.snapshot(player, recipeIds, reserves, supplyItemIds): learned recipes, their skill ranks, tradeable carried stock
 * of every tracked item, and the explicit reserves. Equipped and banked stock is never scanned. Reagents and existing
 * output require explicit reserves; an absent output has no stock to protect. Missing native data is unavailable.
 */
export async function professionSnapshot(ctx: AdapterContext, body: Body, recipeIds: number[], reserves: Record<number, number>,
  supplyItemIds?: number[]): Promise<ProfessionSnapshot | null> {
  if (!sessions.confirmed(ctx, body.guid) || !validIds(recipeIds) || typeof reserves !== "object" || reserves === null ||
    (supplyItemIds !== undefined && !validIds(supplyItemIds)) || (recipeIds.length === 0 && (!supplyItemIds || supplyItemIds.length === 0))) return null;
  const observed = await read(ctx, body, "craft_inventory", { recipe_ids: recipeIds, supply_item_ids: supplyItemIds ?? [] });
  if (!observed || !Array.isArray(observed.recipes) || !Array.isArray(observed.tradeable)) return null;
  const recipes = observed.recipes as Recipe[];
  const tracked = new Set<number>(supplyItemIds ?? []);
  const needed = new Set<number>(supplyItemIds ?? []); // an explicit supply request must always state its reserve
  for (const r of recipes) {
    tracked.add(r.output.item_id);
    for (const input of r.reagents) { needed.add(input.item_id); tracked.add(input.item_id); }
  }
  const counts = new Map<number, number>();
  for (const row of observed.tradeable as Array<{ item_id: number; count: number }>) {
    if (row.count > 100000) return null;
    counts.set(row.item_id, row.count);
  }
  const inventory = [...counts].map(([item_id, count]) => ({ item_id, count }));
  const protectedRows: Array<{ item_id: number; count: number }> = [];
  for (const id of tracked) {
    let count = reserves[id];
    if (count === undefined && !needed.has(id) && !counts.has(id)) count = 0;
    if (!integer(count, 0, 100000)) return null;
    protectedRows.push({ item_id: id, count });
  }
  const byItem = (a: { item_id: number }, b: { item_id: number }) => a.item_id - b.item_id;
  inventory.sort(byItem);
  protectedRows.sort(byItem);
  const skills = [...(observed.skills as Array<{ skill_id: number; rank: number }>)].sort((a, b) => a.skill_id - b.skill_id);
  return { observed_ms: Math.floor(ctx.now() / 1000) * 1000, recipes, skills, inventory, reserves: protectedRows };
}

/**
 * F.replenishment(player, targets): policy targets (≤16 {item_id, desired_count 1..20}) become demand rows for usable
 * items whose owned count (banked included) is below the target. Desired stock, not earned inventory.
 */
export async function replenishment(ctx: AdapterContext, body: Body, targets: Array<{ item_id: number; desired_count: number }>):
  Promise<Json[] | null> {
  if (!sessions.confirmed(ctx, body.guid) || !Array.isArray(targets) || targets.length > 16) return null;
  const seen = new Set<number>();
  for (const t of targets) {
    if (typeof t !== "object" || !t || !integer(t.item_id, 1, 4294967295) || seen.has(t.item_id) || !integer(t.desired_count, 1, 20)) return null;
    seen.add(t.item_id);
  }
  const demand: Json[] = [];
  for (const t of targets) {
    // CanUseItem first, then GetItemCount(id, true): one item_holdings read per target.
    const row = await read(ctx, body, "item_holdings", { item_id: t.item_id });
    if (!row || row.item_id !== t.item_id || typeof row.usable !== "boolean") return null;
    if (!row.usable) continue;
    if (!integer(row.count_with_bank, 0, Number.MAX_SAFE_INTEGER)) return null;
    if (row.count_with_bank < t.desired_count) {
      demand.push({ demand_id: uuid(), item_id: t.item_id, remaining: t.desired_count - row.count_with_bank,
        expires_ms: Math.floor(ctx.now() / 1000) * 1000 + 30000, inventory_already_credited: true });
    }
  }
  return demand;
}

type PlanCallback = (response: Json | null) => void;

async function plan(ctx: AdapterContext, body: Body, recipeIds: number[], reserves: Record<number, number>, demand: Json[] | null,
  expectedVersion: number, callback: PlanCallback, currentPlan: boolean, supplyItemIds?: number[]): Promise<boolean> {
  const st = observationState(ctx);
  if (st.planBusy || typeof callback !== "function" || !integer(expectedVersion, 0, Number.MAX_SAFE_INTEGER) ||
    (!currentPlan && (!Array.isArray(demand) || demand.length > 100))) return false;
  st.planBusy = true;
  let started = false;
  try {
    const snapshot = await professionSnapshot(ctx, body, recipeIds, reserves, supplyItemIds);
    if (!snapshot || !sessions.enrolled(body.soul)) return false;
    const observedReserves: Record<number, number> = {};
    for (const v of snapshot.reserves) observedReserves[v.item_id] = v.count;
    started = true;
    const path = currentPlan ? "/native/profession-plan-current" : "/native/profession-plan";
    ctx.background("profession-plan", async (bg) => {
      try {
        const res = await post(path, { boot_id: body.boot, soul_id: body.soul, character_guid: body.guid,
          generation: body.generation, expected_version: expectedVersion, snapshot, demand }, 10_000);
        if (!current(bg, body)) return;
        // A planning response only: never casting permission, reserved inventory, demand proof or output credit.
        const response = res.status === 200 ? res.json : null;
        if (currentPlan && supplyItemIds && supplyHook.consider) supplyHook.consider(bg, body, response, expectedVersion, observedReserves);
        callback(response);
      } finally {
        st.planBusy = false;
      }
    });
    return true;
  } finally {
    if (!started) st.planBusy = false;
  }
}

/** F.plan: plan against caller-supplied demand rows. */
export function planProfession(ctx: AdapterContext, body: Body, recipeIds: number[], reserves: Record<number, number>, demand: Json[],
  expectedVersion: number, callback: PlanCallback): Promise<boolean> {
  return plan(ctx, body, recipeIds, reserves, demand, expectedVersion, callback, false);
}

/** F.planCurrent: demand comes from fresh enrolled native sessions, not caller-supplied wishes. */
export function planCurrent(ctx: AdapterContext, body: Body, recipeIds: number[], reserves: Record<number, number>,
  expectedVersion: number, callback: PlanCallback): Promise<boolean> {
  return plan(ctx, body, recipeIds, reserves, null, expectedVersion, callback, true);
}

/** F.planSupplyCurrent: supply-only work; the supplier need not know a recipe. */
export function planSupplyCurrent(ctx: AdapterContext, body: Body, itemIds: number[], reserves: Record<number, number>,
  expectedVersion: number, callback: PlanCallback): Promise<boolean> {
  return plan(ctx, body, [], reserves, null, expectedVersion, callback, true, itemIds);
}

/** F.planReplenishment: replenishment demand, then plan. */
export async function planReplenishment(ctx: AdapterContext, body: Body, recipeIds: number[], reserves: Record<number, number>,
  targets: Array<{ item_id: number; desired_count: number }>, expectedVersion: number, callback: PlanCallback): Promise<boolean> {
  const demand = await replenishment(ctx, body, targets);
  if (!demand || demand.length === 0) return false;
  return planProfession(ctx, body, recipeIds, reserves, demand, expectedVersion, callback);
}

// ---------- 18_item_demand.lua ----------------------------------------------
// F.publish is the material-trade family's publishItemDemand (../item-demand.ts): one shared busy slot per core, as
// AI_MMO.item_demand was shared by the demand refresh, the recipe scheduler and the production and trade trials.
