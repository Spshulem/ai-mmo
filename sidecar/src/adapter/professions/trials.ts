// The operator trials and schedulers of F13/F14 on protocol v2. Ports:
//   lua/scripts/19_demand_refresh.lua           demand refresh (bounded observation, explicit 1-4 soul cohort)
//   lua/scripts/21_training_trial.lua           one learner, one recipe, absolute deadline
//   lua/scripts/23_purchase_trial.lua           one buyer, fresh demand lookup, optional one reagent trip (F14)
//   lua/scripts/27_production_trial.lua         one crafter and one buyer, one ordinary cast
//   lua/scripts/38_recipe_demand_scheduler.lua  sustained demand observation for known recipes, owed-item hints
// Each reads the same environment as the 3.3.5 script when its state is created
// for an engine boot (the 3.3.5 script load), so an expired absolute deadline is
// never extended and a new boot is a fresh script state. The one-shot private
// markers of the production attempt and the reagent trip survive restarts.
//
// Classic substitution (docs/FOREVER_MIGRATION_PLAN.md, "Frostweave demand trial
// items"): the 3.3.5 realm runs these trials on Frostweave (Bolt of Frostweave
// 55899 for a buyer recipe 55902 that consumes the bolts, demand item 41510,
// recipe policy [55899,55902]). Those are Wrath items. On Forever an operator may
// set LIVING_WORLD_PRODUCTION_SPELL_ID=auto (and LIVING_WORLD_DEMAND_ITEM_ID=auto,
// LIVING_WORLD_RECIPE_DEMAND_POLICY=auto): deriveCraftChain picks the chain from
// the two bodies' known recipes and carried stock by the rule the 3.3.5 values
// satisfy (see deriveCraftChain). Explicit ids keep their 3.3.5 meaning.

import type { AdapterContext } from "../runtime.ts";
import { currentBoot } from "../v2.ts";
import { botsInWorld, capture, current, envInt, get, integer, markers, read, SCAN_WINDOW, sessions, soulOf, validId, type Body,
  type Json } from "./common.ts";
import { itemDemandBusy, publishItemDemand, type DemandResult } from "../item-demand.ts";
import { bodyReady, type Recipe } from "./observation.ts";
import { buy, craft, productionCaller, purchaseCaller, readCraft, train, trainingCaller, type BuyQuote, type TrainQuote } from "./production.ts";
import { startReagentTravel } from "./reagent-travel.ts";

type Env = Record<string, string | undefined>;
const nowS = (ctx: AdapterContext) => Math.floor(ctx.now() / 1000);
const log = (line: string) => console.log(`[ai-mmo] ${line}`);

/** Trial state for this core's current engine boot (a 3.3.5 script state lives for one Lua boot). */
function bootState<T>(ctx: AdapterContext, key: string, init: () => T): T | null {
  const boot = currentBoot(ctx);
  return boot ? ctx.state<T>(`professions-${key}:${boot}`, init) : null;
}

// ---------- Classic substitution ---------------------------------------------

export interface CraftChain {
  /** The crafter's recipe (3.3.5: Bolt of Frostweave 55899). */
  spell: number;
  /** The buyer's recipe consuming its output (3.3.5: 55902). */
  buyerSpell: number;
  /** That recipe's count of the output (3.3.5: LIVING_WORLD_PRODUCTION_DESIRED_COUNT). */
  desired: number;
  /** The produced item (3.3.5 demand item 41510, Bolt of Frostweave). */
  item: number;
}

/**
 * The rule the 3.3.5 Frostweave values satisfy, applied to Forever's data: a recipe the crafter knows whose every
 * reagent it carries with the reserve to spare (27_production_trial.lua's material gate), whose output is a reagent of
 * a recipe the buyer knows in a count of 1..20 (the recipe-supply rule: desired count = that reagent count), and whose
 * output covers the buyer's shortage (needsOutput). Lowest crafter spell id, then lowest buyer spell id.
 */
export function deriveCraftChain(crafterRecipes: readonly Recipe[], crafterCarried: ReadonlyMap<number, number>,
  buyerRecipes: readonly Recipe[], buyerCarried: ReadonlyMap<number, number>, reserve: number): CraftChain | null {
  let best: CraftChain | null = null;
  for (const r of [...crafterRecipes].sort((a, b) => a.spell_id - b.spell_id)) {
    if (!r.reagents.every((i) => (crafterCarried.get(i.item_id) ?? 0) >= i.count + reserve)) continue;
    for (const b of [...buyerRecipes].sort((x, y) => x.spell_id - y.spell_id)) {
      const input = b.reagents.find((i) => i.item_id === r.output.item_id);
      if (!input || !integer(input.count, 1, 20)) continue;
      if (input.count - (buyerCarried.get(input.item_id) ?? 0) < r.output.count) continue;
      best = { spell: r.spell_id, buyerSpell: b.spell_id, desired: input.count, item: r.output.item_id };
      break;
    }
    if (best) break;
  }
  return best;
}

