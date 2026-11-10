// F15 material trade (lua/scripts/28_material_trade.lua) and its operator trial
// (lua/scripts/29_material_trade_trial.lua) on protocol v2.
//
// materialTrade(): one configured, mutually funded material exchange between two enrolled soul
// bots. Never called by chat or model output; a caller must first hold a witnessed offer and
// buyer demand. The same native-evidence sequence as 3.3.5, through the same in-process
// /living-world routes: both offers, the proposal, both acceptances (or the rendezvous / meeting
// delivery handoff), the durable one-shot dispatch authorization, then ONE fenced
// `material_trade` lease whose engine admission re-measures the pair (the fence snapshot is the
// authorized measure()), executes the trade through the normal handlers and reports the trade
// commit witness. Only a committed save whose four balance deltas reconcile with the terms is
// recorded and settled.
//
// The trial: one bounded supply attempt for an existing learned recipe. Never grants stock,
// gold, skills or travel; waits for the two configured bots to meet naturally.
//
// Idle on cores that do not hand `material_trade` to the sidecar (3.3.5 keeps its Lua).

import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { soulForBot } from "./bot-souls.ts";
import { nativeSessionConfirmed, nativeSessionsReady, sessionCohort } from "./controllers/native-sessions.ts";
import { featureRoutes } from "./feature-routes.ts";
import { itemDemandBusy, publishItemDemand, type DemandResult } from "./item-demand.ts";
import { callRoute, type AdapterContext, type Controller } from "./runtime.ts";
import { AdapterActionError, fenceFor, lease, observe, sessionOf, type ObservationData } from "./v2.ts";

const MAX_U32 = 4294967295;
const MAX_SAFE = 9007199254740991;
const TRADE_TTL_MS = 30_000;
const TRANSPORT_MS = 4_000;
const TRIAL_TICK_MS = 5_000;
const DEMAND_TIMEOUT_MS = 25_000;

const int = (n: unknown, lo: number, hi: number): n is number => typeof n === "number" && Number.isInteger(n) && n >= lo && n <= hi;
/** The Lua id(): 36 characters of lowercase hex and dashes. */
const id = (v: unknown): v is string => typeof v === "string" && v.length === 36 && !/[^0-9a-f-]/.test(v);
const record = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** AI_MMO.production_equal: structural equality of JSON values. */
export function jsonEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((v, i) => jsonEqual(v, b[i]));
  }
  if (!record(a) || !record(b)) return false;
  const ka = Object.keys(a).filter((k) => a[k] !== undefined), kb = Object.keys(b).filter((k) => b[k] !== undefined);
  return ka.length === kb.length && ka.every((k) => Object.prototype.hasOwnProperty.call(b, k) && jsonEqual(a[k], b[k]));
}

// ---------- seams (CreateLuaEvent timers, the .once markers, F16 hooks) ----------------

/** Wall-clock timers. Tests replace `after`. */
export const tradeTimers: { after(ms: number, fn: () => void): () => void } = {
  after(ms, fn) {
    const t = setTimeout(fn, ms);
    (t as { unref?: () => void }).unref?.();
    return () => clearTimeout(t);
  },
};

/**
 * Private atomic one-shot markers (`mkdir -m 700 …/<name>.once`). On 3.3.5 they sit in the worldserver's log directory
 * next to the Lua that runs the trial; here the trial runs in the sidecar, so they sit in its persistent data volume.
 */
export const onceMarkers: { claim(name: string): boolean } = {
  claim(name) {
    const dir = process.env.AI_MMO_SIDECAR_ONCE_DIR || "/runtime-data/ai-mmo-once";
    const path = join(dir, `${name}.once`);
    try {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      mkdirSync(path, { mode: 0o700 });
      return true;
    } catch {
      return false;
    }
  },
};

/** Registration points for the meetings family (F16): AI_MMO.rendezvous_watch.handoffConfirmed on 3.3.5. */
export const materialTradeHooks: {
  handoffConfirmed: ((ctx: AdapterContext, meetingOperationId: string, meetingEventId: string) => void) | null;
} = { handoffConfirmed: null };

// ---------- the coordinator (28_material_trade.lua) --------------------------------------

export interface TradeActor {
  soul_id: number;
  character_guid: number;
  generation: number;
}

export interface TradeTerms {
  kind: "material_trade";
  supplier_soul_id: number;
  recipient_soul_id: number;
  demand_id: string;
  demand_version: number;
  craft_operation_id?: string;
  item_id: number;
  stack_guid: number;
  count: number;
  price_copper: number;
  supplier_reserve: number;
  recipient_gold_reserve: number;
  [key: string]: unknown;
}

