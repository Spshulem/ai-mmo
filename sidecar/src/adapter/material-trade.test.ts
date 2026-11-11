// Port of lua/tests/material_trade_test.lua (the bilateral coordinator) and
// lua/tests/material_trade_trial_test.lua (the bounded operator trial) to protocol v2:
// the same native-evidence sequence through the in-process /living-world routes, the
// native trade as one fenced `material_trade` lease whose terminal carries the commit witness.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { featureRoutes } from "./feature-routes.ts";
import { demandTimers } from "./item-demand.ts";
import {
  materialTrade, materialTradeHooks, materialTradeMeetingObserved, materialTradeTrial, onceMarkers, tradeTimers, trialDeps,
} from "./material-trade.ts";
import { sessionCohort } from "./controllers/native-sessions.ts";
import { BOOT, FakeEngine, lookupStub, type StartedLease } from "./test-engine.ts";

const TRIAL = "11111111-1111-4111-8111-111111111111";
const DYNAMIC = "33333333-3333-4333-8333-333333333333";
const original = { ...featureRoutes };
const originalCohort = sessionCohort.souls;
const originalTimers = { trade: tradeTimers.after, demand: demandTimers.after };
const originalClaim = onceMarkers.claim;
const originalDeps = { ...trialDeps };
const savedEnv = { ...process.env };

let timers: Array<() => void> = [];
beforeEach(() => {
  timers = [];
  tradeTimers.after = (_ms, fn) => { timers.push(fn); return () => { timers = timers.filter((f) => f !== fn); }; };
  demandTimers.after = () => () => {};
  for (const k of Object.keys(process.env)) if (k.startsWith("LIVING_WORLD_") || k.startsWith("AI_MMO_RENDEZVOUS")) delete process.env[k];
  process.env.LIVING_WORLD_NATIVE_EVIDENCE_ENABLED = "1";
  process.env.LIVING_WORLD_MATERIAL_TRADE_TRIAL_ID = TRIAL;
});
afterEach(() => {
  Object.assign(featureRoutes, original);
  sessionCohort.souls = originalCohort;
  tradeTimers.after = originalTimers.trade;
  demandTimers.after = originalTimers.demand;
  onceMarkers.claim = originalClaim;
  Object.assign(trialDeps, originalDeps);
  materialTradeHooks.handoffConfirmed = null;
  for (const k of Object.keys(process.env)) if (!(k in savedEnv)) delete process.env[k];
  Object.assign(process.env, savedEnv);
});

interface Pending { path: string; body: any; resolve: (json: unknown, status?: number) => void }

/** The living-world routes: boot/session/cohort answer at once; every trade / demand call waits for the test. */
function harness() {
  const queue: Pending[] = [];
  const route = new Hono();
  route.post("/native/boot", (c) => c.json({ boot_id: BOOT }));
  route.post("/native/session", (c) => c.json({ result: "update" }));
  route.get("/native/cohort", (c) => c.json({ boot_id: c.req.query("boot_id"), members: [
    { soul_id: 7, character_guid: 70 }, { soul_id: 8, character_guid: 80 }] }));
  const wait = async (c: any, body: unknown) => {
    const answer = await new Promise<{ json: unknown; status: number }>((resolve) =>
      queue.push({ path: c.req.path, body, resolve: (json, status = 200) => resolve({ json, status }) }));
    return c.json(answer.json as object, answer.status as 200);
  };
  route.post("/native/*", async (c) => wait(c, await c.req.json()));
  route.get("/souls/*", async (c) => wait(c, null));
  return { route, queue };
}

const STATE = { generation: 1 };
const item = { supplier: 7, recipient: 1, supplierGold: 100, recipientGold: 120 };

