// F13 paid training, reagent purchase and single-cast production on protocol v2.
// Ports, step for step:
//   lua/scripts/20_craft_training.lua   train()   -> lease train_recipe
//   lua/scripts/22_reagent_purchase.lua buy()     -> lease buy_reagent
//   lua/scripts/26_craft_production.lua craft()   -> lease craft (patch 0010 finish observer)
// Each records the offer evidence, proposes and accepts the one-participant
// commitment, takes the single durable dispatch through the same
// /living-world/native/{training,purchase,production}/* stores the 3.3.5 realm
// posts to, rechecks the body, and only then enters the native call exactly
// once. A native call that was entered and did not return a receipt is
// `native_indeterminate` and is never retried. One attempt per configured trial
// (F.used), including uncertain transport.

import type { AdapterContext } from "../runtime.ts";
import { currentBoot, fenceFor, lease, type LeaseTerminal } from "../v2.ts";
import { current, echoes, equal, integer, post, read, uuid, validId, type Body, type Json } from "./common.ts";
import type { Recipe } from "./observation.ts";

export type Outcome = (outcome: string) => void;

interface CallerState {
  busy: boolean;
  used: boolean;
}

/** F.busy / F.used of one caller for this engine boot (a 3.3.5 script state lives for one Lua boot). */
function caller(ctx: AdapterContext, key: string): CallerState {
  return ctx.state<CallerState>(`professions-${key}:${currentBoot(ctx) ?? ""}`, () => ({ busy: false, used: false }));
}

export const trainingCaller = (ctx: AdapterContext) => caller(ctx, "training");
export const purchaseCaller = (ctx: AdapterContext) => caller(ctx, "purchase");
export const productionCaller = (ctx: AdapterContext) => caller(ctx, "production");

const nativeEvidence = (env: Record<string, string | undefined>) => env.LIVING_WORLD_NATIVE_EVIDENCE_ENABLED === "1";
const secondsMs = (ctx: AdapterContext) => Math.floor(ctx.now() / 1000) * 1000;

/** The body's current scope, for current()'s same-map, same-instance rule. */
async function scope(ctx: AdapterContext, body: Body): Promise<{ map: number; instance: number } | null> {
  const r = await read(ctx, body, "body_ready", {});
  return r && integer(r.map_id, 0, 0xffffffff) && integer(r.instance_id, 0, 0xffffffff) ? { map: r.map_id, instance: r.instance_id } : null;
}

/** One native lease to its terminal; null when it was never admitted or ended without a native receipt. */
async function nativeOnce(ctx: AdapterContext, body: Body, adapter: string, snapshot: string, expiresAt: number,
  params: Json): Promise<LeaseTerminal | null> {
  const fence = fenceFor(ctx, body.guid, { ttl_ms: Math.max(1, expiresAt - ctx.now()), snapshot });
  if (!fence) return null;
  fence.expires_at_ms = expiresAt;
  const handle = lease(ctx, { adapter, fence, params });
  const terminal = await handle.terminal;
  return terminal.synthetic ? null : terminal;
}

/** The commitment handshake shared by the three callers: evidence, propose, accept, dispatch. */
interface Handshake {
  prefix: "training" | "purchase" | "production";
  body: Body;
  trial: string;
  event: string;
  observed: number;
  offer: Json;
  terms: Json;
  intent: (issued: number) => Json;
  /** Production decodes structured rejections; the other two report `unconfirmed`. */
  structured: boolean;
  sameScope: () => Promise<boolean>;
}

const REJECTIONS = new Set(["evidence_missing", "evidence_integrity", "profession_not_preferred", "offer_stale_or_unfunded",
  "evidence_scope", "body_changed", "event_reused", "stale_evidence", "agreement_missing", "agreement_integrity", "consent_changed",
  "offer_identity_changed", "offer_after_dispatch", "result_mismatch", "proposal_outside_trial", "unsupported_transition", "actor_changed"]);

class Stop extends Error {
  constructor(readonly outcome: string) { super(outcome); }
}