export interface TradeHandoff {
  meeting_operation_id: string;
  meeting_event_id: string;
  meeting_spawn_id?: number;
  expires_ms?: number;
  trade_commitment_id?: string;
}

interface CoordinatorState {
  used: boolean;
  attempted: Set<string>;
}

function coordinator(ctx: AdapterContext): CoordinatorState {
  return ctx.state<CoordinatorState>("material-trade", () => ({ used: false, attempted: new Set() }));
}

/** F.used: the static trial's one attempt was consumed in this process. */
export function materialTradeUsed(ctx: AdapterContext): boolean {
  return coordinator(ctx).used;
}

type Balances = { supplier_inventory: number; recipient_inventory: number; supplier_money: number; recipient_money: number };
const BALANCE_KEYS = ["supplier_inventory", "recipient_inventory", "supplier_money", "recipient_money"] as const;

interface Measured {
  before: Balances;
  snapshot: string;
  peer_native_generation: number;
}

async function soulOf(ctx: AdapterContext, guid: number): Promise<number | null> {
  try {
    return await soulForBot(ctx, guid);
  } catch {
    return null;
  }
}

/**
 * F.trade(supplier, recipient, bag, slot, terms, callback, handoff). Resolves false when the preflight rejects it
 * (nothing recorded, nothing attempted); true when the sequence started, `callback` then gets exactly one outcome:
 * trade_reconciled | transport_unconfirmed | proposal_unconfirmed | consent_unconfirmed | handoff_unconfirmed |
 * dispatch_not_authorized | native_indeterminate | save_unconfirmed | snapshot_unreconciled | settlement_unconfirmed.
 */