async function setup() {
  const e = new FakeEngine(20_000);
  const h = harness();
  sessionCohort.souls = () => [7, 8];
  featureRoutes.playerbot = lookupStub({ 70: 7, 80: 8 });
  featureRoutes.livingWorld = h.route;
  await e.send([{ kind: "adapter.hello", adapter_version: 1, boot_id: BOOT, protocol: 2 }]);
  await e.pump();
  const online = async (gen = 1) => {
    await e.session(70, gen, 5, true);
    await e.session(80, gen, 6, true);
    await e.send([{ kind: "world.snapshot", humans: [], bots: [], creatures: [] }]);
    await e.pump();
  };
  await online();
  await online();   // the manifest verified both mappings; these sessions are acknowledged
  e.readers.material_trade = (p) => ({
    peer_online: true, peer_generation: STATE.generation, peer_native_generation: 6, same_map: true, same_instance: true,
    distance: 2, near: true, supplier_ready: true, recipient_ready: true,
    ...(p?.stack_guid !== undefined ? { measured: true, reason: "measured", before: { supplier_inventory: item.supplier,
      recipient_inventory: item.recipient, supplier_money: item.supplierGold, recipient_money: item.recipientGold },
    snapshot: `mt|${p.bag}|${p.slot}|${p.stack_guid}|${item.supplier}|${item.recipient}` } : {}),
  });
  const ack = async (path: string, json: unknown = {}, prefix = "/native/material-trade/") => {
    await e.pump();
    const q = h.queue.shift();
    expect(q?.path).toBe(path.startsWith("/") ? path : prefix + path);
    q!.resolve(json);
    await e.pump();
    return q!;
  };
  return { e, h, ack, online };
}

/** Start the coordinator; its preflight measure() is an engine observation, answered by pumping. */
async function start(e: FakeEngine, ...args: Parameters<typeof materialTrade> extends [any, ...infer R] ? R : never): Promise<boolean> {
  const started = materialTrade(e.ctx, ...args);
  await e.pump();
  return started;
}

const terms = (patch: Record<string, unknown> = {}) => ({ kind: "material_trade", supplier_soul_id: 7, recipient_soul_id: 8,
  demand_id: TRIAL, demand_version: 1, item_id: 2589, stack_guid: 100, count: 5, price_copper: 20, supplier_reserve: 2,
  recipient_gold_reserve: 100, ...patch });

const committed = (persistence = "committed") => ({ material_trade: { attempted: true, persistence,
  supplier_inventory: { before: 7, after: 2 }, recipient_inventory: { before: 1, after: 6 },
  supplier_money: { before: 100, after: 120 }, recipient_money: { before: 120, after: 100 } } });

