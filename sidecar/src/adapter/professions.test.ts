// F13/F14 on protocol v2. Ports the decision assertions of lua/tests/{profession_preferences,
// profession_observation,profession_replenishment,item_demand,demand_refresh,craft_training,training_trial,
// reagent_purchase,purchase_trial,craft_production,production_trial,recipe_demand_scheduler,
// recipe_demand_priority}_test.lua onto the sidecar controllers and a fake engine.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { setPoolForTests } from "../db.ts";
import { nativeSessionStatus as sessionStatus, sessionCohort } from "./controllers/native-sessions.ts";
import { featureRoutes } from "./feature-routes.ts";
import { capture, type Body } from "./professions/common.ts";
import { beginPreference, professionSnapshot, replenishment } from "./professions/observation.ts";
import { buy, craft, productionCaller, readCraft, train, trainingCaller } from "./professions/production.ts";
import { beginRecipeDemand, configureScheduler, demandRefreshTick, deriveCraftChain, loadDemandRefresh, loadProductionTrial,
  loadScheduler, loadTrainingTrial, productionTrialState, productionTrialTick, purchaseTrialState, purchaseTrialTick,
  trainingTrialState, trainingTrialTick } from "./professions/trials.ts";
import { BOOT, FakeEngine, lookupStub } from "./test-engine.ts";
import { worldView } from "./world-state.ts";

const TRIAL = "11111111-1111-4111-8111-111111111111";
const DEMAND = "22222222-2222-4222-8222-222222222222";
const original = { ...featureRoutes };
const originalCohort = sessionCohort.souls;
const originalEnv = { ...process.env };
let markerDir = "";

beforeEach(() => {
  markerDir = mkdtempSync(join(tmpdir(), "craft-markers-"));
  process.env.AI_MMO_SIDECAR_ONCE_DIR = markerDir;
});
afterEach(() => {
  setPoolForTests(null);
  Object.assign(featureRoutes, original);
  sessionCohort.souls = originalCohort;
  process.env = { ...originalEnv };
  rmSync(markerDir, { recursive: true, force: true });
});

type Handler = (body: any) => { status?: number; json?: unknown };
interface Call { path: string; body: any }

function livingRoute(calls: Call[], handlers: Record<string, Handler>, souls: Record<number, number> = {}): Hono {
  const route = new Hono();
  route.all("/*", async (c) => {
    const path = c.req.path;
    const body = c.req.method === "POST" ? await c.req.json() : Object.fromEntries(new URL(c.req.url).searchParams);
    if (path === "/native/boot") return c.json({ boot_id: BOOT });
    if (path === "/native/session") return c.json({ result: "update" });
    if (path === "/native/cohort") {
      return c.json({ boot_id: BOOT, members: Object.entries(souls).map(([guid, soul]) => ({ soul_id: soul, character_guid: Number(guid) })) });
    }
    calls.push({ path, body });
    const h = handlers[path];
    if (!h) return c.json({ error: "unhandled" }, 404);
    const r = h(body);
    return c.json((r.json ?? {}) as object, (r.status ?? 200) as 200);
  });
  return route;
}

/** A booted fake engine with confirmed, enrolled bot bodies (guid -> soul). */
async function setup(souls: Record<number, number>, handlers: Record<string, Handler> = {}, env: Record<string, string> = {}) {
  // The controller's first world.snapshot loads each trial from the environment, as the 3.3.5 script load did.
  Object.assign(process.env, env);
  const e = new FakeEngine();
  const calls: Call[] = [];
  featureRoutes.playerbot = lookupStub(souls);
  const guids = Object.keys(souls).map(Number);
  await e.boot(guids.map((guid) => ({ guid, generation: 1, native: 5 })), Object.values(souls));
  featureRoutes.livingWorld = livingRoute(calls, handlers, souls);
  await e.pump();
  for (const guid of guids) await e.session(guid, 1, 5, true);
  await e.pump();
  // GetPlayersInWorld() without a world.snapshot event, so no controller timer loads a trial from process.env first.
  worldView(e.ctx).current = { at: e.now(), humans: [], creatures: [],
    bots: guids.map((guid) => ({ guid, name: `Body${guid}`, is_bot: true, generation: 1 }) as never) };
  const body = (guid: number) => capture(e.ctx, guid)!;
  /** The cohort manifest and verified mappings the production trial waits for (N.status()). */
  const manifest = async () => {
    for (let round = 0; round < 3; round++) {
      e.advance(11_000);
      for (const guid of guids) await e.session(guid, 1, 5, true);
      await e.pump();
    }
  };
  return { manifest, e, calls, handlers, body, paths: () => calls.map((c) => c.path), run: <T>(p: Promise<T>) => drive(e, p) };
}

/** Await sidecar work that waits on engine answers, answering them meanwhile. */
async function drive<T>(e: FakeEngine, p: Promise<T>): Promise<T> {
  let done = false;
  const settled = p.finally(() => { done = true; });
  for (let i = 0; i < 200 && !done; i++) await e.pump(5);
  return settled;
}

const recipe = (spell = 2331) => ({ spell_id: spell, skill_id: 171, required_rank: 25, output: { item_id: 2455, count: 1 },
  reagents: [{ item_id: 3371, count: 1 }] });