export async function materialTrade(caller: AdapterContext, supplierGuid: number, recipientGuid: number, bag: number, slot: number,
  rawTerms: unknown, callback: (reason: string) => void, rawHandoff?: unknown): Promise<boolean> {
  // Everything below outlives the caller's request: its actions go to the poll queue.
  const ctx = caller.queued();
  const F = coordinator(ctx);
  const env = process.env;
  const trial = env.LIVING_WORLD_MATERIAL_TRADE_TRIAL_ID ?? "";
  const dynamic = record(rawHandoff) && id(rawHandoff.trade_commitment_id);
  const commitment = dynamic ? (rawHandoff as unknown as TradeHandoff).trade_commitment_id! : trial;
  if ((!dynamic && F.used) || F.attempted.has(commitment) || !id(commitment) || env.LIVING_WORLD_NATIVE_EVIDENCE_ENABLED !== "1" ||
    typeof callback !== "function" || !record(rawTerms) || !int(bag, 0, 255) || !int(slot, 0, 255)) return false;
  // Copy immutable terms before any wait; caller mutation is not consent.
  const terms: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rawTerms)) {
    if (typeof v === "object") return false;
    terms[k] = v;
  }
  if (terms.kind !== "material_trade" || !id(terms.demand_id) || !int(terms.demand_version, 1, MAX_SAFE) ||
    (terms.craft_operation_id !== undefined && !id(terms.craft_operation_id)) || !int(terms.item_id, 1, MAX_U32) ||
    !int(terms.stack_guid, 1, MAX_U32) || !int(terms.count, 1, 100000) || !int(terms.price_copper, 0, 2147483647) ||
    !int(terms.supplier_reserve, 0, 100000) || !int(terms.recipient_gold_reserve, 0, 2147483647)) return false;
  const t = terms as TradeTerms;
  let handoff: { meeting_operation_id: string; meeting_event_id: string; operation_id: string } | null = null;
  const h = rawHandoff as TradeHandoff | undefined;
  if (rawHandoff !== undefined) {
    const now = ctx.now();
    if (!record(rawHandoff) || !id(h!.meeting_operation_id) || !id(h!.meeting_event_id) ||
      (dynamic && (!int(h!.meeting_spawn_id, 1, MAX_U32) || !int(h!.expires_ms, now + 1, now + TRADE_TTL_MS))) ||
      (!dynamic && h!.meeting_operation_id !== env.AI_MMO_RENDEZVOUS_TRIAL_ID) || !t.craft_operation_id) return false;
    handoff = { meeting_operation_id: h!.meeting_operation_id, meeting_event_id: h!.meeting_event_id, operation_id: randomUUID() };
  }
  const guids = { supplier: supplierGuid, recipient: recipientGuid } as const;
  const actors = {} as Record<"supplier" | "recipient", TradeActor>;
  for (const role of ["supplier", "recipient"] as const) {
    const guid = guids[role];
    const session = sessionOf(ctx, guid);
    if (!session || !session.online || !session.player.is_bot || !nativeSessionConfirmed(ctx, guid)) return false;
    const soul = await soulOf(ctx, guid);
    if (!soul || !sessionCohort.souls().includes(soul) || soul !== t[`${role}_soul_id`]) return false;
    actors[role] = { soul_id: soul, character_guid: guid, generation: session.generation };
  }
  if (actors.supplier.soul_id === actors.recipient.soul_id || actors.supplier.character_guid === actors.recipient.character_guid) return false;
  const boot = nativeSessionsReady(ctx);
  if (!boot) return false;
  const current = async (role: "supplier" | "recipient"): Promise<boolean> => {
    const a = actors[role];
    const s = sessionOf(ctx, a.character_guid);
    return !!s && s.online && s.player.is_bot && nativeSessionsReady(ctx) === boot && nativeSessionConfirmed(ctx, a.character_guid) &&
      s.generation === a.generation && (await soulOf(ctx, a.character_guid)) === a.soul_id;
  };
  const readerParams = { peer: recipientGuid, bag, slot, item_id: t.item_id, stack_guid: t.stack_guid, count: t.count,
    price_copper: t.price_copper, supplier_reserve: t.supplier_reserve, recipient_gold_reserve: t.recipient_gold_reserve };
  // measure(): both bodies ready, together within 5 yd, the exact stack, funded within bounds.
  const measure = async (): Promise<Measured | null> => {
    if (!(await current("supplier")) || !(await current("recipient"))) return null;
    let data: ObservationData;
    try {
      data = await observe(ctx, supplierGuid, actors.supplier.generation, ["material_trade"], readerParams);
    } catch {
      return null;
    }
    const m = data.material_trade;
    if (!m || m.measured !== true || typeof m.snapshot !== "string" || !record(m.before) ||
      m.peer_generation !== actors.recipient.generation || !int(m.peer_native_generation, 0, Number.MAX_SAFE_INTEGER)) return null;
    const b = m.before;
    const before = {} as Balances;
    for (const k of BALANCE_KEYS) {
      if (!int(b[k], 0, k.endsWith("money") ? 2147483647 : 100000)) return null;
      before[k] = b[k] as number;
    }
    return { before, snapshot: m.snapshot, peer_native_generation: m.peer_native_generation as number };
  };
  const measured = await measure();
  if (!measured) return false;
  const before = measured.before;
  const observed = ctx.now();
  const acceptS = randomUUID(), acceptR = randomUUID(), operation = randomUUID(), receiptId = randomUUID();
  const offers = {} as Record<"supplier" | "recipient", Record<string, unknown> & { event_id: string }>;
  for (const role of ["supplier", "recipient"] as const) {
    const a = actors[role], peer = actors[role === "supplier" ? "recipient" : "supplier"];
    offers[role] = { kind: "material_trade_offer", event_id: randomUUID(), commitment_id: commitment, decision: "trade", role,
      boot_id: boot, soul_id: a.soul_id, character_guid: a.character_guid, generation: a.generation, observed_ms: observed, terms: t,
      own_item_count: before[`${role}_inventory`], own_money: before[`${role}_money`],
      offered_stack_count: role === "supplier" ? t.count : 0, peer_character_guid: peer.character_guid,
      peer_generation: peer.generation, peer_nearby: true, can_trade: true, attempted: false };
  }
  F.attempted.add(commitment);
  if (!dynamic) F.used = true;
  let finished = false;
  const finish = (reason: string) => {
    if (finished) return;
    finished = true;
    callback(reason);
  };
  const post = (path: string, body: unknown): Promise<Record<string, unknown> | null> => new Promise((resolve) => {
    if (finished) return resolve(null);
    let handled = false;
    const ack = (status: number, json: unknown) => {
      if (finished || handled) return resolve(null);
      handled = true;
      cancel();
      if (status !== 200 || !record(json)) {
        finish("transport_unconfirmed");
        return resolve(null);
      }
      resolve(json);
    };
    const route = dynamic
      ? `/native/meeting-delivery/${path === "rendezvous-handoff" ? "handoff" : path}`
      : path === "rendezvous-handoff" ? "/native/rendezvous/handoff" : `/native/material-trade/${path}`;
    const cancel = tradeTimers.after(TRANSPORT_MS, () => ack(0, null));
    callRoute(featureRoutes.livingWorld, route, body).then((r) => ack(r.status, r.json), () => ack(0, null));
  });
  const accept = async (role: "supplier" | "recipient", op: string, version: number): Promise<boolean> => {
    const r = await post("accept", { operation_id: op, commitment_id: commitment, expected_version: version,
      actor_soul_id: actors[role].soul_id, evidence_id: offers[role].event_id, action: "accept" });
    if (!r) return false;
    if (r.version !== version + 1 || r.state !== (version === 0 ? "proposed" : "accepted")) {
      finish("consent_unconfirmed");
      return false;
    }
    return true;
  };
  const dispatch = async (): Promise<void> => {
    const intent = { operation_id: operation, commitment_id: commitment, boot_id: boot, expected_version: 2,
      supplier: actors.supplier, recipient: actors.recipient, terms: t, issued_ms: ctx.now(),
      expires_ms: dynamic ? h!.expires_ms! : observed + TRADE_TTL_MS };
    const auth = await post("dispatch", intent);
    if (!auth) return;
    if (auth.command_authorized !== true || auth.duplicate !== false || !jsonEqual(auth.intent, intent)) return finish("dispatch_not_authorized");
    // The authorized intent is consumed by exactly one native lease; anything short of an admitted, attempted trade is
    // indeterminate, never retried.
    if (ctx.now() >= intent.expires_ms) return finish("native_indeterminate");
    const fresh = await measure();
    if (finished) return;
    if (!fresh || !jsonEqual(fresh.before, before)) return finish("native_indeterminate");
    const base = fenceFor(ctx, supplierGuid, { ttl_ms: Math.max(1, intent.expires_ms - ctx.now()), snapshot: fresh.snapshot });
    if (!base || base.boot_id !== boot || base.generation !== actors.supplier.generation) return finish("native_indeterminate");
    const handle = lease(ctx, {
      adapter: "material_trade",
      fence: { ...base, expires_at_ms: intent.expires_ms },
      params: { ...readerParams, peer_generation: actors.recipient.generation, peer_native_generation: fresh.peer_native_generation,
        commitment_id: commitment,
        ...(dynamic ? { permit: { operation_id: operation, meeting_operation_id: handoff!.meeting_operation_id,
          meeting_event_id: handoff!.meeting_event_id, meeting_spawn_id: h!.meeting_spawn_id, expires_ms: intent.expires_ms } } : {}) },
    });
    const admission = await handle.admitted;
    if (!admission.ok || !admission.admitted) return finish("native_indeterminate");
    const terminal = await handle.terminal;
    if (finished) return;
    // poll(): both actors current and the intent unexpired, then the native read.
    if (!(await current("supplier")) || !(await current("recipient"))) return finish("native_indeterminate");
    const result = record(terminal.receipt) ? terminal.receipt.material_trade : undefined;
    if (terminal.synthetic || (terminal.phase !== "completed" && terminal.phase !== "failed") || !record(result) ||
      result.attempted !== true || result.persistence === "pending") return finish("native_indeterminate");
    if (result.persistence !== "committed") return finish("save_unconfirmed");
    const receipt: Record<string, unknown> = { format: "native-material-trade-v1", operation_id: operation, commitment_id: commitment,
      boot_id: boot, expected_version: 2, supplier: actors.supplier, recipient: actors.recipient, item_id: t.item_id,
      stack_guid: t.stack_guid, count: t.count, observed_ms: ctx.now(), attempted: true, native_trade_completed: true,
      persistence: "committed" };
    const pairs = {} as Record<(typeof BALANCE_KEYS)[number], { before: number; after: number }>;
    for (const key of BALANCE_KEYS) {
      const pair = result[key];
      if (!record(pair) || pair.before !== before[key] || !int(pair.after, 0, key.endsWith("money") ? 2147483647 : 100000)) {
        return finish("snapshot_unreconciled");
      }
      pairs[key] = { before: pair.before as number, after: pair.after as number };
      receipt[key] = pairs[key];
    }
    if (pairs.supplier_inventory.before - pairs.supplier_inventory.after !== t.count ||
      pairs.recipient_inventory.after - pairs.recipient_inventory.before !== t.count ||
      pairs.supplier_money.after - pairs.supplier_money.before !== t.price_copper ||
      pairs.recipient_money.before - pairs.recipient_money.after !== t.price_copper) return finish("snapshot_unreconciled");
    if (!(await post("evidence", { kind: "material_trade_result", event_id: operation, receipt }))) return;
    const settled = await post("settle", { receipt_id: receiptId, receipt });
    if (!settled) return;
    finish(settled.state === "fulfilled" ? "trade_reconciled" : "settlement_unconfirmed");
  };
  const run = async (): Promise<void> => {
    if (!(await post("evidence", offers.supplier))) return;
    if (!(await post("evidence", offers.recipient))) return;
    const p = await post("propose", { commitment_id: commitment, source_event_id: offers.supplier.event_id,
      participants: [actors.supplier.soul_id, actors.recipient.soul_id], terms: t, deadline_ms: observed + TRADE_TTL_MS });
    if (!p) return;
    if (p.state !== "proposed" || p.version !== 0) return finish("proposal_unconfirmed");
    if (handoff) {
      const r = await post("rendezvous-handoff", { operation_id: handoff.operation_id, meeting_operation_id: handoff.meeting_operation_id,
        meeting_event_id: handoff.meeting_event_id, trade_commitment_id: commitment,
        supplier_acceptance: { operation_id: acceptS, commitment_id: commitment, expected_version: 0, actor_soul_id: actors.supplier.soul_id,
          evidence_id: offers.supplier.event_id, action: "accept" },
        recipient_acceptance: { operation_id: acceptR, commitment_id: commitment, expected_version: 1, actor_soul_id: actors.recipient.soul_id,
          evidence_id: offers.recipient.event_id, action: "accept" } });
      if (!r) return;
      if (r.command_authorized !== false || r.duplicate !== false || r.trade_version !== 2) return finish("handoff_unconfirmed");
      try {
        materialTradeHooks.handoffConfirmed?.(ctx, handoff.meeting_operation_id, handoff.meeting_event_id);
      } catch (err) {
        console.error("[adapter] material_trade handoff watcher failed:", err);
      }
      return dispatch();
    }
    if (!(await accept("supplier", acceptS, 0))) return;
    if (!(await accept("recipient", acceptR, 1))) return;
    return dispatch();
  };
  ctx.background("material-trade", async () => {
    try {
      await run();
    } catch (err) {
      if (!(err instanceof AdapterActionError)) console.error("[adapter] material_trade failed:", err);
      finish("native_indeterminate");
    }
  });
  return true;
}