async function send(h: Handshake, path: string, body: Json): Promise<Json> {
  const res = await post(`/native/${h.prefix}/${path}`, body);
  if (res.status !== 200) {
    if (h.structured) {
      const code = res.json?.code, stage = res.json?.stage;
      if (typeof code === "string" && REJECTIONS.has(code) && stage === path && integer(res.status, 400, 599)) {
        throw new Stop(`transport_${path}_http_${res.status}_${code}`);
      }
      throw new Stop("transport_unconfirmed");
    }
    throw new Stop("unconfirmed");
  }
  if (h.structured && (typeof res.json !== "object" || res.json === null)) throw new Stop("transport_unconfirmed");
  return res.json ?? {};
}

/** Through dispatch; returns the authorized intent. */
async function handshake(ctx: AdapterContext, h: Handshake): Promise<Json> {
  const { body, trial } = h;
  await send(h, "evidence", h.offer);
  if (!current(ctx, body) || !(await h.sameScope())) throw new Stop("actor_changed");
  const proposed = await send(h, "propose", { commitment_id: trial, source_event_id: h.event, participants: [body.soul], terms: h.terms,
    deadline_ms: h.observed + 30000 });
  if (proposed.state !== "proposed" || proposed.version !== 0) throw new Stop("proposal_unconfirmed");
  const accepted = await send(h, "accept", { operation_id: uuid(), commitment_id: trial, expected_version: 0, actor_soul_id: body.soul,
    evidence_id: h.event, action: "accept" });
  if (!current(ctx, body) || !(await h.sameScope()) || accepted.state !== "accepted" || accepted.version !== 1) throw new Stop("consent_unconfirmed");
  const intent = h.intent(secondsMs(ctx));
  const dispatched = await send(h, "dispatch", intent);
  if (h.structured ? dispatched.command_authorized !== true || dispatched.duplicate !== false || !equal(dispatched.intent, intent)
    : !echoes(dispatched, intent)) throw new Stop("dispatch_not_authorized");
  if (!current(ctx, body) || !(await h.sameScope()) || ctx.now() >= intent.expires_ms) throw new Stop("dispatch_expired");
  return intent;
}

async function settle(h: Handshake, kind: string, operation: string, receipt: Json, success: string): Promise<string> {
  await send(h, "evidence", { kind, event_id: operation, receipt });
  const settled = await send(h, "settle", { receipt_id: uuid(), receipt });
  return settled.state === "fulfilled" ? success : "settlement_unconfirmed";
}

function run(ctx: AdapterContext, state: CallerState, label: string, work: (bg: AdapterContext) => Promise<string>, callback: Outcome): void {
  state.busy = true;
  state.used = true; // one attempt per configured trial, including uncertain transport
  ctx.background(label, async (bg) => {
    let outcome = "unconfirmed";
    try {
      outcome = await work(bg);
    } catch (err) {
      outcome = err instanceof Stop ? err.outcome : "native_indeterminate";
      if (!(err instanceof Stop)) console.error(`[adapter] ${label} failed:`, err);
    } finally {
      state.busy = false;
    }
    callback(outcome);
  });
}

// ---------- 20_craft_training.lua --------------------------------------------

/** A trainer_quote row (QuoteCraftRecipe). */
export interface TrainQuote {
  trainer_guid: number;
  trainer_entry: number;
  spell_id: number;
  skill_id: number;
  quoted_cost: number;
  money_before: number;
  attempted: boolean;
  learned: boolean;
}

/**
 * F.train(player, trainer, spell, maxCost, reserve, callback). `quote` is the trainer_quote row for that trainer and
 * `where` the body's map and instance at that observation. Returns whether the one attempt started.
 */