describe("observation and demand (16, 17, 18)", () => {
  test("snapshot: tracked stock, protected reserves, owned output needs a reserve, supply-only", async () => {
    const h = await setup({ 70: 7 });
    let tradeable = [{ item_id: 2840, count: 5 }];
    h.e.readers.craft_inventory = (p: any) => ({
      recipes: p.recipe_ids.includes(2663) ? [{ spell_id: 2663, skill_id: 164, required_rank: 1, output: { item_id: 2853, count: 1 },
        reagents: [{ item_id: 2840, count: 2 }] }] : [],
      skills: p.recipe_ids.includes(2663) ? [{ skill_id: 164, rank: 25 }] : [], tradeable, carried: [] });
    const s = await h.run(professionSnapshot(h.e.ctx, h.body(70), [2663], { 2840: 3 }));
    expect(s!.recipes).toHaveLength(1);
    expect(s!.inventory).toEqual([{ item_id: 2840, count: 5 }]);
    expect(s!.reserves).toEqual([{ item_id: 2840, count: 3 }, { item_id: 2853, count: 0 }]); // absent output: nothing to protect
    tradeable = [{ item_id: 2840, count: 5 }, { item_id: 2853, count: 8 }];
    expect(await h.run(professionSnapshot(h.e.ctx, h.body(70), [2663], { 2840: 3 }))).toBeNull(); // owned output requires a reserve
    expect((await h.run(professionSnapshot(h.e.ctx, h.body(70), [2663], { 2840: 3, 2853: 2 })))!.reserves[1]).toEqual({ item_id: 2853, count: 2 });
    tradeable = [{ item_id: 2840, count: 5 }];
    expect(await h.run(professionSnapshot(h.e.ctx, h.body(70), [2663], {}))).toBeNull(); // missing reserves never default to spendable
    expect(await h.run(professionSnapshot(h.e.ctx, h.body(70), [2663, 2663], { 2840: 0 }))).toBeNull();
    const supply = await h.run(professionSnapshot(h.e.ctx, h.body(70), [], { 2840: 2 }, [2840]));
    expect(supply!.recipes).toHaveLength(0);
    expect(supply!.inventory[0]!.count).toBe(5);
    expect(await h.run(professionSnapshot(h.e.ctx, h.body(70), [], {}, [2840]))).toBeNull(); // supply requires explicit reserves
    expect(await h.run(professionSnapshot(h.e.ctx, h.body(70), [], {}, []))).toBeNull();
    expect(await h.run(professionSnapshot(h.e.ctx, h.body(70), [], {}, Array.from({ length: 17 }, (_, i) => i + 1)))).toBeNull();
    expect(await h.run(professionSnapshot(h.e.ctx, h.body(70), [], { 2840: 0 }, [0]))).toBeNull();
  });

  test("replenishment: usable shortages only, banked stock counts, bounded targets", async () => {
    const h = await setup({ 70: 7 });
    const held: Record<number, [number, boolean]> = { 118: [2, true], 119: [0, false], 120: [9, true] };
    h.e.readers.item_holdings = (p: any) => ({ item_id: p.item_id, count: held[p.item_id]![0], count_with_bank: held[p.item_id]![0],
      usable: held[p.item_id]![1], money: 0 });
    const demand = await h.run(replenishment(h.e.ctx, h.body(70), [{ item_id: 118, desired_count: 5 }, { item_id: 119, desired_count: 5 },
      { item_id: 120, desired_count: 5 }]));
    expect(demand).toHaveLength(1);
    expect(demand![0]).toMatchObject({ item_id: 118, remaining: 3, inventory_already_credited: true });
    expect(await h.run(replenishment(h.e.ctx, h.body(70), [{ item_id: 118, desired_count: 21 }]))).toBeNull();
    expect(await h.run(replenishment(h.e.ctx, h.body(70), [{ item_id: 118, desired_count: 1 }, { item_id: 118, desired_count: 1 }]))).toBeNull();
  });

  test("profession preferences: two known professions from a stable soul offset, once", async () => {
    process.env.LIVING_WORLD_PROFESSION_PREFERENCES_ENABLED = "1";
    const h = await setup({ 70: 7 }, {
      "/souls/7/profession-preferences": () => ({ json: { soul_id: 7, version: 0 } }),
      "/native/profession-preference": () => ({ json: { version: 1 } }),
    });
    h.e.readers.craft_inventory = () => ({ recipes: [], skills: [], tradeable: [], carried: [],
      skill_values: [{ skill_id: 164, rank: 10 }, { skill_id: 171, rank: 0 }, { skill_id: 186, rank: 30 }, { skill_id: 197, rank: 1 }] });
    expect(beginPreference(h.e.ctx, 70)).toBe(true);
    await h.e.pump();
    const req = h.calls.find((c) => c.path === "/native/profession-preference")!.body;
    // known = [164, 186, 197]; offset = 7 % 3 = 1 -> [186, 197]
    expect(req).toMatchObject({ soul_id: 7, character_guid: 70, expected_version: 0, preferred_skills: [186, 197] });
    expect(beginPreference(h.e.ctx, 70)).toBe(false); // done
  });
});