// ---------- the operator trial (29_material_trade_trial.lua) --------------------------------

interface TrialConfig {
  trial: string;
  craftOperation: string;
  supplierGuid: number;
  recipientGuid: number;
  spell: number;
  itemId: number;
  price: number;
  reserve: number;
  goldReserve: number;
  deadline: number;     // unix seconds
  meetingTrial: string;
}

interface TrialMeeting {
  operation: string;
  event: string;
  deadline: number;     // unix seconds
  boot: string;
  supplierGeneration: number;
  recipientGeneration: number;
  supplierSoul: number;
  recipientSoul: number;
  count: number;
  demand: string;
}

interface TrialState {
  config: TrialConfig | null;
  enabled: boolean;
  busy: boolean;
  outcome: string;
  meeting: TrialMeeting | null;
  preparationAttempted: boolean;
  ticking: boolean;
  again: boolean;
  nextTick: number;
}

/** The trial's environment, read once (Lua: at script load). Null = disabled. */
export function trialConfig(env: Record<string, string | undefined>, nowSeconds: number): TrialConfig | null {
  const number = (key: string, lo: number, hi: number) => {
    const raw = env[`LIVING_WORLD_MATERIAL_TRADE_${key}`];
    const n = raw === undefined || raw.trim() === "" ? NaN : Number(raw);
    return Number.isInteger(n) && n >= lo && n <= hi ? n : null;
  };
  const trial = env.LIVING_WORLD_MATERIAL_TRADE_TRIAL_ID ?? "";
  const craftOperation = env.LIVING_WORLD_MATERIAL_TRADE_CRAFT_OPERATION_ID ?? "";
  const supplierGuid = number("SUPPLIER_GUID", 1, MAX_U32), recipientGuid = number("RECIPIENT_GUID", 1, MAX_U32);
  const spell = number("SPELL_ID", 1, MAX_U32), itemId = number("ITEM_ID", 1, MAX_U32);
  const price = number("PRICE_COPPER", 0, 2147483647), reserve = number("SUPPLIER_RESERVE", 0, 100000);
  const goldReserve = number("RECIPIENT_GOLD_RESERVE", 0, 2147483647);
  const deadline = number("DEADLINE_UNIX", 1, MAX_SAFE);
  if (env.LIVING_WORLD_NATIVE_EVIDENCE_ENABLED !== "1" || !id(trial) || (craftOperation !== "" && !id(craftOperation)) ||
    !supplierGuid || !recipientGuid || supplierGuid === recipientGuid || !spell || !itemId || price === null || reserve === null ||
    goldReserve === null || !deadline || deadline <= nowSeconds || deadline > nowSeconds + 3600) return null;
  return { trial, craftOperation, supplierGuid, recipientGuid, spell, itemId, price, reserve, goldReserve, deadline,
    meetingTrial: env.AI_MMO_RENDEZVOUS_TRIAL_ID ?? "" };
}