export function train(ctx: AdapterContext, body: Body, where: { map: number; instance: number }, quote: TrainQuote, spell: number,
  maxCost: number, reserve: number, callback: Outcome, env: Record<string, string | undefined> = process.env): boolean {
  const st = trainingCaller(ctx);
  const trial = env.LIVING_WORLD_TRAINING_TRIAL_ID ?? "";
  if (st.busy || st.used || !validId(trial) || !nativeEvidence(env) || typeof callback !== "function" || !integer(spell, 1, 4294967295) ||
    !integer(maxCost, 0, 2147483647) || !integer(reserve, 0, 2147483647) || !current(ctx, body)) return false;
  const q = quote;
  if (!q || q.attempted !== false || q.learned !== false || q.spell_id !== spell || !integer(q.skill_id, 1, 4294967295) ||
    !integer(q.quoted_cost, 0, maxCost) || !integer(q.money_before, q.quoted_cost + reserve, 2147483647)) return false;
  const event = uuid(), operation = uuid();
  const observed = secondsMs(ctx);
  const identity = () => ({ operation_id: operation, commitment_id: trial, boot_id: body.boot, expected_version: 1, soul_id: body.soul,
    character_guid: body.guid, generation: body.generation, trainer_guid: q.trainer_guid, spell_id: spell, skill_id: q.skill_id });
  run(ctx, st, "craft-training", async (bg) => {
    const h: Handshake = {
      prefix: "training", body, trial, event, observed, structured: false,
      offer: { kind: "craft_training_offer", event_id: event, commitment_id: trial, decision: "train", boot_id: body.boot, soul_id: body.soul,
        character_guid: body.guid, generation: body.generation, trainer_guid: q.trainer_guid, spell_id: spell, skill_id: q.skill_id,
        observed_ms: observed, quoted_cost: q.quoted_cost, money_before: q.money_before, max_cost: maxCost, reserve_gold: reserve,
        attempted: false, learned: false },
      terms: { kind: "training", spell_id: spell, skill_id: q.skill_id, max_cost: maxCost, reserve_gold: reserve },
      intent: (issued) => ({ ...identity(), issued_ms: issued, expires_ms: observed + 30000, quoted_cost: q.quoted_cost, max_cost: maxCost,
        reserve_gold: reserve }),
      sameScope: async () => { const s = await scope(bg, body); return !!s && s.map === where.map && s.instance === where.instance; },
    };
    const intent = await handshake(bg, h);
    // A fresh quote at the same trainer, then the native call once (the lease fence rechecks it at admission).
    const params = { trainer_guid: q.trainer_guid, spell_id: spell, max_cost: maxCost, reserve };
    const fresh = await read(bg, body, "trainer_quote", params);
    const now = (fresh?.quotes as TrainQuote[] | undefined)?.find((x) => x.trainer_guid === q.trainer_guid);
    if (!fresh || !now || typeof fresh.snapshot !== "string" || now.quoted_cost !== q.quoted_cost || now.skill_id !== q.skill_id ||
      now.spell_id !== spell || now.attempted !== false || now.learned !== false) return "native_indeterminate";
    const terminal = await nativeOnce(bg, body, "train_recipe", fresh.snapshot, intent.expires_ms, params);
    const result = terminal?.phase === "completed" ? terminal.receipt : null;
    if (!result) return "native_indeterminate";
    const r = { ...identity(), format: "native-craft-training-v1", observed_ms: secondsMs(bg), attempted: result.attempted, known_before: false,
      learned: result.learned, quoted_cost: result.quoted_cost, money_before: result.money_before, money_after: result.money_after };
    return settle(h, "craft_training_result", operation, r, "learned_and_paid");
  }, callback);
  return true;
}

// ---------- 22_reagent_purchase.lua ------------------------------------------

/** A reagent_quote row (QuoteCraftReagent). */
export interface BuyQuote {
  vendor_guid: number;
  vendor_entry: number;
  spell_id: number;
  item_id: number;
  vendor_slot: number;
  buy_count: number;
  owned_before: number;
  quoted_cost: number;
  money_before: number;
  attempted: boolean;
}