describe("demand refresh (19)", () => {
  test("explicit 1-4 soul cohort, defaults off, bounded target", () => {
    expect(loadDemandRefresh({}, 1000).enabled).toBe(false);
    const env = { LIVING_WORLD_DEMAND_REFRESH_ENABLED: "1", LIVING_WORLD_DEMAND_SOUL_IDS: "7,8", LIVING_WORLD_DEMAND_ITEM_ID: "118",
      LIVING_WORLD_DEMAND_TARGET_COUNT: "5" };
    const d = loadDemandRefresh(env, 1000);
    expect(d).toMatchObject({ enabled: true, cohort: [7, 8], item: 118, target: 5, deadline: 1900 });
    for (const ids of ["7,7", "7,,8", "7,8,9,10,11", "7,", " 7", "0"]) {
      expect(loadDemandRefresh({ ...env, LIVING_WORLD_DEMAND_SOUL_IDS: ids }, 1000).enabled).toBe(false);
    }
    expect(loadDemandRefresh({ ...env, LIVING_WORLD_DEMAND_TARGET_COUNT: "21" }, 1000).enabled).toBe(false);
  });

  test("round robin over enrolled confirmed bodies; busy and deadline stop it", async () => {
    const h = await setup({ 70: 7, 80: 8 }, {
      "/souls/7/item-demand/118": () => ({ json: { soul_id: 7, item_id: 118, version: 0 } }),
      "/souls/8/item-demand/118": () => ({ json: { soul_id: 8, item_id: 118, version: 0 } }),
      "/native/item-demand": (b) => ({ json: { version: b.expected_version + 1 } }),
    });
    h.e.readers.item_holdings = () => ({ item_id: 118, count: 0, count_with_bank: 0, usable: true, money: 0 });
    const env = { LIVING_WORLD_DEMAND_REFRESH_ENABLED: "1", LIVING_WORLD_DEMAND_SOUL_IDS: "7,8", LIVING_WORLD_DEMAND_ITEM_ID: "118",
      LIVING_WORLD_DEMAND_TARGET_COUNT: "5" };
    demandRefreshTick(h.e.ctx, env);
    await h.e.pump();
    demandRefreshTick(h.e.ctx, env);
    await h.e.pump();
    const sent = h.calls.filter((c) => c.path === "/native/item-demand").map((c) => [c.body.soul_id, c.body.item_id, c.body.desired_count]);
    expect(sent).toEqual([[7, 118, 5], [8, 118, 5]]);
    const slot = h.e.ctx.state<{ busy: boolean }>("item-demand", () => ({ busy: false }));
    slot.busy = true; // the shared AI_MMO.item_demand busy slot
    demandRefreshTick(h.e.ctx, env);
    slot.busy = false;
    await h.e.pump();
    expect(h.paths().filter((p) => p === "/native/item-demand")).toHaveLength(2);
    h.e.advance(900_000);
    demandRefreshTick(h.e.ctx, env);
    await h.e.pump();
    expect(h.paths().filter((p) => p === "/native/item-demand")).toHaveLength(2);
  });
});

function trainingEnv() {
  return { LIVING_WORLD_NATIVE_EVIDENCE_ENABLED: "1", LIVING_WORLD_TRAINING_TRIAL_ID: TRIAL, LIVING_WORLD_TRAINING_SOUL_ID: "7",
    LIVING_WORLD_TRAINING_SPELL_ID: "2330", LIVING_WORLD_TRAINING_MAX_COST: "100", LIVING_WORLD_TRAINING_RESERVE_GOLD: "50",
    LIVING_WORLD_TRAINING_DEADLINE_UNIX: String(Math.floor(1_000_000 / 1000) + 100) } as Record<string, string>;
}

function handshake(prefix: string, dispatchEcho = true): Record<string, Handler> {
  return {
    [`/native/${prefix}/evidence`]: () => ({ json: { recorded: true } }),
    [`/native/${prefix}/propose`]: () => ({ json: { state: "proposed", version: 0 } }),
    [`/native/${prefix}/accept`]: () => ({ json: { state: "accepted", version: 1 } }),
    [`/native/${prefix}/dispatch`]: (b) => ({ json: { intent: dispatchEcho ? b : { ...b, quoted_cost: 999 }, duplicate: false, command_authorized: true } }),
    [`/native/${prefix}/settle`]: () => ({ json: { state: "fulfilled" } }),
  };
}

const trainQuote = { trainer_guid: 42, trainer_entry: 1103, spell_id: 2330, skill_id: 171, quoted_cost: 90, money_before: 200,
  attempted: false, learned: false };