/** The trial's collaborators (AI_MMO.material_trade.trade, AI_MMO.item_demand.publish). Tests replace them. */
export const trialDeps = { trade: materialTrade, publish: publishItemDemand, prepare: prepareStack };

function trialState(ctx: AdapterContext): TrialState {
  return ctx.state<TrialState>("material-trade-trial", () => {
    const config = trialConfig(process.env, Math.floor(ctx.now() / 1000));
    return { config, enabled: !!config, busy: false, outcome: config ? "waiting_for_recipe_suppliers" : "disabled", meeting: null,
      preparationAttempted: false, ticking: false, again: false, nextTick: ctx.now() + TRIAL_TICK_MS };
  });
}

/** AI_MMO.material_trade_trial: {enabled, busy, outcome}. */
export function materialTradeTrial(ctx: AdapterContext): { enabled: boolean; busy: boolean; outcome: string } {
  const T = trialState(ctx);
  return { enabled: T.enabled, busy: T.busy, outcome: T.outcome };
}

function stop(T: TrialState, reason: string): void {
  T.enabled = false;
  T.busy = false;
  T.outcome = reason;
  console.log(`[ai-mmo] material_trade_trial outcome=${reason}`);
}

const seconds = (ctx: AdapterContext) => Math.floor(ctx.now() / 1000);