async function knownRecipes(ctx: AdapterContext, body: Body): Promise<{ recipes: Recipe[]; carried: Map<number, number> } | null> {
  const r = await read(ctx, body, "craft_inventory", { known: true });
  if (!r || !Array.isArray(r.recipes)) return null;
  return { recipes: r.recipes as Recipe[], carried: new Map((r.carried as Array<{ item_id: number; count: number }>).map((c) => [c.item_id, c.count])) };
}

/** The derived chain of this boot's production trial pair, shared by the demand refresh and the recipe scheduler. */
export function derivedChain(ctx: AdapterContext): CraftChain | null {
  return bootState(ctx, "chain", () => ({ chain: null as CraftChain | null }))?.chain ?? null;
}

function setDerivedChain(ctx: AdapterContext, chain: CraftChain): void {
  const s = bootState(ctx, "chain", () => ({ chain: null as CraftChain | null }));
  if (s && !s.chain) {
    s.chain = chain;
    log(`craft_chain derived spell=${chain.spell} buyer_spell=${chain.buyerSpell} desired=${chain.desired} item=${chain.item}`);
  }
}

/** The bodies of the online bots of `souls` (playerbot, confirmed), scanning at most MAX_PLAYERS. */
function bodiesOf(ctx: AdapterContext, souls: readonly number[]): Map<number, Body> {
  const out = new Map<number, Body>();
  for (const guid of botsInWorld(ctx)) {
    const soul = soulOf(ctx, guid);
    if (soul === null || !souls.includes(soul) || out.has(soul)) continue;
    const body = capture(ctx, guid);
    if (body) out.set(soul, body);
  }
  return out;
}

// ---------- 19_demand_refresh.lua --------------------------------------------

interface RefreshState {
  enabled: boolean;
  deadline: number;
  cohort: number[];
  item: number | "auto";
  target: number;
  cursor: number;
  playerCursor: number;
}

export function loadDemandRefresh(env: Env, now: number): RefreshState {
  const off: RefreshState = { enabled: false, deadline: 0, cohort: [], item: 0, target: 0, cursor: 0, playerCursor: 0 };
  const ids = env.LIVING_WORLD_DEMAND_SOUL_IDS ?? "";
  const item = env.LIVING_WORLD_DEMAND_ITEM_ID === "auto" ? "auto" : envInt(env, "LIVING_WORLD_DEMAND_ITEM_ID", 1, 4294967295);
  const target = envInt(env, "LIVING_WORLD_DEMAND_TARGET_COUNT", 1, 20);
  const duration = envInt({ v: env.LIVING_WORLD_DEMAND_OBSERVATION_SECONDS ?? "900" }, "v", 30, 3600);
  if (env.LIVING_WORLD_DEMAND_REFRESH_ENABLED !== "1") return off;
  if (ids === "" || /[^0-9,]/.test(ids) || ids.startsWith(",") || ids.endsWith(",") || ids.includes(",,")) return off;
  const cohort: number[] = [];
  for (const value of ids.split(",")) {
    const id = envInt({ v: value }, "v", 1, 9007199254740991);
    if (!id || cohort.includes(id) || cohort.length >= 4) return off;
    cohort.push(id);
  }
  if (!item || !target || !duration || cohort.length === 0) return off;
  return { enabled: true, deadline: now + duration, cohort, item, target, cursor: 0, playerCursor: 0 };
}