describe("craft training (20, 21)", () => {
  test("offer, consent, one dispatch, a fresh quote, one native lesson, settlement", async () => {
    const h = await setup({ 70: 7 }, handshake("training"));
    h.e.readers.body_ready = () => ({ ready: true, map_id: 0, instance_id: 0 });
    h.e.readers.trainer_quote = () => ({ quotes: [trainQuote], snapshot: "train|trainer=42", map_id: 0, instance_id: 0 });
    const outcomes: string[] = [];
    const env = trainingEnv();
    expect(train(h.e.ctx, h.body(70), { map: 0, instance: 0 }, { ...trainQuote, money_before: 139 }, 2330, 100, 50, (o) => outcomes.push(o), env))
      .toBe(false); // money below cost + reserve
    expect(train(h.e.ctx, h.body(70), { map: 0, instance: 0 }, trainQuote, 2330, 100, 50, (o) => outcomes.push(o), env)).toBe(true);
    expect(train(h.e.ctx, h.body(70), { map: 0, instance: 0 }, trainQuote, 2330, 100, 50, () => {}, env)).toBe(false); // one attempt
    await h.e.pump();
    expect(h.paths()).toEqual(["/native/training/evidence", "/native/training/propose", "/native/training/accept", "/native/training/dispatch"]);
    const started = h.e.started[0]!;
    expect(started).toMatchObject({ adapter: "train_recipe", params: { trainer_guid: 42, spell_id: 2330, max_cost: 100, reserve: 50 } });
    expect(started.fence.snapshot).toBe("train|trainer=42");
    await h.e.terminal(started, "completed", "training_attempted", { attempted: true, learned: true, quoted_cost: 90, money_before: 200, money_after: 110 });
    expect(outcomes).toEqual(["learned_and_paid"]);
    const receipt = h.calls.find((c) => c.path === "/native/training/settle")!.body.receipt;
    expect(receipt).toMatchObject({ format: "native-craft-training-v1", attempted: true, known_before: false, learned: true, money_after: 110,
      commitment_id: TRIAL, soul_id: 7, trainer_guid: 42 });
  });

  test("a changed dispatch echo or a changed quote never reaches native", async () => {
    const h = await setup({ 70: 7 }, handshake("training", false));
    h.e.readers.body_ready = () => ({ ready: true, map_id: 0, instance_id: 0 });
    h.e.readers.trainer_quote = () => ({ quotes: [trainQuote], snapshot: "s", map_id: 0, instance_id: 0 });
    const outcomes: string[] = [];
    train(h.e.ctx, h.body(70), { map: 0, instance: 0 }, trainQuote, 2330, 100, 50, (o) => outcomes.push(o), trainingEnv());
    await h.e.pump();
    expect(outcomes).toEqual(["dispatch_not_authorized"]);
    expect(h.e.started).toHaveLength(0);
  });

  test("training trial: explicit learner, nearby quotes, one attempt, expiry and enrollment", async () => {
    const h = await setup({ 70: 7 }, handshake("training"));
    const env = trainingEnv();
    expect(loadTrainingTrial({}, 1000).enabled).toBe(false);
    for (const value of ["", "-1", "4700", "1000", "nan"]) {
      expect(loadTrainingTrial({ ...env, LIVING_WORLD_TRAINING_DEADLINE_UNIX: value }, 1000).enabled).toBe(false);
    }
    h.e.readers.body_ready = () => ({ ready: true, map_id: 0, instance_id: 0 });
    let quotes: unknown[] = [];
    h.e.readers.trainer_quote = () => ({ quotes, snapshot: "s", map_id: 0, instance_id: 0 });
    await h.run(trainingTrialTick(h.e.ctx, env));
    expect(trainingTrialState(h.e.ctx, env)!).toMatchObject({ enabled: true, outcome: "waiting_for_eligible_trainer" });
    quotes = [trainQuote];
    await h.run(trainingTrialTick(h.e.ctx, env));
    expect(trainingTrialState(h.e.ctx, env)!).toMatchObject({ enabled: false, outcome: "attempt_pending" });
    expect(trainingCaller(h.e.ctx).used).toBe(true);
    await h.e.pump();
    await h.e.terminal(h.e.started[0]!, "completed", "training_attempted", { attempted: true, learned: true, quoted_cost: 90, money_before: 200, money_after: 110 });
    expect(trainingTrialState(h.e.ctx, env)!.outcome).toBe("learned_and_paid");
  });

  test("training trial: not enrolled stops; expired deadline never attempts", async () => {
    const h = await setup({ 70: 8 });
    const env = trainingEnv();
    await h.run(trainingTrialTick(h.e.ctx, env));
    expect(trainingTrialState(h.e.ctx, env)!.outcome).toBe("learner_not_enrolled");
    const e2 = loadTrainingTrial(env, Math.floor(1_000_000 / 1000) + 100);
    expect(e2.enabled).toBe(false); // restart cannot extend an absolute expired deadline
  });
});

const buyQuote = { vendor_guid: 9, vendor_entry: 1250, spell_id: 2331, item_id: 3371, vendor_slot: 3, buy_count: 1, owned_before: 0,
  quoted_cost: 4, money_before: 100, attempted: false };

function purchaseEnv(extra: Record<string, string> = {}) {
  return { LIVING_WORLD_NATIVE_EVIDENCE_ENABLED: "1", LIVING_WORLD_PURCHASE_TRIAL_ID: TRIAL, LIVING_WORLD_PURCHASE_SOUL_ID: "7",
    LIVING_WORLD_PURCHASE_SPELL_ID: "2331", LIVING_WORLD_PURCHASE_ITEM_ID: "3371", LIVING_WORLD_PURCHASE_MAX_COST: "100",
    LIVING_WORLD_PURCHASE_RESERVE_GOLD: "50", LIVING_WORLD_PURCHASE_DEADLINE_UNIX: String(1000 + 500), ...extra } as Record<string, string>;
}