/** An observation that answers null when the body is gone (not found), and throws for any other native failure. */
async function read(ctx: AdapterContext, guid: number, generation: number, kinds: string[], params: Record<string, unknown>) {
  try {
    return await observe(ctx, guid, generation, kinds, params);
  } catch (err) {
    if (err instanceof AdapterActionError && (err.code === "actor_unavailable" || err.code === "stale_generation")) return null;
    throw err;
  }
}

/** A trial participant: an online soul-bot session confirmed in this boot (N.confirmed + actor_kind playerbot). */
function participant(ctx: AdapterContext, guid: number) {
  const s = sessionOf(ctx, guid);
  return s && s.online && s.player.is_bot && nativeSessionConfirmed(ctx, guid) ? s : null;
}

/**
 * T.meetingObserved(expected, event): the agreement callback forwards only its first freshly recorded meeting. A capped
 * delivery caller, not an autonomous profession policy. Called by the meetings family (F16).
 */
export function materialTradeMeetingObserved(ctx: AdapterContext, expected: unknown, event: unknown): boolean {
  const T = trialState(ctx);
  const c = T.config;
  if (!c || !T.enabled || T.busy || T.meeting || c.meetingTrial === "" || c.craftOperation === "") return false;
  let value: TrialMeeting;
  try {
    const e = expected as Record<string, any>;
    const scope = e.scope, terms = scope.terms;
    if (e.operation_id !== c.meetingTrial || !id(event)) throw new Error("meeting");
    if (scope.supplier.character_guid !== c.supplierGuid || scope.recipient.character_guid !== c.recipientGuid) throw new Error("actors");
    if (terms.craft_operation_id !== c.craftOperation || terms.item_id !== c.itemId) throw new Error("terms");
    if (!int(terms.count, 1, 20)) throw new Error("count");
    if (typeof terms.demand_id !== "string" || scope.boot_id !== nativeSessionsReady(ctx)) throw new Error("demand");
    value = { operation: e.operation_id, event, deadline: seconds(ctx) + 4, boot: scope.boot_id,
      supplierGeneration: scope.supplier.generation, recipientGeneration: scope.recipient.generation,
      supplierSoul: scope.supplier.soul_id, recipientSoul: scope.recipient.soul_id, count: terms.count, demand: terms.demand_id };
  } catch {
    return false;
  }
  T.meeting = value;
  runTick(ctx, T);
  return true;
}

function runTick(ctx: AdapterContext, T: TrialState): void {
  if (T.ticking) {
    T.again = true;
    return;
  }
  T.ticking = true;
  ctx.background("material-trade-trial", async (bg) => {
    try {
      do {
        T.again = false;
        try {
          await tick(bg, T);
        } catch (err) {
          console.error("[adapter] material_trade_trial tick failed:", err);
          stop(T, "native_api_unavailable");
        }
      } while (T.again);
    } finally {
      T.ticking = false;
    }
  });
}