export function demandRefreshTick(ctx: AdapterContext, env: Env = process.env): void {
  const d = bootState(ctx, "demand-refresh", () => loadDemandRefresh(env, nowS(ctx)));
  if (!d || !d.enabled) return;
  try {
    if (nowS(ctx) >= d.deadline) { d.enabled = false; return; }
    if (itemDemandBusy(ctx) || !sessions.boot(ctx)) return;
    const item = d.item === "auto" ? derivedChain(ctx)?.item : d.item;
    if (!item) return;
    d.cursor = (d.cursor % d.cohort.length) + 1;
    const soul = d.cohort[d.cursor - 1]!;
    if (!sessions.enrolled(soul)) return;
    const players = botsInWorld(ctx);
    const total = players.length;
    for (let i = 0; i < Math.min(total, SCAN_WINDOW); i++) {
      d.playerCursor = (d.playerCursor % total) + 1;
      const guid = players[d.playerCursor - 1]!;
      if (soulOf(ctx, guid) === soul && sessions.confirmed(ctx, guid)) {
        void publishItemDemand(ctx, guid, item, d.target, () => {});
        return;
      }
    }
  } catch (err) {
    console.error("[adapter] demand_refresh failed:", err);
    d.enabled = false; // native API failures stop the trial
  }
}

// ---------- 21_training_trial.lua --------------------------------------------

interface Trial {
  enabled: boolean;
  busy: boolean;
  outcome: string;
}

interface TrainingTrial extends Trial {
  soul: number;
  spell: number;
  cap: number;
  reserve: number;
  deadline: number;
}

export function loadTrainingTrial(env: Env, now: number): TrainingTrial {
  const trial = env.LIVING_WORLD_TRAINING_TRIAL_ID ?? "";
  const soul = envInt(env, "LIVING_WORLD_TRAINING_SOUL_ID", 1, 4294967295);
  const spell = envInt(env, "LIVING_WORLD_TRAINING_SPELL_ID", 1, 4294967295);
  const cap = envInt(env, "LIVING_WORLD_TRAINING_MAX_COST", 0, 2147483647);
  const reserve = envInt(env, "LIVING_WORLD_TRAINING_RESERVE_GOLD", 0, 2147483647);
  const deadline = envInt(env, "LIVING_WORLD_TRAINING_DEADLINE_UNIX", 1, 9007199254740991);
  const t: TrainingTrial = { enabled: false, busy: false, outcome: "disabled", soul: soul ?? 0, spell: spell ?? 0, cap: cap ?? 0,
    reserve: reserve ?? 0, deadline: deadline ?? 0 };
  if (env.LIVING_WORLD_NATIVE_EVIDENCE_ENABLED !== "1" || !validId(trial) || !soul || !spell || cap === undefined ||
    reserve === undefined || !deadline || deadline <= now || deadline > now + 3600) return t;
  t.enabled = true;
  t.outcome = "waiting_for_eligible_trainer";
  return t;
}

function stop(t: Trial, name: string, reason: string): void {
  t.enabled = false;
  t.busy = false;
  t.outcome = reason;
  log(`${name} outcome=${reason}`);
}

export function trainingTrialState(ctx: AdapterContext, env: Env = process.env): TrainingTrial | null {
  return bootState(ctx, "training-trial", () => loadTrainingTrial(env, nowS(ctx)));
}

export async function trainingTrialTick(ctx: AdapterContext, env: Env = process.env): Promise<void> {
  const t = trainingTrialState(ctx, env);
  if (!t || !t.enabled || t.busy) return;
  t.busy = true;
  try {
    if (nowS(ctx) >= t.deadline) return stop(t, "training_trial", "expired_without_attempt");
    const F = trainingCaller(ctx);
    if (!sessions.boot(ctx) || F.busy) return;
    if (F.used) return stop(t, "training_trial", "attempt_already_consumed");
    if (!sessions.enrolled(t.soul)) return stop(t, "training_trial", "learner_not_enrolled");
    const body = bodiesOf(ctx, [t.soul]).get(t.soul);
    if (!body) return;
    const quotes = await read(ctx, body, "trainer_quote", { spell_id: t.spell, max_cost: t.cap, reserve: t.reserve });
    if (!quotes || !t.enabled) return;
    const where = { map: quotes.map_id as number, instance: quotes.instance_id as number };
    for (const q of (quotes.quotes as TrainQuote[]).slice(0, 32)) {
      if (train(ctx, body, where, q, t.spell, t.cap, t.reserve, (outcome) => stop(t, "training_trial", outcome), env)) {
        if (t.enabled) { t.enabled = false; t.outcome = "attempt_pending"; }
        return;
      }
    }
  } catch (err) {
    console.error("[adapter] training_trial failed:", err);
    stop(t, "training_trial", "native_api_unavailable");
  } finally {
    t.busy = false;
  }
}

// ---------- 23_purchase_trial.lua --------------------------------------------

interface PurchaseTrial extends Trial {
  soul: number;
  spell: number;
  item: number;
  cap: number;
  reserve: number;
  deadline: number;
  trial: string;
  travel: boolean;
  travelUsed: boolean;
  lookupFailures: number;
  retryAfter: number | null;
}