/** F.buy(player, vendor, spell, item, demandId, demandVersion, maxCost, reserve, callback); `recipe`/`rank` from the same reagent_quote read. */
export function buy(ctx: AdapterContext, body: Body, where: { map: number; instance: number }, recipe: Recipe | null, rank: number,
  quote: BuyQuote, spell: number, item: number, demandId: string, demandVersion: number, maxCost: number, reserve: number,
  callback: Outcome, env: Record<string, string | undefined> = process.env): boolean {
  const st = purchaseCaller(ctx);
  const trial = env.LIVING_WORLD_PURCHASE_TRIAL_ID ?? "";
  if (st.busy || st.used || !validId(trial) || !nativeEvidence(env) || typeof callback !== "function" || !validId(demandId) ||
    !integer(demandVersion, 1, 9007199254740991) || !integer(item, 1, 4294967295) || !integer(spell, 1, 4294967295) ||
    !integer(maxCost, 0, 2147483647) || !integer(reserve, 0, 2147483647) || !current(ctx, body)) return false;
  const q = quote;
  if (!q || !recipe || q.attempted !== false || q.spell_id !== spell || q.item_id !== item || !integer(q.vendor_slot, 0, 4095) ||
    !integer(q.buy_count, 1, 20) || !integer(q.owned_before, 0, 100000) || !integer(rank, 1, 450) || !integer(q.quoted_cost, 0, maxCost) ||
    !integer(q.money_before, q.quoted_cost + reserve, 2147483647)) return false;
  let needed = 0;
  for (const input of recipe.reagents ?? []) {
    if (input.item_id === item) {
      if (needed !== 0 || !integer(input.count, 1, 100000)) return false;
      needed = input.count;
    }
  }
  if (needed === 0 || q.owned_before + q.buy_count > needed) return false;
  const event = uuid(), operation = uuid();
  const observed = secondsMs(ctx);
  const identity = () => ({ operation_id: operation, commitment_id: trial, boot_id: body.boot, expected_version: 1, soul_id: body.soul,
    character_guid: body.guid, generation: body.generation, vendor_guid: q.vendor_guid, spell_id: spell, item_id: item, vendor_slot: q.vendor_slot });
  run(ctx, st, "reagent-purchase", async (bg) => {
    const h: Handshake = {
      prefix: "purchase", body, trial, event, observed, structured: false,
      offer: { kind: "reagent_purchase_offer", event_id: event, commitment_id: trial, decision: "buy_reagent", boot_id: body.boot,
        soul_id: body.soul, character_guid: body.guid, generation: body.generation, vendor_guid: q.vendor_guid, vendor_slot: q.vendor_slot,
        spell_id: spell, item_id: item, recipe, skill_rank: rank, buy_count: q.buy_count, owned_before: q.owned_before, needed_count: needed,
        demand_id: demandId, demand_version: demandVersion, observed_ms: observed, quoted_cost: q.quoted_cost, money_before: q.money_before,
        max_cost: maxCost, reserve_gold: reserve, attempted: false },
      terms: { kind: "reagent_purchase", spell_id: spell, item_id: item, buy_count: q.buy_count, needed_count: needed, max_cost: maxCost,
        reserve_gold: reserve },
      intent: (issued) => ({ ...identity(), issued_ms: issued, expires_ms: observed + 30000, buy_count: q.buy_count, needed_count: needed,
        owned_before: q.owned_before, quoted_cost: q.quoted_cost, max_cost: maxCost, reserve_gold: reserve }),
      sameScope: async () => { const s = await scope(bg, body); return !!s && s.map === where.map && s.instance === where.instance; },
    };
    const intent = await handshake(bg, h);
    const params = { vendor_guid: q.vendor_guid, spell_id: spell, item_id: item, max_cost: maxCost, reserve };
    const fresh = await read(bg, body, "reagent_quote", params);
    const freshRecipe = fresh?.recipe as Recipe | null | undefined;
    const now = (fresh?.quotes as BuyQuote[] | undefined)?.find((x) => x.vendor_guid === q.vendor_guid);
    if (!fresh || !freshRecipe || !now || typeof fresh.snapshot !== "string" || freshRecipe.skill_id !== recipe.skill_id ||
      freshRecipe.output.item_id !== recipe.output.item_id || freshRecipe.output.count !== recipe.output.count || now.attempted !== false ||
      (["quoted_cost", "spell_id", "item_id", "vendor_slot", "buy_count", "owned_before"] as const).some((k) => now[k] !== q[k])) {
      return "native_indeterminate";
    }
    const terminal = await nativeOnce(bg, body, "buy_reagent", fresh.snapshot, intent.expires_ms, params);
    const result = terminal?.phase === "completed" ? terminal.receipt : null;
    if (!result) return "native_indeterminate";
    const r = { ...identity(), format: "native-reagent-purchase-v1", observed_ms: secondsMs(bg), attempted: result.attempted,
      buy_count: result.buy_count, owned_before: result.owned_before, owned_after: result.owned_after, quoted_cost: result.quoted_cost,
      money_before: result.money_before, money_after: result.money_after };
    return settle(h, "reagent_purchase_result", operation, r, "purchased_and_paid");
  }, callback);
  return true;
}