async function tick(ctx: AdapterContext, T: TrialState): Promise<void> {
  const c = T.config;
  if (!c || !T.enabled || T.busy) return;
  if (seconds(ctx) >= c.deadline) return stop(T, "expired_without_attempt");
  if (c.meetingTrial !== "" && !T.meeting) return;   // never race ordinary acceptance against meeting reservations
  const meeting = T.meeting;
  if (meeting && seconds(ctx) >= meeting.deadline) return stop(T, "meeting_evidence_expired");
  const boot = nativeSessionsReady(ctx);
  if (!boot || itemDemandBusy(ctx)) return;
  if (materialTradeUsed(ctx)) return stop(T, "attempt_already_consumed");
  const s = participant(ctx, c.supplierGuid), r = participant(ctx, c.recipientGuid);
  if (!s || !r) return;
  const supplierSoul = await soulOf(ctx, c.supplierGuid), recipientSoul = await soulOf(ctx, c.recipientGuid);
  if (meeting && (boot !== meeting.boot || s.generation !== meeting.supplierGeneration || r.generation !== meeting.recipientGeneration ||
    supplierSoul !== meeting.supplierSoul || recipientSoul !== meeting.recipientSoul)) return stop(T, "actor_changed");
  const sData = await read(ctx, c.supplierGuid, s.generation, ["body_ready", "material_trade", "stack_candidates"],
    { peer: c.recipientGuid, item_id: c.itemId });
  const rData = await read(ctx, c.recipientGuid, r.generation, ["body_ready", "craft_recipe", "item_holdings"],
    { spell_id: c.spell, item_id: c.itemId });
  if (!sData || !rData || !T.enabled || T.busy) return;
  if (sData.body_ready?.ready !== true || rData.body_ready?.ready !== true) return;
  const cohort = sessionCohort.souls();
  if (!supplierSoul || !recipientSoul || !cohort.includes(supplierSoul) || !cohort.includes(recipientSoul)) {
    return stop(T, "participant_not_enrolled");
  }
  const pair = sData.material_trade;
  if (!pair || pair.same_map !== true || pair.same_instance !== true || pair.near !== true) return;
  const recipe = rData.craft_recipe?.recipe as Record<string, unknown> | null | undefined;
  if (!record(recipe) || recipe.spell_id !== c.spell) return;
  let desired: unknown;
  for (const v of Array.isArray(recipe.reagents) ? recipe.reagents : []) if (record(v) && v.item_id === c.itemId) desired = v.count;
  if (!int(desired, 1, 20)) return stop(T, "unsupported_recipe_deficit");
  const holdings = rData.item_holdings!;
  if (!int(holdings.count, 0, 100000) || !int(holdings.money, 0, Number.MAX_SAFE_INTEGER)) throw new Error("item_holdings");
  const missing = desired - holdings.count;
  if (missing <= 0) return stop(T, "no_recipe_deficit");
  if (holdings.money < c.price + c.goldReserve) return;
  const candidates = sData.stack_candidates!;
  const total = candidates.total;
  if (!int(total, 0, 100000) || !Array.isArray(candidates.stacks)) throw new Error("stack_candidates");
  // Backpack plus the four equipped bags; never bank / equipped / quest grants.
  type Stack = { bag: number; slot: number; guid: number; count: number };
  let chosen: Stack | null = null, splitSource: Stack | null = null;
  const wanted = meeting ? meeting.count : missing;
  for (const raw of candidates.stacks as Array<Record<string, unknown>>) {
    const item = { bag: raw.bag, slot: raw.slot, guid: raw.guid, count: raw.count } as Stack;
    if (!int(item.count, 1, 100000) || !int(item.bag, 0, 255) || !int(item.slot, 0, 255) || !int(item.guid, 1, MAX_U32)) continue;
    if (!splitSource && item.count > wanted && total - wanted >= c.reserve) splitSource = item;
    if (item.count <= missing && (!meeting || item.count === meeting.count) && total - item.count >= c.reserve) {
      chosen = item;
      break;
    }
  }
  if (!chosen && splitSource && !T.preparationAttempted) {
    T.preparationAttempted = true;
    // A restart cannot repeat an uncertain inventory split. This marker is separate from the later bilateral trade
    // dispatch claim.
    if (!onceMarkers.claim(`ai-mmo-material-preparation-${c.trial}`)) return stop(T, "stack_preparation_claim_unavailable");
    const prepared = await trialDeps.prepare(ctx, c.supplierGuid, splitSource, c.itemId, wanted, c.reserve, c.trial);
    if (!prepared) return stop(T, "stack_preparation_unconfirmed");
    const after = await read(ctx, c.supplierGuid, s.generation, ["stack_candidates"], { item_id: c.itemId });
    const observed = (after?.stack_candidates?.stacks as Array<Record<string, unknown>> | undefined)
      ?.find((v) => v.bag === prepared.bag && v.slot === prepared.slot);
    if (!observed || observed.guid !== prepared.guid || observed.count !== prepared.count || prepared.count !== wanted) {
      return stop(T, "stack_preparation_unconfirmed");
    }
    chosen = prepared;
  }
  if (!chosen || !T.enabled) return;
  const picked = chosen;
  const sg = s.generation, rg = r.generation;
  T.busy = true;
  T.outcome = "observing_recipe_demand";
  let handled = false;
  const result = async (raw: DemandResult): Promise<void> => {
    if (handled || !T.enabled) return;
    handled = true;
    if (seconds(ctx) >= c.deadline) return stop(T, "expired_without_attempt");
    if (meeting && seconds(ctx) >= meeting.deadline) return stop(T, "meeting_evidence_expired");
    const d = raw;
    if (!record(d) || typeof d.remaining !== "number" || d.remaining < picked.count || typeof d.demand_id !== "string" ||
      typeof d.version !== "number" || typeof d.expires_ms !== "number" || d.expires_ms <= ctx.now()) return stop(T, "demand_unconfirmed");
    if (meeting && d.demand_id !== meeting.demand) return stop(T, "meeting_demand_changed");
    const supplier = participant(ctx, c.supplierGuid), recipient = participant(ctx, c.recipientGuid);
    if (!supplier || !recipient || nativeSessionsReady(ctx) !== boot || supplier.generation !== sg || recipient.generation !== rg) {
      return stop(T, "actor_changed");
    }
    const ready = await Promise.all([
      read(ctx, c.supplierGuid, sg, ["body_ready"], {}),
      read(ctx, c.recipientGuid, rg, ["body_ready"], {}),
    ]);
    if (ready[0]?.body_ready?.ready !== true || ready[1]?.body_ready?.ready !== true) return stop(T, "trader_busy_before_dispatch");
    const terms: TradeTerms = { kind: "material_trade", supplier_soul_id: supplierSoul, recipient_soul_id: recipientSoul,
      demand_id: d.demand_id, demand_version: d.version, item_id: c.itemId, stack_guid: picked.guid, count: picked.count,
      price_copper: c.price, supplier_reserve: c.reserve, recipient_gold_reserve: c.goldReserve };
    if (c.craftOperation !== "") terms.craft_operation_id = c.craftOperation;
    // Private atomic marker precedes any dispatch; restart cannot rearm a trial.
    if (!onceMarkers.claim(`ai-mmo-material-${c.trial}`)) return stop(T, "attempt_claim_unavailable");
    const handoff = meeting ? { meeting_operation_id: meeting.operation, meeting_event_id: meeting.event } : undefined;
    if (!(await trialDeps.trade(ctx, c.supplierGuid, c.recipientGuid, picked.bag, picked.slot, terms, (reason) => stop(T, reason), handoff))) {
      return stop(T, "trade_preflight_rejected");
    }
    if (T.enabled) {
      T.enabled = false;
      T.busy = false;
      T.outcome = "attempt_pending";
    }
  };
  const started = await trialDeps.publish(ctx, c.recipientGuid, c.itemId, desired, (raw) => {
    result(raw).catch((err) => {
      console.error("[adapter] material_trade_trial demand result failed:", err);
      stop(T, "native_api_unavailable");
    });
  });
  if (!started) return stop(T, "demand_unavailable");
  tradeTimers.after(DEMAND_TIMEOUT_MS, () => {
    if (T.enabled && !handled) stop(T, "demand_timeout");
  });
}