export function loadPurchaseTrial(env: Env, now: number): PurchaseTrial {
  const soul = envInt(env, "LIVING_WORLD_PURCHASE_SOUL_ID", 1, 4294967295);
  const spell = envInt(env, "LIVING_WORLD_PURCHASE_SPELL_ID", 1, 4294967295);
  const item = envInt(env, "LIVING_WORLD_PURCHASE_ITEM_ID", 1, 4294967295);
  const cap = envInt(env, "LIVING_WORLD_PURCHASE_MAX_COST", 0, 2147483647);
  const reserve = envInt(env, "LIVING_WORLD_PURCHASE_RESERVE_GOLD", 0, 2147483647);
  const deadline = envInt(env, "LIVING_WORLD_PURCHASE_DEADLINE_UNIX", 1, 9007199254740991);
  const trial = env.LIVING_WORLD_PURCHASE_TRIAL_ID ?? "";
  const t: PurchaseTrial = { enabled: false, busy: false, outcome: "disabled", soul: soul ?? 0, spell: spell ?? 0, item: item ?? 0,
    cap: cap ?? 0, reserve: reserve ?? 0, deadline: deadline ?? 0, trial, travel: env.LIVING_WORLD_PURCHASE_TRAVEL_ENABLED === "1",
    travelUsed: false, lookupFailures: 0, retryAfter: null };
  if (env.LIVING_WORLD_NATIVE_EVIDENCE_ENABLED !== "1" || !validId(trial) || !soul || !spell || !item || cap === undefined ||
    reserve === undefined || !deadline || deadline <= now || deadline > now + 3600) return t;
  t.enabled = true;
  t.outcome = "waiting_for_demand_and_vendor";
  return t;
}

export function purchaseTrialState(ctx: AdapterContext, env: Env = process.env): PurchaseTrial | null {
  return bootState(ctx, "purchase-trial", () => loadPurchaseTrial(env, nowS(ctx)));
}

export async function purchaseTrialTick(ctx: AdapterContext, env: Env = process.env): Promise<void> {
  const t = purchaseTrialState(ctx, env);
  if (!t || !t.enabled || t.busy) return;
  const halt = (reason: string) => stop(t, "purchase_trial", reason);
  try {
    if (nowS(ctx) >= t.deadline) return halt("expired_without_attempt");
    const F = purchaseCaller(ctx);
    if (!sessions.boot(ctx) || F.busy) return;
    if (F.used) return halt("attempt_already_consumed");
    if (t.retryAfter !== null && nowS(ctx) < t.retryAfter) return;
    if (!sessions.enrolled(t.soul)) return halt("buyer_not_enrolled");
    const body = bodiesOf(ctx, [t.soul]).get(t.soul);
    if (!body) return;
    t.busy = true;
    const known = await read(ctx, body, "craft_inventory", { spell_id: t.spell });
    if (!known) return; // the body left or changed: the next tick looks again
    const recipe = (known.recipes as Recipe[] | undefined)?.[0];
    if (!recipe) return halt("recipe_unavailable");
    const output = recipe.output;
    const res = await get(`/native/purchase-demand?boot_id=${body.boot}&item_id=${output.item_id}&output_count=${output.count}` +
      `&buyer_soul_id=${t.soul}&character_guid=${body.guid}&generation=${body.generation}`, 7000);
    t.busy = false;
    if (!t.enabled) return;
    if (res.status !== 200) {
      t.lookupFailures += 1;
      log(`purchase_trial lookup_status=${res.status} failures=${t.lookupFailures}`);
      // GET has no native effects. Retry only transient failures; consent, movement and purchase remain one-shot.
      if ((res.status === 0 || res.status === 429 || res.status >= 500) && t.lookupFailures < 3) {
        t.retryAfter = nowS(ctx) + 15;
        return;
      }
      return halt("demand_lookup_unavailable");
    }
    t.lookupFailures = 0;
    t.retryAfter = null;
    if (nowS(ctx) >= t.deadline) return halt("expired_without_attempt");
    if (!current(ctx, body)) return halt("actor_changed");
    const response = res.json ?? {};
    const demand = response.demand as Json | null | undefined;
    if (!demand || typeof demand.demand_id !== "string") return; // no active shortage: do not create one
    if (!integer(demand.version, 1, Number.MAX_SAFE_INTEGER) || demand.item_id !== output.item_id) return halt("invalid_demand_response");
    if (response.buyer_available !== true) return;
    const quotes = await read(ctx, body, "reagent_quote", { spell_id: t.spell, item_id: t.item, max_cost: t.cap, reserve: t.reserve });
    if (quotes && t.enabled) {
      const where = { map: quotes.map_id as number, instance: quotes.instance_id as number };
      for (const q of (quotes.quotes as BuyQuote[]).slice(0, 32)) {
        if (buy(ctx, body, where, quotes.recipe as Recipe | null, quotes.skill_rank as number, q, t.spell, t.item, demand.demand_id,
          demand.version, t.cap, t.reserve, halt, env)) {
          if (t.enabled) { t.enabled = false; t.outcome = "attempt_pending"; }
          return;
        }
      }
    }
    if (t.travel && !t.travelUsed && t.deadline - nowS(ctx) >= 300 && ctx.has("reagent_travel")) {
      if (response.travel_headroom_available !== true) return;
      const ready = await read(ctx, body, "body_ready", {});
      if (!ready || ready.alive !== true || ready.in_combat !== false || ready.grouped !== false) return;
      // Claim before dispatch; uncertainty or restart never repeats the trip. Not purchase consent or completion.
      t.travelUsed = true;
      if (!markers.claim(`ai-mmo-reagent-travel-${t.trial}`)) return halt("travel_claim_unavailable");
      const trip = startReagentTravel(ctx, body, t.spell, t.item);
      t.outcome = "travel_sent_unacknowledged";
      if (trip) {
        void trip.handle.admitted.then((a) => log(`purchase_trial travel admitted=${a.admitted} reason=${a.native_reason ?? a.error ?? ""}`));
        void trip.handle.terminal.then((x) => log(`purchase_trial travel terminal=${x.phase} reason=${x.reason ?? ""}`));
      }
    }
  } catch (err) {
    console.error("[adapter] purchase_trial failed:", err);
    halt("native_api_unavailable");
  } finally {
    t.busy = false;
  }
}