// ---------- 26_craft_production.lua ------------------------------------------

/** craft_inventory {spell_id} as 26_craft_production.lua's pcall read it: recipe, rank, carried reagents and output. */
export interface CraftRead {
  recipe: Recipe;
  rank: number;
  inventory: Array<{ item_id: number; count: number }>;
  outputBefore: number;
  map: number;
  instance: number;
  snapshot: string;
}

export async function readCraft(ctx: AdapterContext, body: Body, spell: number): Promise<CraftRead | null> {
  const r = await read(ctx, body, "craft_inventory", { spell_id: spell });
  const recipe = (r?.recipes as Recipe[] | undefined)?.[0];
  if (!r || !recipe || typeof r.snapshot !== "string") return null;
  const carried = new Map<number, number>((r.carried as Array<{ item_id: number; count: number }>).map((c) => [c.item_id, c.count]));
  const rank = (r.skills as Array<{ skill_id: number; rank: number }>).find((s) => s.skill_id === recipe.skill_id)?.rank;
  return { recipe, rank: rank ?? 0, inventory: recipe.reagents.map((v) => ({ item_id: v.item_id, count: carried.get(v.item_id) ?? 0 })),
    outputBefore: carried.get(recipe.output.item_id) ?? 0, map: r.map_id, instance: r.instance_id, snapshot: r.snapshot };
}

/**
 * F.craft(player, spell, demandId, demandVersion, reserves, callback). `read` is this body's fresh craft_inventory
 * observation (the Lua pcall block). Returns whether the one attempt started.
 */