describe("material trade coordinator", () => {
  beforeEach(() => { STATE.generation = 1; });

  async function prepared(t = setup()) {
    const s = await t;
    const outcomes: string[] = [];
    expect(await start(s.e, 70, 80, 255, 23, terms(), (r) => outcomes.push(r))).toBe(true);
    await s.ack("evidence");
    await s.ack("evidence");
    await s.ack("propose", { state: "proposed", version: 0 });
    await s.ack("accept", { state: "proposed", version: 1 });
    await s.ack("accept", { state: "accepted", version: 2 });
    return { ...s, outcomes };
  }
  const auth = (s: { h: { queue: Pending[] } }) => ({ command_authorized: true, duplicate: false, intent: s.h.queue[0]!.body });

  test("bilateral sequence, one fenced lease, committed receipt reconciles and settles once", async () => {
    const s = await prepared();
    const evidence = s.h.queue.length === 0 ? null : s.h.queue[0];
    expect(evidence?.path).toBe("/native/material-trade/dispatch");
    const intent = evidence!.body;
    expect(intent).toMatchObject({ commitment_id: TRIAL, boot_id: BOOT, expected_version: 2,
      supplier: { soul_id: 7, character_guid: 70, generation: 1 }, recipient: { soul_id: 8, character_guid: 80, generation: 1 } });
    expect(intent.expires_ms - intent.issued_ms).toBeLessThanOrEqual(30_000);
    await s.ack("dispatch", auth(s));
    expect(s.e.started).toHaveLength(1);
    const lease = s.e.started[0]!;
    expect(lease.adapter).toBe("material_trade");
    expect(lease.fence).toMatchObject({ boot_id: BOOT, guid: 70, generation: 1, native_generation: 5,
      expires_at_ms: intent.expires_ms, snapshot: "mt|255|23|100|7|1" });
    expect(lease.params).toMatchObject({ peer: 80, peer_generation: 1, peer_native_generation: 6, bag: 255, slot: 23,
      item_id: 2589, stack_guid: 100, count: 5, price_copper: 20, supplier_reserve: 2, recipient_gold_reserve: 100, commitment_id: TRIAL });
    expect(lease.params.permit).toBeUndefined();
    await s.e.terminal(lease, "completed", "trade_committed", committed());
    const result = await s.ack("evidence");
    expect(result.body.kind).toBe("material_trade_result");
    expect(result.body.event_id).toBe(intent.operation_id);
    expect(result.body.receipt).toMatchObject({ format: "native-material-trade-v1", persistence: "committed", attempted: true,
      native_trade_completed: true, recipient_inventory: { before: 1, after: 6 }, supplier_money: { before: 100, after: 120 } });
    await s.ack("settle", { state: "fulfilled" });
    expect(s.outcomes).toEqual(["trade_reconciled"]);
    // F.used: the static trial's one attempt is consumed.
    expect(await start(s.e, 70, 80, 255, 23, terms(), () => {})).toBe(false);
    for (const fn of timers) fn();
    expect(s.e.started).toHaveLength(1);
    expect(s.outcomes).toHaveLength(1);
  });

  test("a duplicate or changed dispatch authorization never reaches the engine", async () => {
    let s = await prepared();
    await s.ack("dispatch", { ...auth(s), duplicate: true });
    expect(s.e.started).toHaveLength(0);
    expect(s.outcomes).toEqual(["dispatch_not_authorized"]);
    s = await prepared();
    const changed = auth(s);
    await s.ack("dispatch", { ...changed, intent: { ...changed.intent, terms: { ...changed.intent.terms, price_copper: 21 } } });
    expect(s.e.started).toHaveLength(0);
  });

  test("a relogged actor, an unmeasurable pair or an expired intent is indeterminate before any lease", async () => {
    let s = await prepared();
    await s.online(2);   // the supplier and recipient logged in again before dispatch
    await s.ack("dispatch", auth(s));
    expect(s.e.started).toHaveLength(0);
    expect(s.outcomes).toEqual(["native_indeterminate"]);
    s = await prepared();
    item.supplier = 6;   // measure() differs from the authorized observation
    await s.ack("dispatch", auth(s));
    item.supplier = 7;
    expect(s.e.started).toHaveLength(0);
    expect(s.outcomes).toEqual(["native_indeterminate"]);
    s = await prepared();
    s.e.advance(31_000);
    await s.ack("dispatch", auth(s));
    expect(s.e.started).toHaveLength(0);
  });

  test("pending persistence waits for the engine; failed persistence is unconfirmed; denied admission is indeterminate", async () => {
    let s = await prepared();
    await s.ack("dispatch", auth(s));
    const lease = s.e.started[0]!;
    await s.e.send([{ kind: "lease.update", lease_id: lease.lease_id, adapter: lease.adapter, guid: 70, generation: 1, phase: "pending",
      terminal: false, observed_at_ms: s.e.now(), receipt: {} }]);
    await s.e.pump();
    expect(s.h.queue).toHaveLength(0);
    await s.e.terminal(lease, "completed", "trade_committed", committed());
    expect(s.h.queue[0]?.path).toBe("/native/material-trade/evidence");
    s = await prepared();
    await s.ack("dispatch", auth(s));
    await s.e.terminal(s.e.started[0]!, "failed", "persistence_failed", committed("failed"));
    expect(s.h.queue).toHaveLength(0);
    expect(s.outcomes).toEqual(["save_unconfirmed"]);
    s = await prepared();
    s.e.startResult = () => ({ ok: false, error: "native_denied", data: { admitted: false, native_reason: "not_attempted" } });
    await s.ack("dispatch", auth(s));
    expect(s.outcomes).toEqual(["native_indeterminate"]);
    s = await prepared();
    s.e.startResult = () => ({ ok: true, data: { admitted: true, native_reason: "trade_attempted", phase: "pending" } });
    await s.ack("dispatch", auth(s));
    await s.e.terminal(s.e.started[0]!, "failed", "actor_changed", {});
    expect(s.outcomes).toEqual(["native_indeterminate"]);
    expect(s.h.queue).toHaveLength(0);
  });

  test("balances that do not reconcile with the terms are never recorded", async () => {
    const s = await prepared();
    await s.ack("dispatch", auth(s));
    const receipt = committed();
    receipt.material_trade.recipient_money.after = 101;
    await s.e.terminal(s.e.started[0]!, "completed", "trade_committed", receipt);
    expect(s.outcomes).toEqual(["snapshot_unreconciled"]);
    expect(s.h.queue).toHaveLength(0);
  });

  test("dynamic delivery: meeting-delivery transport, scoped handoff, the permit rides on the lease", async () => {
    const s = await setup();
    const outcomes: string[] = [];
    const dynamic = { meeting_operation_id: TRIAL, meeting_event_id: TRIAL, meeting_spawn_id: 30, expires_ms: s.e.now() + 20_000,
      trade_commitment_id: DYNAMIC };
    expect(await start(s.e, 70, 80, 255, 23, terms({ craft_operation_id: TRIAL }), (r) => outcomes.push(r), dynamic)).toBe(true);
    const prefix = "/native/meeting-delivery/";
    await s.ack("evidence", {}, prefix);
    await s.ack("evidence", {}, prefix);
    const proposal = await s.ack("propose", { state: "proposed", version: 0 }, prefix);
    expect(proposal.body.commitment_id).toBe(DYNAMIC);
    await s.ack("handoff", { command_authorized: false, duplicate: false, trade_version: 2 }, prefix);
    const dispatch = s.h.queue[0]!;
    expect(dispatch.body.expires_ms).toBe(dynamic.expires_ms);
    await s.ack("dispatch", { command_authorized: true, duplicate: false, intent: dispatch.body }, prefix);
    const lease = s.e.started[0]!;
    expect(lease.params.permit).toEqual({ operation_id: dispatch.body.operation_id, meeting_operation_id: TRIAL,
      meeting_event_id: TRIAL, meeting_spawn_id: 30, expires_ms: dynamic.expires_ms });
    expect(lease.params.commitment_id).toBe(DYNAMIC);
    await s.e.terminal(lease, "completed", "trade_committed", committed());
    await s.ack("evidence", {}, prefix);
    await s.ack("settle", { state: "fulfilled" }, prefix);
    expect(outcomes).toEqual(["trade_reconciled"]);
    // A second dynamic commitment is still possible (F.used is the static trial's), the same one never.
    expect(await start(s.e, 70, 80, 255, 23, terms({ craft_operation_id: TRIAL }), () => {}, dynamic)).toBe(false);
  });

  describe("rendezvous handoff", () => {
    beforeEach(() => { process.env.AI_MMO_RENDEZVOUS_TRIAL_ID = TRIAL; });
    async function handoff() {
      const s = await setup();
      const outcomes: string[] = [];
      expect(await start(s.e, 70, 80, 255, 23, terms({ craft_operation_id: TRIAL }), (r) => outcomes.push(r),
        { meeting_operation_id: TRIAL, meeting_event_id: TRIAL })).toBe(true);
      await s.ack("evidence");
      await s.ack("evidence");
      await s.ack("propose", { state: "proposed", version: 0 });
      await s.e.pump();
      const q = s.h.queue[0]!;
      expect(q.path).toBe("/native/rendezvous/handoff");
      expect(q.body.supplier_acceptance).toMatchObject({ actor_soul_id: 7, expected_version: 0, action: "accept" });
      expect(q.body.recipient_acceptance).toMatchObject({ actor_soul_id: 8, expected_version: 1, action: "accept" });
      return { ...s, outcomes };
    }

    test("a confirmed handoff stops the watcher and dispatches once", async () => {
      const s = await handoff();
      let stopped = 0;
      materialTradeHooks.handoffConfirmed = (_ctx, op, event) => { expect(op).toBe(TRIAL); expect(event).toBe(TRIAL); stopped++; };
      await s.ack("/native/rendezvous/handoff", { command_authorized: false, duplicate: false, trade_version: 2 });
      expect(stopped).toBe(1);
      expect(s.e.started).toHaveLength(0);
      await s.ack("dispatch", { command_authorized: true, duplicate: false, intent: s.h.queue[0]!.body });
      expect(s.e.started).toHaveLength(1);
      await s.e.terminal(s.e.started[0]!, "completed", "trade_committed", committed());
      await s.ack("evidence");
      await s.ack("settle", { state: "fulfilled" });
      expect(s.outcomes).toEqual(["trade_reconciled"]);
    });

    test("a duplicate handoff, a lost acknowledgement or a relogged actor never dispatches", async () => {
      let s = await handoff();
      await s.ack("/native/rendezvous/handoff", { command_authorized: false, duplicate: true, trade_version: 2 });
      expect(s.outcomes).toEqual(["handoff_unconfirmed"]);
      expect(s.h.queue).toHaveLength(0);
      s = await handoff();
      for (const fn of [...timers]) fn();   // the transport timeout fires before the answer
      await s.ack("/native/rendezvous/handoff", { command_authorized: false, duplicate: false, trade_version: 2 });
      expect(s.outcomes).toEqual(["transport_unconfirmed"]);
      expect(s.h.queue).toHaveLength(0);
      s = await handoff();
      await s.online(2);
      await s.ack("/native/rendezvous/handoff", { command_authorized: false, duplicate: false, trade_version: 2 });
      await s.ack("dispatch", { command_authorized: true, duplicate: false, intent: s.h.queue[0]!.body });
      expect(s.e.started).toHaveLength(0);
    });
  });

  test("preflight: copied scalar terms, enrolled distinct souls, the gate", async () => {
    const s = await setup();
    expect(await start(s.e, 70, 80, 255, 23, { ...terms(), extra: { nested: true } }, () => {})).toBe(false);
    expect(await start(s.e, 70, 80, 255, 23, terms({ supplier_soul_id: 8 }), () => {})).toBe(false);
    expect(await start(s.e, 70, 80, 256, 23, terms(), () => {})).toBe(false);
    process.env.LIVING_WORLD_NATIVE_EVIDENCE_ENABLED = "0";
    expect(await start(s.e, 70, 80, 255, 23, terms(), () => {})).toBe(false);
    expect(s.h.queue).toHaveLength(0);
  });
});