// ---------- 27_production_trial.lua ------------------------------------------

interface ProductionTrial extends Trial {
  trial: string;
  soul: number;
  buyer: number;
  spell: number | "auto";
  buyerSpell: number;
  desired: number;
  reserve: number;
  deadline: number;
  handled: boolean;
}

export function loadProductionTrial(env: Env, now: number): ProductionTrial {
  const trial = env.LIVING_WORLD_PRODUCTION_TRIAL_ID ?? "";
  const soul = envInt(env, "LIVING_WORLD_PRODUCTION_SOUL_ID", 1, 4294967295);
  const buyer = envInt(env, "LIVING_WORLD_PRODUCTION_BUYER_SOUL_ID", 1, 4294967295);
  const auto = env.LIVING_WORLD_PRODUCTION_SPELL_ID === "auto";
  const spell = envInt(env, "LIVING_WORLD_PRODUCTION_SPELL_ID", 1, 4294967295);
  const buyerSpell = envInt(env, "LIVING_WORLD_PRODUCTION_BUYER_SPELL_ID", 1, 4294967295);
  const desired = envInt(env, "LIVING_WORLD_PRODUCTION_DESIRED_COUNT", 1, 20);
  const reserve = envInt(env, "LIVING_WORLD_PRODUCTION_REAGENT_RESERVE", 0, 100000);
  const deadline = envInt(env, "LIVING_WORLD_PRODUCTION_DEADLINE_UNIX", 1, 9007199254740991);
  const t: ProductionTrial = { enabled: false, busy: false, outcome: "disabled", trial, soul: soul ?? 0, buyer: buyer ?? 0,
    spell: auto ? "auto" : spell ?? 0, buyerSpell: buyerSpell ?? 0, desired: desired ?? 0, reserve: reserve ?? 0, deadline: deadline ?? 0,
    handled: false };
  if (env.LIVING_WORLD_NATIVE_EVIDENCE_ENABLED !== "1" || !validId(trial) || !soul || !buyer || soul === buyer ||
    (!auto && (!spell || !buyerSpell || !desired)) || reserve === undefined || !deadline || deadline <= now || deadline > now + 3600) return t;
  t.enabled = true;
  t.outcome = "waiting_for_eligible_participants";
  return t;
}

export function productionTrialState(ctx: AdapterContext, env: Env = process.env): ProductionTrial | null {
  return bootState(ctx, "production-trial", () => loadProductionTrial(env, nowS(ctx)));
}