describe("reagent purchase (22, 23) and reagent travel (F14)", () => {
  test("one craft's shortage only, fresh recipe and quote, one native purchase, settlement", async () => {
    const h = await setup({ 70: 7 }, handshake("purchase"));
    h.e.readers.body_ready = () => ({ ready: true, map_id: 0, instance_id: 0 });
    h.e.readers.reagent_quote = () => ({ recipe: recipe(), skill_rank: 25, quotes: [buyQuote], snapshot: "buy|v", map_id: 0, instance_id: 0 });
    const outcomes: string[] = [];
    const env = purchaseEnv();
    const two = { ...recipe(), reagents: [{ item_id: 3371, count: 1 }, { item_id: 3371, count: 1 }] };
    expect(buy(h.e.ctx, h.body(70), { map: 0, instance: 0 }, two, 25, buyQuote, 2331, 3371, DEMAND, 2, 100, 50, () => {}, env)).toBe(false);
    expect(buy(h.e.ctx, h.body(70), { map: 0, instance: 0 }, recipe(), 25, { ...buyQuote, owned_before: 1 }, 2331, 3371, DEMAND, 2, 100, 50,
      () => {}, env)).toBe(false); // never stockpile past one craft
    expect(buy(h.e.ctx, h.body(70), { map: 0, instance: 0 }, recipe(), 25, buyQuote, 2331, 3371, DEMAND, 2, 100, 50, (o) => outcomes.push(o), env))
      .toBe(true);
    await h.e.pump();
    const started = h.e.started[0]!;
    expect(started).toMatchObject({ adapter: "buy_reagent", params: { vendor_guid: 9, spell_id: 2331, item_id: 3371, max_cost: 100, reserve: 50 } });
    const offer = h.calls[0]!.body;
    expect(offer).toMatchObject({ kind: "reagent_purchase_offer", needed_count: 1, demand_id: DEMAND, demand_version: 2, skill_rank: 25 });
    await h.e.terminal(started, "completed", "purchase_attempted", { attempted: true, buy_count: 1, owned_before: 0, owned_after: 1,
      quoted_cost: 4, money_before: 100, money_after: 96 });
    expect(outcomes).toEqual(["purchased_and_paid"]);
  });

  test("purchase trial: demand lookup, empty demand, transient retries, one travel claim, arrival buys", async () => {
    let demand: unknown = { demand_id: DEMAND, version: 2, item_id: 2455 };
    let status = 200;
    let headroom = true;
    const h = await setup({ 70: 7 }, { ...handshake("purchase"),
      "/native/purchase-demand": (q) => {
        expect(q).toMatchObject({ boot_id: BOOT, item_id: "2455", output_count: "1", buyer_soul_id: "7", character_guid: "70", generation: "1" });
        return { status, json: { demand, buyer_available: true, travel_headroom_available: headroom, command_authorized: false } };
      } });
    h.e.readers.craft_inventory = () => ({ recipes: [recipe()], skills: [{ skill_id: 171, rank: 25 }], carried: [], tradeable: [],
      snapshot: "c", map_id: 0, instance_id: 0 });
    h.e.readers.body_ready = () => ({ ready: true, alive: true, in_combat: false, grouped: false, map_id: 0, instance_id: 0 });
    let vendors: unknown[] = [];
    h.e.readers.reagent_quote = () => ({ recipe: recipe(), skill_rank: 25, quotes: vendors, snapshot: "b", map_id: 0, instance_id: 0 });
    const env = purchaseEnv({ LIVING_WORLD_PURCHASE_TRAVEL_ENABLED: "1" });
    headroom = false;
    await h.run(purchaseTrialTick(h.e.ctx, env));
    expect(h.e.started).toHaveLength(0); // overload must not consume the trip
    headroom = true;
    await h.run(purchaseTrialTick(h.e.ctx, env));
    await h.e.pump();
    const trip = h.e.started.filter((s) => s.adapter === "reagent_travel");
    expect(trip).toHaveLength(1);
    expect(trip[0]!.params).toEqual({ spell_id: 2331, item_id: 3371 });
    expect(purchaseTrialState(h.e.ctx, env)!.outcome).toBe("travel_sent_unacknowledged");
    await h.run(purchaseTrialTick(h.e.ctx, env));
    await h.e.pump();
    expect(h.e.started.filter((s) => s.adapter === "reagent_travel")).toHaveLength(1); // one trip
    vendors = [buyQuote];
    await h.run(purchaseTrialTick(h.e.ctx, env));
    await h.e.pump();
    expect(h.e.started.filter((s) => s.adapter === "buy_reagent")).toHaveLength(1); // arrival still uses the purchase flow
    expect(purchaseTrialState(h.e.ctx, env)!.outcome).toBe("attempt_pending");

    // A second boot's state: no demand keeps waiting, transient failures retry, a persistent one stops.
    const h2 = await setup({ 70: 7 }, { "/native/purchase-demand": () => ({ status, json: { demand, buyer_available: true } }) });
    h2.e.readers.craft_inventory = h.e.readers.craft_inventory;
    demand = null;
    const env2 = purchaseEnv();
    await h2.run(purchaseTrialTick(h2.e.ctx, env2));
    expect(purchaseTrialState(h2.e.ctx, env2)!.enabled).toBe(true);
    status = 503;
    await h2.run(purchaseTrialTick(h2.e.ctx, env2));
    expect(purchaseTrialState(h2.e.ctx, env2)!).toMatchObject({ enabled: true, lookupFailures: 1 });
    h2.e.advance(15_000);
    await h2.run(purchaseTrialTick(h2.e.ctx, env2));
    h2.e.advance(15_000);
    await h2.run(purchaseTrialTick(h2.e.ctx, env2));
    expect(purchaseTrialState(h2.e.ctx, env2)!).toMatchObject({ enabled: false, outcome: "demand_lookup_unavailable" });
  });

  test("purchase trial: a claimed trip marker is never reused", async () => {
    const h = await setup({ 70: 7 }, { "/native/purchase-demand": () => ({ json: { demand: { demand_id: DEMAND, version: 2, item_id: 2455 },
      buyer_available: true, travel_headroom_available: true } }) });
    h.e.readers.craft_inventory = () => ({ recipes: [recipe()], skills: [], carried: [], tradeable: [], snapshot: "c", map_id: 0, instance_id: 0 });
    h.e.readers.body_ready = () => ({ alive: true, in_combat: false, grouped: false, map_id: 0, instance_id: 0 });
    h.e.readers.reagent_quote = () => ({ recipe: recipe(), skill_rank: 25, quotes: [], map_id: 0, instance_id: 0 });
    const env = purchaseEnv({ LIVING_WORLD_PURCHASE_TRAVEL_ENABLED: "1" });
    expect(markersClaim(`ai-mmo-reagent-travel-${TRIAL}`)).toBe(true);
    await h.run(purchaseTrialTick(h.e.ctx, env));
    expect(purchaseTrialState(h.e.ctx, env)!.outcome).toBe("travel_claim_unavailable");
    expect(h.e.started).toHaveLength(0);
  });
});