// ---------- 29_material_trade_trial.lua ---------------------------------------------------

describe("material trade trial", () => {
  const RECEIPT = { demand_id: TRIAL, version: 1, remaining: 5, expires_ms: 50_000 };
  interface Trial {
    e: FakeEngine;
    published: number;
    attempts: Array<{ bag: number; slot: number; terms: Record<string, any>; handoff: any }>;
    claimed: number;
    marker: boolean;
    demand: ((r: unknown) => void) | null;
    trade: ((reason: string) => void) | null;
    stack: { count: number; supplierOwned: number; extra: Record<string, unknown> | null };
    near: boolean;
    owned: number;
    prepare: ((...a: any[]) => any) | null;
  }

  async function trial(env: Record<string, string> = {}): Promise<Trial> {
    for (const [k, v] of Object.entries({ SUPPLIER_GUID: 70, RECIPIENT_GUID: 80, SPELL_ID: 2963, ITEM_ID: 2589, PRICE_COPPER: 20,
      SUPPLIER_RESERVE: 2, RECIPIENT_GOLD_RESERVE: 100, DEADLINE_UNIX: 100 })) process.env[`LIVING_WORLD_MATERIAL_TRADE_${k}`] = String(v);
    process.env.LIVING_WORLD_MATERIAL_TRADE_TRIAL_ID = TRIAL;
    delete process.env.LIVING_WORLD_MATERIAL_TRADE_CRAFT_OPERATION_ID;
    Object.assign(process.env, env);
    const s = await setup();
    const t: Trial = { e: s.e, published: 0, attempts: [], claimed: 0, marker: true, demand: null, trade: null,
      stack: { count: 5, supplierOwned: 7, extra: null }, near: true, owned: 0, prepare: null };
    onceMarkers.claim = (name) => {
      expect(name).toContain(TRIAL);
      if (!name.includes("material-preparation-")) t.claimed++;
      return t.marker;
    };
    trialDeps.publish = async (_ctx, guid, itemId, desired, cb) => {
      expect([guid, itemId, desired]).toEqual([80, 2589, 5]);
      t.published++;
      t.demand = cb as (r: unknown) => void;
      return true;
    };
    trialDeps.trade = async (_ctx, supplier, recipient, bag, slot, raw, cb, handoff) => {
      expect([supplier, recipient]).toEqual([70, 80]);
      t.attempts.push({ bag, slot, terms: raw as Record<string, any>, handoff });
      t.trade = cb;
      return true;
    };
    trialDeps.prepare = async (...a: any[]) => (t.prepare ? t.prepare(...a) : null);
    s.e.readers.body_ready = () => ({ ready: true });
    const base = s.e.readers.material_trade!;
    s.e.readers.material_trade = (p) => ({ ...base(p), near: t.near });
    s.e.readers.craft_recipe = () => ({ recipe: { spell_id: 2963, reagents: [{ item_id: 2589, count: 5 }] } });
    s.e.readers.item_holdings = () => ({ item_id: 2589, count: t.owned, count_with_bank: t.owned, usable: true, money: 120 });
    s.e.readers.stack_candidates = () => ({ item_id: 2589, total: t.stack.supplierOwned, quest_item: false,
      stacks: [{ bag: 255, slot: 23, guid: 100, count: t.stack.count }, ...(t.stack.extra ? [t.stack.extra] : [])] });
    materialTradeTrial(s.e.ctx);   // load the trial (Lua: script load)
    return t;
  }
  const tick = async (t: Trial) => {
    t.e.advance(5_000);
    await t.e.send([{ kind: "world.snapshot", humans: [], bots: [], creatures: [] }]);
    await t.e.pump();
  };
  const outcome = (t: Trial) => materialTradeTrial(t.e.ctx).outcome;

  test("fresh demand, one claimed dispatch, the trade's callback is the outcome", async () => {
    const t = await trial();
    await tick(t);
    expect(t.published).toBe(1);
    expect(t.attempts).toHaveLength(0);
    t.demand!(RECEIPT);
    t.demand!(RECEIPT);
    await t.e.pump();
    expect(t.attempts).toHaveLength(1);
    expect(t.claimed).toBe(1);
    expect(t.attempts[0]).toMatchObject({ bag: 255, slot: 23, terms: { count: 5, price_copper: 20, stack_guid: 100,
      supplier_soul_id: 7, recipient_soul_id: 8, demand_id: TRIAL, demand_version: 1 } });
    expect(t.attempts[0]!.terms.craft_operation_id).toBeUndefined();
    expect(outcome(t)).toBe("attempt_pending");
    t.trade!("trade_reconciled");
    expect(outcome(t)).toBe("trade_reconciled");
  });

  test("bodies apart, no deficit, an unavailable marker, an expired deadline", async () => {
    let t = await trial();
    t.near = false;
    await tick(t);
    expect(t.published).toBe(0);
    t = await trial();
    t.owned = 5;
    await tick(t);
    expect(t.published).toBe(0);
    expect(outcome(t)).toBe("no_recipe_deficit");
    t = await trial();
    t.marker = false;
    await tick(t);
    t.demand!(RECEIPT);
    await t.e.pump();
    expect(t.attempts).toHaveLength(0);
    expect(t.claimed).toBe(1);
    expect(outcome(t)).toBe("attempt_claim_unavailable");
    t = await trial();
    await tick(t);
    t.e.advance(80_000);   // past DEADLINE_UNIX = 100
    t.demand!(RECEIPT);
    await t.e.pump();
    expect(t.attempts).toHaveLength(0);
    expect(t.claimed).toBe(0);
  });

  test("configuration: disabled without a trial id or with an invalid craft operation; the craft operation joins the terms", async () => {
    let t = await trial({ LIVING_WORLD_MATERIAL_TRADE_TRIAL_ID: "" });
    expect(materialTradeTrial(t.e.ctx).enabled).toBe(false);
    t = await trial({ LIVING_WORLD_MATERIAL_TRADE_CRAFT_OPERATION_ID: "invalid" });
    expect(materialTradeTrial(t.e.ctx).enabled).toBe(false);
    t = await trial({ LIVING_WORLD_MATERIAL_TRADE_CRAFT_OPERATION_ID: TRIAL });
    await tick(t);
    t.demand!(RECEIPT);
    await t.e.pump();
    expect(t.attempts).toHaveLength(1);
    expect(t.attempts[0]!.terms.craft_operation_id).toBe(TRIAL);
  });

  describe("meeting delivery", () => {
    const meeting = () => ({ operation_id: TRIAL, scope: { boot_id: BOOT, supplier: { character_guid: 70, soul_id: 7, generation: 1 },
      recipient: { character_guid: 80, soul_id: 8, generation: 1 }, terms: { craft_operation_id: TRIAL, item_id: 2589, count: 5, demand_id: TRIAL } } });
    const env = { AI_MMO_RENDEZVOUS_TRIAL_ID: TRIAL, LIVING_WORLD_MATERIAL_TRADE_CRAFT_OPERATION_ID: TRIAL };

    test("only an observed meeting starts it, once, and hands the meeting to the trade", async () => {
      const t = await trial(env);
      await tick(t);
      expect(t.published).toBe(0);
      const m = meeting();
      expect(materialTradeMeetingObserved(t.e.ctx, m, TRIAL)).toBe(true);
      await t.e.pump();
      expect(t.published).toBe(1);
      expect(materialTradeMeetingObserved(t.e.ctx, m, TRIAL)).toBe(false);
      t.demand!(RECEIPT);
      await t.e.pump();
      expect(t.attempts).toHaveLength(1);
      expect(t.attempts[0]!.handoff).toEqual({ meeting_operation_id: TRIAL, meeting_event_id: TRIAL });
    });

    test("stale meeting evidence, a changed demand, a changed actor or count, another body", async () => {
      let t = await trial(env);
      expect(materialTradeMeetingObserved(t.e.ctx, meeting(), TRIAL)).toBe(true);
      await t.e.pump();
      t.e.advance(4_000);
      t.demand!(RECEIPT);
      await t.e.pump();
      expect(t.attempts).toHaveLength(0);
      expect(t.claimed).toBe(0);
      expect(outcome(t)).toBe("meeting_evidence_expired");
      t = await trial(env);
      let m = meeting();
      m.scope.terms.demand_id = "22222222-2222-4222-8222-222222222222";
      expect(materialTradeMeetingObserved(t.e.ctx, m, TRIAL)).toBe(true);
      await t.e.pump();
      t.demand!(RECEIPT);
      await t.e.pump();
      expect(t.attempts).toHaveLength(0);
      expect(outcome(t)).toBe("meeting_demand_changed");
      t = await trial(env);
      m = meeting();
      m.scope.supplier.generation = 2;
      expect(materialTradeMeetingObserved(t.e.ctx, m, TRIAL)).toBe(true);
      await t.e.pump();
      expect(t.published).toBe(0);
      expect(outcome(t)).toBe("actor_changed");
      t = await trial(env);
      m = meeting();
      m.scope.terms.count = 4;   // no exact 4 stack; the split is not prepared
      expect(materialTradeMeetingObserved(t.e.ctx, m, TRIAL)).toBe(true);
      await t.e.pump();
      expect(t.published).toBe(0);
      expect(outcome(t)).toBe("stack_preparation_unconfirmed");
      t = await trial(env);
      m = meeting();
      m.scope.recipient.character_guid = 999;
      expect(materialTradeMeetingObserved(t.e.ctx, m, TRIAL)).toBe(false);
    });
  });

  test("native stack preparation: a confirmed split is a candidate, not a trade; a mismatched split or marker stops", async () => {
    let t = await trial();
    t.stack = { count: 20, supplierOwned: 22, extra: null };
    await tick(t);
    expect(t.published).toBe(0);
    expect(t.claimed).toBe(0);
    expect(outcome(t)).toBe("stack_preparation_unconfirmed");

    t = await trial();
    t.stack = { count: 20, supplierOwned: 22, extra: null };
    let splits = 0;
    t.prepare = (_ctx: unknown, guid: number, source: any, itemId: number, count: number, reserve: number, operation: string) => {
      expect([guid, source.bag, source.slot, source.guid, itemId, count, reserve, operation]).toEqual([70, 255, 23, 100, 2589, 5, 2, TRIAL]);
      splits++;
      t.stack = { count: 15, supplierOwned: 22, extra: { bag: 255, slot: 24, guid: 101, count: 5 } };
      return { bag: 255, slot: 24, guid: 101, count: 5 };
    };
    await tick(t);
    expect(splits).toBe(1);
    expect(t.published).toBe(1);
    expect(t.claimed).toBe(0);   // preparation is not a trade
    expect(t.attempts).toHaveLength(0);
    t.demand!(RECEIPT);
    await t.e.pump();
    expect(t.attempts).toHaveLength(1);
    expect(t.claimed).toBe(1);
    expect(t.attempts[0]).toMatchObject({ bag: 255, slot: 24, terms: { stack_guid: 101, count: 5 } });

    t = await trial();
    t.stack = { count: 20, supplierOwned: 22, extra: null };
    t.prepare = () => ({ bag: 255, slot: 23, guid: 100, count: 5 });   // the claimed split is not the inventory
    await tick(t);
    expect(t.published).toBe(0);
    expect(t.claimed).toBe(0);

    t = await trial();
    t.stack = { count: 20, supplierOwned: 22, extra: null };
    t.marker = false;
    await tick(t);
    expect(t.published).toBe(0);
    expect(outcome(t)).toBe("stack_preparation_claim_unavailable");
  });
});