/** needsOutput(customer, output): the buyer's recipe consumes exactly `desired` of the output and lacks at least one craft of it. */
async function needsOutput(ctx: AdapterContext, customer: Body, t: ProductionTrial, output: { item_id: number; count: number }): Promise<boolean> {
  const r = await readCraft(ctx, customer, t.buyerSpell);
  if (!r || r.recipe.spell_id !== t.buyerSpell) return false;
  const input = r.recipe.reagents.findIndex((i) => i.item_id === output.item_id && i.count === t.desired);
  if (input < 0) return false;
  return r.recipe.reagents[input]!.count - r.inventory[input]!.count >= output.count;
}

export async function productionTrialTick(ctx: AdapterContext, env: Env = process.env): Promise<void> {
  const t = productionTrialState(ctx, env);
  if (!t || !t.enabled || t.busy) return;
  const halt = (reason: string) => stop(t, "production_trial", reason);
  t.busy = true;
  let handedOff = false;
  try {
    if (nowS(ctx) >= t.deadline) return halt("expired_without_attempt");
    const F = productionCaller(ctx);
    if (!sessions.boot(ctx) || F.busy || itemDemandBusy(ctx)) return;
    // Startup registration is serialized: never consume the persistent marker while the cohort is being rebuilt.
    const state = sessions.status(ctx);
    if (state.cohort_size < 1 || state.targets !== state.cohort_size || state.fresh_acknowledged < state.cohort_size) return;
    if (F.used) return halt("attempt_already_consumed");
    if (!sessions.enrolled(t.soul) || !sessions.enrolled(t.buyer)) return halt("participant_not_enrolled");
    const bodies = bodiesOf(ctx, [t.soul, t.buyer]);
    const crafter = bodies.get(t.soul), customer = bodies.get(t.buyer);
    if (!crafter || !customer) return;
    if (!(await bodyReady(ctx, crafter, true))) return;
    if (t.spell === "auto") {
      // Classic substitution: the chain from the two bodies' data, by the rule the 3.3.5 Frostweave values satisfy.
      const [c, b] = [await knownRecipes(ctx, crafter), await knownRecipes(ctx, customer)];
      const chain = c && b ? deriveCraftChain(c.recipes, c.carried, b.recipes, b.carried, t.reserve) : null;
      if (!chain) return;
      setDerivedChain(ctx, chain);
      t.spell = chain.spell;
      t.buyerSpell = chain.buyerSpell;
      t.desired = chain.desired;
    }
    const spell = t.spell;
    const recipe = await readCraft(ctx, crafter, spell);
    if (!recipe) return;
    const output = recipe.recipe.output;
    if (!(await needsOutput(ctx, customer, t, output))) return halt("buyer_recipe_need_unconfirmed");
    const reserves: Record<number, number> = {};
    for (let i = 0; i < recipe.recipe.reagents.length; i++) {
      const input = recipe.recipe.reagents[i]!;
      if (recipe.inventory[i]!.count < input.count + t.reserve) return;
      reserves[input.item_id] = t.reserve;
    }
    t.outcome = "observing_buyer_demand";
    t.handled = false;
    const demandResult = async (bg: AdapterContext, result: Json | null) => {
      if (t.handled || !t.enabled) return;
      t.handled = true;
      if (nowS(bg) >= t.deadline) return halt("expired_without_attempt");
      if (!result || typeof result.remaining !== "number" || typeof result.version !== "number" || typeof result.demand_id !== "string" ||
        typeof result.expires_ms !== "number" || result.expires_ms <= nowS(bg) * 1000) return halt("demand_unconfirmed");
      if (result.remaining < output.count) return halt("no_uncovered_demand");
      if (!current(bg, crafter)) return halt("actor_changed");
      if (!(await bodyReady(bg, crafter, true))) return halt("crafter_busy_before_dispatch");
      if (!current(bg, customer) || !(await needsOutput(bg, customer, t, output))) return halt("buyer_recipe_need_changed");
      // Claim on disk before the dispatcher. A restart never rearms this trial.
      if (!markers.claim(`ai-mmo-production-${t.trial}`)) return halt("attempt_claim_unavailable");
      const fresh = await readCraft(bg, crafter, spell);
      if (!craft(bg, crafter, fresh, spell, result.demand_id, result.version, reserves, halt, env)) return halt("craft_preflight_rejected");
      if (t.enabled) { t.enabled = false; t.busy = false; t.outcome = "attempt_pending"; }
    };
    const guarded = (result: DemandResult) => {
      ctx.background("production-trial-demand", async (bg) => {
        try { await demandResult(bg, result as Json | null); } catch (err) { console.error(err); halt("native_api_unavailable"); }
      });
    };
    if (!(await publishItemDemand(ctx, customer.guid, output.item_id, t.desired, guarded))) return halt("demand_unavailable");
    handedOff = true;
    // A wall-clock watchdog outside the background set (it must not hold the runtime's settle()).
    const watchdog = setTimeout(() => { if (t.enabled && !t.handled) halt("demand_timeout"); }, 25_000);
    (watchdog as { unref?: () => void }).unref?.();
  } catch (err) {
    console.error("[adapter] production_trial failed:", err);
    halt("native_api_unavailable");
  } finally {
    // Busy until the demand callback (or its timeout) settles the attempt, as T.busy did.
    if (!handedOff) t.busy = false;
  }
}