import { markers } from "./professions/common.ts";
const markersClaim = (name: string) => markers.claim(name);

function craftRead(stock = 3, output = 0) {
  return { recipes: [recipe()], skills: [{ skill_id: 171, rank: 25 }], tradeable: [],
    carried: [{ item_id: 2455, count: output }, { item_id: 3371, count: stock }], map_id: 0, instance_id: 0, snapshot: `craft|${stock}|${output}` };
}

describe("craft production (25, 26, 27)", () => {
  async function prepared(handlers: Record<string, Handler> = handshake("production")) {
    const h = await setup({ 70: 7 }, handlers);
    h.e.readers.craft_inventory = () => craftRead();
    h.e.readers.body_ready = () => ({ ready: true, map_id: 0, instance_id: 0 });
    const env = { LIVING_WORLD_NATIVE_EVIDENCE_ENABLED: "1", LIVING_WORLD_PRODUCTION_TRIAL_ID: TRIAL };
    return { h, env };
  }

  test("one ordinary cast, exact consumption and output, then settlement", async () => {
    const { h, env } = await prepared();
    const observed = await h.run(readCraft(h.e.ctx, h.body(70), 2331));
    expect(observed).toMatchObject({ rank: 25, outputBefore: 0, inventory: [{ item_id: 3371, count: 3 }] });
    const outcomes: string[] = [];
    expect(craft(h.e.ctx, h.body(70), observed, 2331, DEMAND, 1, { 3371: 3 }, () => {}, env)).toBe(false); // reserve leaves too little
    expect(craft(h.e.ctx, h.body(70), observed, 2331, DEMAND, 1, { 9999: 0 }, () => {}, env)).toBe(false); // reserve outside the recipe
    expect(craft(h.e.ctx, h.body(70), observed, 2331, DEMAND, 1, { 3371: 2 }, (o) => outcomes.push(o), env)).toBe(true);
    expect(productionCaller(h.e.ctx).used).toBe(true);
    await h.e.pump();
    const started = h.e.started[0]!;
    expect(started).toMatchObject({ adapter: "craft", params: { spell_id: 2331, trial_id: TRIAL } });
    expect(started.fence.snapshot).toBe("craft|3|0");
    const intent = h.calls.find((c) => c.path === "/native/production/dispatch")!.body;
    expect(intent).toMatchObject({ demand_id: DEMAND, demand_version: 1, inputs: [{ item_id: 3371, count: 1, reserve: 2 }],
      output: { item_id: 2455, count: 1 } });
    await h.e.terminal(started, "completed", "cast_succeeded", { cast: "succeeded", skill_after: 26,
      inputs_after: [{ item_id: 3371, count: 2 }], output_after: { item_id: 2455, count: 1 } });
    expect(outcomes).toEqual(["crafted_and_reconciled"]);
    const receipt = h.calls.find((c) => c.path === "/native/production/settle")!.body.receipt;
    expect(receipt).toMatchObject({ format: "native-craft-production-v1", cast_succeeded: true, skill_before: 25, skill_after: 26,
      inputs: [{ item_id: 3371, before: 3, after: 2 }], output: { item_id: 2455, before: 0, after: 1 } });
  });

  test("a failed cast, a wrong delta and a lost observation are reported, never retried", async () => {
    for (const [phase, receipt, expected] of [
      ["failed", { cast: "failed" }, "cast_failed"],
      ["completed", { cast: "succeeded", skill_after: 25, inputs_after: [{ item_id: 3371, count: 3 }], output_after: { item_id: 2455, count: 1 } },
        "inventory_unreconciled"],
      ["expired", {}, "native_indeterminate"],
    ] as const) {
      const { h, env } = await prepared();
      const outcomes: string[] = [];
      craft(h.e.ctx, h.body(70), await h.run(readCraft(h.e.ctx, h.body(70), 2331)), 2331, DEMAND, 1, { 3371: 2 }, (o) => outcomes.push(o), env);
      await h.e.pump();
      await h.e.terminal(h.e.started[0]!, phase, undefined, receipt as Record<string, unknown>);
      expect(outcomes).toEqual([expected]);
      expect(h.e.started).toHaveLength(1);
    }
  });

  test("structured stage rejections and a changed inventory before the cast", async () => {
    const { h, env } = await prepared({ ...handshake("production"),
      "/native/production/propose": () => ({ status: 409, json: { code: "profession_not_preferred", stage: "propose" } }) });
    const outcomes: string[] = [];
    craft(h.e.ctx, h.body(70), await h.run(readCraft(h.e.ctx, h.body(70), 2331)), 2331, DEMAND, 1, { 3371: 2 }, (o) => outcomes.push(o), env);
    await h.e.pump();
    expect(outcomes).toEqual(["transport_propose_http_409_profession_not_preferred"]);
    const second = await prepared();
    const o2: string[] = [];
    craft(second.h.e.ctx, second.h.body(70), await second.h.run(readCraft(second.h.e.ctx, second.h.body(70), 2331)), 2331, DEMAND, 1, { 3371: 2 },
      (o) => o2.push(o), second.env);
    second.h.e.readers.craft_inventory = () => craftRead(2);
    await second.h.e.pump();
    expect(o2).toEqual(["native_indeterminate"]);
    expect(second.h.e.started).toHaveLength(0);
  });

  test("production trial: buyer recipe need, fresh demand, marker before dispatch", async () => {
    let remaining = 1;
    const h = await setup({ 70: 7, 80: 8 }, { ...handshake("production"),
      "/souls/8/item-demand/2455": () => ({ json: { soul_id: 8, item_id: 2455, version: 0 } }),
      "/native/item-demand": () => ({ json: { version: 1, demand_id: TRIAL, remaining, expires_ms: 10_000_000_000 } }),
    });
    const buyerRecipe = { spell_id: 999, skill_id: 197, required_rank: 1, output: { item_id: 5000, count: 1 }, reagents: [{ item_id: 2455, count: 1 }] };
    h.e.readers.craft_inventory = (p: any) => p.spell_id === 999
      ? { recipes: [buyerRecipe], skills: [{ skill_id: 197, rank: 5 }], carried: [{ item_id: 2455, count: 0 }, { item_id: 5000, count: 0 }], tradeable: [],
        snapshot: "b", map_id: 0, instance_id: 0 }
      : craftRead();
    h.e.readers.body_ready = () => ({ ready: true, map_id: 0, instance_id: 0 });
    h.e.readers.item_holdings = () => ({ item_id: 2455, count: 0, count_with_bank: 0, usable: true, money: 0 });
    const env = { LIVING_WORLD_NATIVE_EVIDENCE_ENABLED: "1", LIVING_WORLD_PRODUCTION_TRIAL_ID: TRIAL, LIVING_WORLD_PRODUCTION_SOUL_ID: "7",
      LIVING_WORLD_PRODUCTION_BUYER_SOUL_ID: "8", LIVING_WORLD_PRODUCTION_SPELL_ID: "2331", LIVING_WORLD_PRODUCTION_BUYER_SPELL_ID: "999",
      LIVING_WORLD_PRODUCTION_DESIRED_COUNT: "1", LIVING_WORLD_PRODUCTION_REAGENT_RESERVE: "2",
      LIVING_WORLD_PRODUCTION_DEADLINE_UNIX: String(Math.floor(h.e.now() / 1000) + 100) };
    expect(loadProductionTrial({ ...env, LIVING_WORLD_PRODUCTION_BUYER_SOUL_ID: "7" }, 1000).enabled).toBe(false);
    await h.manifest();
    expect(sessionStatus(h.e.ctx)).toMatchObject({ cohort_size: 2, targets: 2, fresh_acknowledged: 2 });
    await h.run(productionTrialTick(h.e.ctx, env));
    await h.e.pump();
    expect(productionTrialState(h.e.ctx, env)!.outcome).toBe("attempt_pending");
    expect(h.e.started[0]!.adapter).toBe("craft");
    expect(markers.claim(`ai-mmo-production-${TRIAL}`)).toBe(false); // claimed before dispatch
    void remaining;
  });

  test("production trial: no uncovered demand stops without a marker or a cast", async () => {
    const h = await setup({ 70: 7, 80: 8 }, {
      "/souls/8/item-demand/2455": () => ({ json: { soul_id: 8, item_id: 2455, version: 0 } }),
      "/native/item-demand": () => ({ json: { version: 1, demand_id: TRIAL, remaining: 0, expires_ms: 10_000_000_000 } }),
    });
    h.e.readers.craft_inventory = (p: any) => p.spell_id === 999
      ? { recipes: [{ spell_id: 999, skill_id: 197, required_rank: 1, output: { item_id: 5000, count: 1 }, reagents: [{ item_id: 2455, count: 1 }] }],
        skills: [], carried: [{ item_id: 2455, count: 0 }], tradeable: [], snapshot: "b", map_id: 0, instance_id: 0 }
      : craftRead();
    h.e.readers.body_ready = () => ({ ready: true, map_id: 0, instance_id: 0 });
    h.e.readers.item_holdings = () => ({ item_id: 2455, count: 0, count_with_bank: 0, usable: true, money: 0 });
    const env = { LIVING_WORLD_NATIVE_EVIDENCE_ENABLED: "1", LIVING_WORLD_PRODUCTION_TRIAL_ID: TRIAL, LIVING_WORLD_PRODUCTION_SOUL_ID: "7",
      LIVING_WORLD_PRODUCTION_BUYER_SOUL_ID: "8", LIVING_WORLD_PRODUCTION_SPELL_ID: "2331", LIVING_WORLD_PRODUCTION_BUYER_SPELL_ID: "999",
      LIVING_WORLD_PRODUCTION_DESIRED_COUNT: "1", LIVING_WORLD_PRODUCTION_REAGENT_RESERVE: "2",
      LIVING_WORLD_PRODUCTION_DEADLINE_UNIX: String(Math.floor(h.e.now() / 1000) + 100) };
    await h.manifest();
    await h.run(productionTrialTick(h.e.ctx, env));
    await h.e.pump();
    expect(productionTrialState(h.e.ctx, env)!.outcome).toBe("no_uncovered_demand");
    expect(h.e.started).toHaveLength(0);
    expect(markers.claim(`ai-mmo-production-${TRIAL}`)).toBe(true);
  });
});