// The real trial driving the real coordinator: only the engine, the demand transport and the routes are doubles.
test("composed: trial, meeting handoff and coordinator reconcile one committed trade", async () => {
  STATE.generation = 1;
  for (const [k, v] of Object.entries({ SUPPLIER_GUID: 70, RECIPIENT_GUID: 80, SPELL_ID: 2963, ITEM_ID: 2589, PRICE_COPPER: 20,
    SUPPLIER_RESERVE: 2, RECIPIENT_GOLD_RESERVE: 100, DEADLINE_UNIX: 100, CRAFT_OPERATION_ID: TRIAL })) {
    process.env[`LIVING_WORLD_MATERIAL_TRADE_${k}`] = String(v);
  }
  process.env.AI_MMO_RENDEZVOUS_TRIAL_ID = TRIAL;
  const s = await setup();
  let demand: ((r: unknown) => void) | null = null;
  trialDeps.publish = async (_c, guid, itemId, desired, cb) => {
    expect([guid, itemId, desired]).toEqual([80, 2589, 6]);
    demand = cb as (r: unknown) => void;
    return true;
  };
  let claims = 0;
  onceMarkers.claim = () => { claims++; return true; };
  s.e.readers.body_ready = () => ({ ready: true });
  s.e.readers.craft_recipe = () => ({ recipe: { spell_id: 2963, reagents: [{ item_id: 2589, count: 6 }] } });
  s.e.readers.item_holdings = () => ({ item_id: 2589, count: 1, count_with_bank: 1, usable: true, money: 120 });
  s.e.readers.stack_candidates = () => ({ item_id: 2589, total: 7, quest_item: false, stacks: [{ bag: 255, slot: 23, guid: 100, count: 5 }] });
  materialTradeTrial(s.e.ctx);
  s.e.advance(5_000);
  await s.e.send([{ kind: "world.snapshot", humans: [], bots: [], creatures: [] }]);
  await s.e.pump();
  expect(demand).toBeNull();
  const intent = { operation_id: TRIAL, scope: { boot_id: BOOT, supplier: { soul_id: 7, character_guid: 70, generation: 1 },
    recipient: { soul_id: 8, character_guid: 80, generation: 1 }, terms: { craft_operation_id: TRIAL, item_id: 2589, count: 5, demand_id: TRIAL } } };
  expect(materialTradeMeetingObserved(s.e.ctx, intent, TRIAL)).toBe(true);
  await s.e.pump();
  expect(demand).not.toBeNull();
  expect(claims).toBe(0);
  demand!({ demand_id: TRIAL, version: 1, remaining: 5, expires_ms: s.e.now() + 30_000 });
  await s.ack("evidence");
  expect(claims).toBe(1);
  await s.ack("evidence");
  await s.ack("propose", { state: "proposed", version: 0 });
  const handoff = s.h.queue[0]!;
  expect(handoff.path).toBe("/native/rendezvous/handoff");
  expect(handoff.body.meeting_event_id).toBe(TRIAL);
  await s.ack("/native/rendezvous/handoff", { command_authorized: false, duplicate: false, trade_version: 2 });
  await s.ack("dispatch", { command_authorized: true, duplicate: false, intent: s.h.queue[0]!.body });
  expect(s.e.started).toHaveLength(1);
  await s.e.terminal(s.e.started[0]!, "completed", "trade_committed", committed());
  await s.ack("evidence");
  await s.ack("settle", { state: "fulfilled" });
  expect(materialTradeTrial(s.e.ctx).outcome).toBe("trade_reconciled");
  expect(materialTradeMeetingObserved(s.e.ctx, intent, TRIAL)).toBe(false);
  expect(s.e.started).toHaveLength(1);
  expect(claims).toBe(1);
});

// The Forever trade verifier reads Forever's characters schema without hand configuration.
test("characters schema: explicit on 3.3.5, derived from the dialect on Forever", async () => {
  const { livingWorldConfig } = await import("../living-world/config.ts");
  const env = { LIVING_WORLD_ENABLED: "1", LIVING_WORLD_NATIVE_EVIDENCE_ENABLED: "1", LIVING_WORLD_COHORT: "7,8",
    LIVING_WORLD_MATERIAL_TRADE_TRIAL_ID: TRIAL };
  expect(() => livingWorldConfig(env)).toThrow();
  expect(livingWorldConfig({ ...env, AI_MMO_CORE_DIALECT: "forever" }).materialTradeCharactersSchema).toBe("characters");
  expect(livingWorldConfig({ ...env, AI_MMO_CORE_DIALECT: "forever", AI_MMO_CHARACTERS_DB: "forever_chars" }).materialTradeCharactersSchema)
    .toBe("forever_chars");
  expect(livingWorldConfig({ ...env, LIVING_WORLD_MATERIAL_TRADE_CHARACTERS_SCHEMA: "acore_characters" }).materialTradeCharactersSchema)
    .toBe("acore_characters");
});

export type { StartedLease };