// ---------- 38_recipe_demand_scheduler.lua -----------------------------------

interface SchedulerState {
  enabled: boolean;
  auto: boolean;
  recipes: number[];
  attempts: number;
  cursors: Map<number, number>;
  cursor: number;
  turn: number;
  priorityCursor: number;
  priorityPlayerCursor: number;
  hints: Array<{ soul_id: number; item_id: number }>;
  hintBoot: string | null;
  hintExpiry: number;
  hintPending: boolean;
  nextHints: number;
  ticking: boolean;
}

/** D.configure(ids): 1-16 distinct recipe ids, once. */
export function configureScheduler(s: SchedulerState, ids: unknown): boolean {
  if (s.enabled || !Array.isArray(ids) || ids.length < 1 || ids.length > 16) return false;
  const copy: number[] = [];
  for (const id of ids) {
    if (!integer(id, 1, 4294967295) || copy.includes(id)) return false;
    copy.push(id);
  }
  s.recipes = copy;
  s.enabled = true;
  return true;
}

export function loadScheduler(env: Env): SchedulerState {
  const s: SchedulerState = { enabled: false, auto: false, recipes: [], attempts: 0, cursors: new Map(), cursor: 0, turn: 0,
    priorityCursor: 0, priorityPlayerCursor: 0, hints: [], hintBoot: null, hintExpiry: 0, hintPending: false, nextHints: 0, ticking: false };
  const raw = env.LIVING_WORLD_RECIPE_DEMAND_POLICY ?? "";
  if (raw === "auto") {
    s.auto = true;
  } else if (raw.length > 0 && raw.length <= 4096) {
    try { configureScheduler(s, JSON.parse(raw)); } catch { /* an invalid policy keeps the scheduler off */ }
  }
  return s;
}

export function schedulerState(ctx: AdapterContext, env: Env = process.env): SchedulerState | null {
  const s = bootState(ctx, "recipe-scheduler", () => loadScheduler(env));
  if (s && s.auto && !s.enabled) {
    const chain = derivedChain(ctx);
    if (chain) configureScheduler(s, [chain.spell, chain.buyerSpell]);
  }
  return s;
}

/**
 * D.begin(p, preferredItem): one known craft's inputs (a recipe's reagent count ≤ 20, max over the configured
 * recipes, never their sum), one published observation; a hint cannot invent a requirement. Returns
 * [started, attempted]: a rejected transport attempt still consumes the tick.
 */