describe("recipe demand scheduler (38) and the Classic substitution", () => {
  test("known skills, one-craft needs without summing alternatives, rotation, hints cannot invent a need", async () => {
    const h = await setup({ 70: 7 }, {
      "/souls/7/item-demand/100": () => ({ json: { soul_id: 7, item_id: 100, version: 0 } }),
      "/souls/7/item-demand/200": () => ({ json: { soul_id: 7, item_id: 200, version: 0 } }),
      "/native/item-demand": (b) => ({ json: { version: b.expected_version + 1 } }),
    });
    let rank = 30;
    let reagents = (id: number) => [{ item_id: 100, count: id === 1 ? 5 : 3 }, { item_id: 200, count: 1 }];
    h.e.readers.craft_inventory = (p: any) => ({ recipes: (p.recipe_ids as number[]).map((id) => ({ spell_id: id, skill_id: 164, required_rank: 25,
      output: { item_id: 900 + id, count: 1 }, reagents: reagents(id) })), skills: [{ skill_id: 164, rank }], carried: [], tradeable: [] });
    h.e.readers.item_holdings = (p: any) => ({ item_id: p.item_id, count: 0, count_with_bank: 0, usable: true, money: 0 });
    const s = loadScheduler({});
    expect(configureScheduler(s, [1, 1])).toBe(false);
    expect(configureScheduler(s, [0])).toBe(false);
    expect(configureScheduler(s, [1, 2])).toBe(true);
    expect(await h.run(beginRecipeDemand(h.e.ctx, s, 70))).toEqual([true, true]);
    await h.e.pump();
    expect(await h.run(beginRecipeDemand(h.e.ctx, s, 70))).toEqual([true, true]);
    await h.e.pump();
    const sent = h.calls.filter((c) => c.path === "/native/item-demand").map((c) => [c.body.item_id, c.body.desired_count]);
    expect(sent).toEqual([[100, 5], [200, 1]]); // rotate reagents, max over recipes
    rank = 1;
    expect(await h.run(beginRecipeDemand(h.e.ctx, s, 70))).toEqual([false, false]);
    rank = 30;
    reagents = () => [{ item_id: 100, count: 21 }];
    expect(await h.run(beginRecipeDemand(h.e.ctx, s, 70))).toEqual([false, false]); // oversized craft is not truncated
    reagents = (id) => [{ item_id: 100, count: id === 1 ? 5 : 3 }, { item_id: 200, count: 1 }];
    expect(await h.run(beginRecipeDemand(h.e.ctx, s, 70, 300))).toEqual([false, false]); // a hint cannot invent a requirement
    expect(await h.run(beginRecipeDemand(h.e.ctx, s, 70, 200))).toEqual([true, true]);
  });

  test("deriveCraftChain: the Frostweave rule on Classic data", () => {
    // Bolt of Linen Cloth (2963): 2 Linen Cloth -> 1 Bolt; a buyer recipe consuming 3 bolts.
    const bolt = { spell_id: 2963, skill_id: 197, required_rank: 1, output: { item_id: 2996, count: 1 }, reagents: [{ item_id: 2589, count: 2 }] };
    const wool = { spell_id: 2964, skill_id: 197, required_rank: 75, output: { item_id: 2997, count: 1 }, reagents: [{ item_id: 2592, count: 3 }] };
    const pants = { spell_id: 3914, skill_id: 197, required_rank: 30, output: { item_id: 4343, count: 1 },
      reagents: [{ item_id: 2996, count: 3 }, { item_id: 2320, count: 1 }] };
    const chain = deriveCraftChain([wool, bolt], new Map([[2589, 7], [2592, 10]]), [pants], new Map(), 5);
    expect(chain).toEqual({ spell: 2963, buyerSpell: 3914, desired: 3, item: 2996 });
    // Not enough linen for count + reserve, or a buyer already covered: no chain.
    expect(deriveCraftChain([bolt], new Map([[2589, 6]]), [pants], new Map(), 5)).toBeNull();
    expect(deriveCraftChain([bolt], new Map([[2589, 7]]), [pants], new Map([[2996, 3]]), 5)).toBeNull();
  });
});