export function craft(ctx: AdapterContext, body: Body, observed: CraftRead | null, spell: number, demandId: string, demandVersion: number,
  reserves: Record<number, number>, callback: Outcome, env: Record<string, string | undefined> = process.env): boolean {
  const st = productionCaller(ctx);
  const trial = env.LIVING_WORLD_PRODUCTION_TRIAL_ID ?? "";
  if (st.busy || st.used || !validId(trial) || !validId(demandId) || !nativeEvidence(env) || typeof callback !== "function" ||
    !integer(spell, 1, 4294967295) || !integer(demandVersion, 1, 9007199254740991) || typeof reserves !== "object" || reserves === null ||
    !current(ctx, body) || !observed) return false;
  const { recipe, rank, inventory, outputBefore } = observed;
  if (recipe.spell_id !== spell || !integer(recipe.skill_id, 1, 4294967295) || !integer(rank, 1, 450) || !integer(recipe.required_rank, 1, rank) ||
    !integer(outputBefore, 0, 100000) || !integer(recipe.output.item_id, 1, 4294967295) || !integer(recipe.output.count, 1, 100000) ||
    outputBefore + recipe.output.count > 100000 || inventory.length < 1 || inventory.length > 8) return false;
  const inputs: Array<{ item_id: number; count: number; reserve: number }> = [];
  const seen = new Set<number>();
  for (let i = 0; i < recipe.reagents.length; i++) {
    const v = recipe.reagents[i]!;
    const reserve = reserves[v.item_id] ?? 0;
    if (!integer(v.item_id, 1, 4294967295) || seen.has(v.item_id) || v.item_id === recipe.output.item_id || !integer(v.count, 1, 100000) ||
      !integer(reserve, 0, 100000) || !integer(inventory[i]?.count, v.count + reserve, 100000)) return false;
    seen.add(v.item_id);
    inputs.push({ item_id: v.item_id, count: v.count, reserve });
  }
  for (const id of Object.keys(reserves)) if (!seen.has(Number(id))) return false;
  const event = uuid(), operation = uuid();
  const observedMs = secondsMs(ctx);
  const terms = { kind: "craft_production", spell_id: spell, skill_id: recipe.skill_id, demand_id: demandId, demand_version: demandVersion,
    inputs, output: { item_id: recipe.output.item_id, count: recipe.output.count } };
  const identity = () => ({ operation_id: operation, commitment_id: trial, boot_id: body.boot, soul_id: body.soul, character_guid: body.guid,
    generation: body.generation, expected_version: 1, spell_id: spell, skill_id: recipe.skill_id });
  run(ctx, st, "craft-production", async (bg) => {
    const h: Handshake = {
      prefix: "production", body, trial, event, observed: observedMs, structured: true,
      offer: { kind: "craft_production_offer", event_id: event, commitment_id: trial, decision: "craft", boot_id: body.boot, soul_id: body.soul,
        character_guid: body.guid, generation: body.generation, observed_ms: observedMs, terms, known_recipe: true, skill_rank: rank,
        required_rank: recipe.required_rank, inventory, attempted: false },
      terms,
      intent: (issued) => ({ ...identity(), issued_ms: issued, expires_ms: observedMs + 30000, demand_id: demandId, demand_version: demandVersion,
        inputs, output: terms.output }),
      sameScope: async () => { const s = await scope(bg, body); return !!s && s.map === observed.map && s.instance === observed.instance; },
    };
    const intent = await handshake(bg, h);
    // The same recipe, skill and inventory before casting; the craft fence rechecks them at admission.
    const fresh = await readCraft(bg, body, spell);
    if (!fresh || !equal(fresh.recipe, recipe) || fresh.rank !== rank || fresh.outputBefore !== outputBefore ||
      fresh.inventory.some((s, i) => s.count !== inventory[i]!.count)) return "native_indeterminate";
    const terminal = await nativeOnce(bg, body, "craft", fresh.snapshot, intent.expires_ms, { spell_id: spell, trial_id: trial });
    // Native exceptions, nil returns, lost results and an unfinished cast at the deadline are never retried.
    if (!terminal || (terminal.phase !== "completed" && terminal.phase !== "failed") || !current(bg, body)) return "native_indeterminate";
    if (terminal.phase === "failed" || terminal.receipt.cast !== "succeeded") return "cast_failed";
    const receipt: Json = { ...identity(), format: "native-craft-production-v1", observed_ms: secondsMs(bg), attempted: true, cast_succeeded: true,
      skill_before: rank, inputs: [] };
    const after = terminal.receipt;
    const skillAfter = after.skill_after;
    if (!integer(skillAfter, rank, Math.min(rank + 1, 450))) return "inventory_unreconciled";
    receipt.skill_after = skillAfter;
    const carried = new Map<number, number>((after.inputs_after as Array<{ item_id: number; count: number }> | undefined ?? []).map((c) => [c.item_id, c.count]));
    for (let i = 0; i < inputs.length; i++) {
      const v = inputs[i]!;
      const left = carried.get(v.item_id);
      if (!integer(left, v.reserve, 100000) || inventory[i]!.count - left !== v.count) return "inventory_unreconciled";
      receipt.inputs.push({ item_id: v.item_id, before: inventory[i]!.count, after: left });
    }
    const output = after.output_after as { item_id?: number; count?: number } | undefined;
    if (!output || output.item_id !== recipe.output.item_id || !integer(output.count, 0, Number.MAX_SAFE_INTEGER) ||
      output.count - outputBefore !== recipe.output.count) return "inventory_unreconciled";
    receipt.output = { item_id: recipe.output.item_id, before: outputBefore, after: output.count };
    return settle(h, "craft_production_result", operation, receipt, "crafted_and_reconciled");
  }, callback);
  return true;
}