export async function beginRecipeDemand(ctx: AdapterContext, s: SchedulerState, guid: number, preferredItem?: number): Promise<[boolean, boolean]> {
  if (!s.enabled || itemDemandBusy(ctx) || !sessions.boot(ctx)) return [false, false];
  const body = capture(ctx, guid);
  if (!body) return [false, false];
  const r = await read(ctx, body, "craft_inventory", { recipe_ids: s.recipes });
  if (!r || !Array.isArray(r.recipes)) return [false, false];
  const counts = new Map<number, number>();
  const ranks = new Map<number, number>((r.skills as Array<{ skill_id: number; rank: number }>).map((x) => [x.skill_id, x.rank]));
  for (const recipe of r.recipes as Recipe[]) {
    if (!s.recipes.includes(recipe.spell_id) || !integer(recipe.skill_id, 1, 4294967295) || !integer(recipe.required_rank, 1, 450) ||
      !Array.isArray(recipe.reagents) || recipe.reagents.length > 8) return [false, false];
    if ((ranks.get(recipe.skill_id) ?? 0) < recipe.required_rank) continue;
    for (const x of recipe.reagents) {
      if (!integer(x.item_id, 1, 4294967295) || !integer(x.count, 1, 100000)) return [false, false];
      // One craft, not the sum of alternative recipes. Oversized needs are unsupported, not truncated.
      if (x.count <= 20) counts.set(x.item_id, Math.max(counts.get(x.item_id) ?? 0, x.count));
    }
  }
  const needs = [...counts].map(([item_id, count]) => ({ item_id, count })).sort((a, b) => a.item_id - b.item_id);
  // The durable per-actor catalog has a 16-item limit; never select an arbitrary subset.
  if (needs.length === 0 || needs.length > 16) return [false, false];
  const i = ((s.cursors.get(body.soul) ?? 0) % needs.length) + 1;
  let need: { item_id: number; count: number } | undefined = needs[i - 1];
  if (preferredItem !== undefined) {
    need = needs.find((row) => row.item_id === preferredItem);
    if (!need) return [false, false];
  }
  const started = await publishItemDemand(ctx, guid, need!.item_id, need!.count, () => {});
  if (started) {
    if (preferredItem === undefined) s.cursors.set(body.soul, i);
    s.attempts += 1;
  }
  return [started, true];
}

function refreshHints(ctx: AdapterContext, s: SchedulerState): void {
  const boot = sessions.boot(ctx);
  if (!boot || s.hintPending || nowS(ctx) < s.nextHints) return;
  s.hintPending = true;
  s.nextHints = nowS(ctx) + 30;
  ctx.background("owed-demand-hints", async (bg) => {
    try {
      const res = await get(`/native/owed-demand-hints?boot_id=${boot}`, 10_000);
      const result = res.json;
      if (res.status !== 200 || !result || result.boot_id !== boot || sessions.boot(bg) !== boot || result.observation_only !== true ||
        result.command_authorized !== false || !Array.isArray(result.hints) || result.hints.length > 50) return;
      const fresh: Array<{ soul_id: number; item_id: number }> = [];
      const seen = new Set<string>();
      for (const h of result.hints as Json[]) {
        if (typeof h !== "object" || !h || !integer(h.soul_id, 1, 4294967295) || !sessions.enrolled(h.soul_id) || !integer(h.item_id, 1, 4294967295)) return;
        const key = `${h.soul_id}:${h.item_id}`;
        if (seen.has(key)) return;
        seen.add(key);
        fresh.push({ soul_id: h.soul_id, item_id: h.item_id });
      }
      s.hints = fresh;
      s.hintBoot = boot;
      s.hintExpiry = nowS(bg) + 60;
    } finally {
      s.hintPending = false;
    }
  });
}

/** One 250 ms scheduler tick. */
export async function schedulerTick(ctx: AdapterContext, env: Env = process.env): Promise<void> {
  const s = schedulerState(ctx, env);
  if (!s || !s.enabled || itemDemandBusy(ctx) || s.ticking) return;
  s.ticking = true;
  try {
    refreshHints(ctx, s);
    const players = botsInWorld(ctx);
    const total = players.length;
    if (total === 0) return;
    const count = Math.min(total, SCAN_WINDOW);
    s.turn = (s.turn + 1) % 4;
    // At most one of four observation turns prioritizes an owed item; hints grant no stock or authority.
    if (s.turn === 0 && s.hints.length > 0 && s.hintBoot === sessions.boot(ctx) && nowS(ctx) < s.hintExpiry) {
      s.priorityCursor = (s.priorityCursor % s.hints.length) + 1;
      const wanted = s.hints[s.priorityCursor - 1]!;
      for (let i = 0; i < count; i++) {
        s.priorityPlayerCursor = (s.priorityPlayerCursor % total) + 1;
        const guid = players[s.priorityPlayerCursor - 1]!;
        if (soulOf(ctx, guid) === wanted.soul_id) {
          const [started, attempted] = await beginRecipeDemand(ctx, s, guid, wanted.item_id);
          if (started || attempted) return;
          break;
        }
      }
    }
    // Unenrolled bodies never consume a demand lease; publish at most one observation per tick.
    for (let i = 0; i < count; i++) {
      s.cursor = (s.cursor % total) + 1;
      const guid = players[s.cursor - 1]!;
      if (!capture(ctx, guid)) continue; // D.begin's synchronous identity gate, without an engine read
      const [started, attempted] = await beginRecipeDemand(ctx, s, guid);
      if (started || attempted) return;
    }
  } finally {
    s.ticking = false;
  }
}