/**
 * PrepareMaterialTradeStack through the `stack_prepare` lease: the supplier's own core split of `source` into an exact
 * `count` stack. Resolves the prepared {bag, slot, guid, count} or null (unconfirmed).
 */
export async function prepareStack(ctx: AdapterContext, guid: number, source: { bag: number; slot: number; guid: number },
  itemId: number, count: number, reserve: number, trial: string,
  dynamic?: { recipient: number; meeting_spawn_id: number }): Promise<{ bag: number; slot: number; guid: number; count: number } | null> {
  ctx = ctx.queued();
  const fence = fenceFor(ctx, guid, { ttl_ms: 10_000 });
  if (!fence) return null;
  const handle = lease(ctx, { adapter: "stack_prepare", fence,
    params: { bag: source.bag, slot: source.slot, guid: source.guid, item_id: itemId, count, reserve, trial, ...(dynamic ?? {}) } });
  const terminal = await handle.terminal;
  const v = terminal.receipt;
  if (terminal.synthetic || terminal.phase !== "completed" || !record(v) || !int(v.bag, 0, 255) || !int(v.slot, 0, 255) ||
    !int(v.guid, 1, MAX_U32) || !int(v.count, 1, 100000) || v.item_id !== itemId) return null;
  return { bag: v.bag, slot: v.slot, guid: v.guid, count: v.count };
}

export const materialTradeController: Controller<"world.snapshot"> = {
  name: "material-trade",
  feature: "material_trade",
  kinds: ["world.snapshot"],
  handle(ctx) {
    const T = trialState(ctx);
    if (!T.enabled || ctx.now() < T.nextTick) return;
    T.nextTick = ctx.now() + TRIAL_TICK_MS;
    runTick(ctx, T);
  },
};
