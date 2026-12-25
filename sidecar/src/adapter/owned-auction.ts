// F12 owned auctions on Protocol v2: port of
//   lua/scripts/04_owned_auction_trial.lua       (earned-loot custody, listing quote/trip/list, DB reconciliation, audit)
//   lua/scripts/04_owned_auction_visit.lua       (independent auctioneer/mailbox visit choice and immediate arrival release)
//   lua/scripts/04_owned_auction_purchase.lua    (independent buyer whole-lot buyout and witness reconciliation)
//   lua/scripts/04_owned_auction_pickup.lua      (independent buyer mail-item pickup and custody reconciliation)
//   lua/scripts/04_owned_auction_collection.lua  (independent seller proceeds collection)
//
// The sidecar owns every choice, claim, reconciliation and rate/decision bound; the engine
// (AiSoulAuction.cpp + patch 0013) owns the readers, travel motors, native handlers, one-shot
// tombstones and witnesses. Idle on cores that do not hand `owned_auction` to the sidecar.

import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";
import { knownSoulForBot, soulForBot } from "./bot-souls.ts";
import { capture, scopeOf, type ActorRef } from "./chat-runtime.ts";
import { nativeSessionsReady } from "./controllers/native-sessions.ts";
import { featureRoutes } from "./feature-routes.ts";
import { enqueueLifeEvent } from "./life-events.ts";
import type { EventOf, PlayerRef } from "./protocol.ts";
import { callRoute, type AdapterContext, type Controller } from "./runtime.ts";
import { describe as describeProgress } from "./soul-progress.ts";
import { fenceFor, lease, observe, sessionOf, type LeaseHandle } from "./v2.ts";
import { worldView } from "./world-state.ts";

const MAX_U32 = 0xffffffff;
const MAX_SAFE = Number.MAX_SAFE_INTEGER;
const MAX_PLAYERS = 3200;
const LINEN_ENTRY = 2589;
const SEEN_LOOT_TTL_S = 3600;
const SEEN_LOOT_CAP = 400;
const OFFER_COOLDOWN_S = 900;
const DECISION_TIMEOUT_MS = 60_000;
const TRIP_DURATION_MS = 300_000;
const LEASE_CMD_TTL_MS = 15_000;
const WITNESS_POLL_MS = 5_000;
const WITNESS_POLL_REPEATS = 60;
const RECONCILE_INTERVAL_S = 60;
const RECONCILE_TIMEOUT_S = 30;
const POLL_INTERVAL_S = 30;
const REPORT_INTERVAL_S = 300;
const TRIAL_DECISION_CAP = 8;
const VISIT_DECISION_CAP = 16;
const STAGE_DECISION_CAP = 8;

const AUDIT_FIELDS = [
  "loot_events", "loot_ineligible", "loot_other_item", "loot_stack_rejected", "loot_capacity", "loot_no_session",
  "observed", "ineligible", "stale", "inventory_changed", "reserve_blocked", "no_nearby_creature", "not_auctioneer",
  "requested", "candidate_failed", "travel_started", "travel_arrived", "travel_failed",
] as const;
type AuditField = (typeof AUDIT_FIELDS)[number];

const int = (n: unknown, lo: number, hi: number): n is number =>
  typeof n === "number" && Number.isInteger(n) && n >= lo && n <= hi;
const validUuid = (v: unknown): v is string =>
  typeof v === "string" && v.length === 36 &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v);
const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function nowSeconds(ctx: AdapterContext): number {
  return Math.floor(ctx.now() / 1000);
}

function formatDecisionId(nowSec: number, seq: number, group3: number, group4: number, guid: number): string {
  const p1 = (nowSec >>> 0).toString(16).padStart(8, "0");
  const p2 = (seq & 0xffff).toString(16).padStart(4, "0");
  const p3 = (group3 & 0xffff).toString(16).padStart(4, "0");
  const p4 = (group4 & 0xffff).toString(16).padStart(4, "0");
  const p5 = BigInt(guid >>> 0).toString(16).padStart(12, "0");
  return `${p1}-${p2}-${p3}-${p4}-${p5}`;
}

// ---------- seams (timers + durable trial journal) -------------------------------------------

export const auctionTimers: { after(ms: number, fn: () => void): () => void } = {
  after(ms, fn) {
    const t = setTimeout(fn, ms);
    (t as { unref?: () => void }).unref?.();
    return () => clearTimeout(t);
  },
};

export interface NativeLootOrigin {
  source: "native_loot_body";
  boot_id: string;
  character_guid: number;
  actor_generation: number;
  native_generation: number;
  observed_at_ms: number;
}

export interface AuctionJournalRecord {
  decision_id: string;
  owner: number;
  item: number;
  count: number;
  money: number;
  bid: number;
  buyout: number;
  at: number;
  attempt: number;
  native_origin?: NativeLootOrigin;
}

export function serializeAuctionJournal(r: AuctionJournalRecord): string {
  const payload: Record<string, unknown> = {
    source: "native_loot_event",
    decision_id: r.decision_id,
    owner: r.owner,
    item: r.item,
    entry: LINEN_ENTRY,
    count: r.count,
    money_before: r.money,
    bid: r.bid,
    buyout: r.buyout,
    observed_at: r.at,
    attempt_at: r.attempt,
    ...(r.native_origin ? { native_origin: r.native_origin } : {}),
  };
  return `${JSON.stringify(payload)}\n`;
}

function onceDirPath(): string {
  const base = process.env.AI_MMO_SIDECAR_ONCE_DIR || "/runtime-data/ai-mmo-once";
  return join(base, "ai-mmo-owned-auction-trial.once");
}

export const auctionJournal: {
  claim(r: AuctionJournalRecord): boolean;
  read(): string | null;
} = {
  claim(r) {
    const dir = onceDirPath();
    const file = join(dir, "intent.json");
    try {
      mkdirSync(dirname(dir), { recursive: true, mode: 0o700 });
      mkdirSync(dir, { mode: 0o700 });
      const raw = Buffer.from(serializeAuctionJournal(r), "utf8");
      const fd = openSync(file, "wx", 0o600);
      let ok = false;
      try {
        ok = writeSync(fd, raw) === raw.byteLength;
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      return ok;
    } catch {
      return false;
    }
  },
  read() {
    try {
      const raw = readFileSync(join(onceDirPath(), "intent.json"), "utf8").trim();
      return raw.length >= 2 && raw.length <= 2048 ? raw : null;
    } catch {
      return null;
    }
  },
};

// ---------- fixed cohort & live body tracking ------------------------------------------------

function fixedCohortGuids(env: Record<string, string | undefined> = process.env): Set<number> {
  const sizeRaw = env.AI_MMO_FIXED_COHORT_SIZE ?? "100";
  const size = /^\d+$/.test(sizeRaw) ? Number(sizeRaw) : NaN;
  const fixedSize = Number.isInteger(size) && size >= 1 && size <= 100 ? size : null;
  const raw = env.AI_MMO_SOUL_AUTONOMOUS_DUEL_GUIDS ?? "";
  if (!fixedSize || raw === "") return new Set();
  const parsed = new Set<number>();
  for (const term of raw.split(",")) {
    if (!/^\d+$/.test(term)) return new Set();
    const n = Number(term);
    if (!int(n, 1, MAX_U32) || parsed.has(n)) return new Set();
    parsed.add(n);
  }
  return parsed.size === fixedSize ? parsed : new Set();
}

interface BodyTable {
  bots: Map<number, PlayerRef>;
}

function bodyTable(ctx: AdapterContext): BodyTable {
  return ctx.state<BodyTable>("owned-auction-bodies", () => ({ bots: new Map() }));
}

function liveBot(ctx: AdapterContext, guid: number): PlayerRef | null {
  const world = worldView(ctx).current;
  const worldBot = world.bots.find((b) => b.guid === guid);
  const session = sessionOf(ctx, guid);
  const tracked = bodyTable(ctx).bots.get(guid);
  if (session) {
    if (!session.online || !session.player.is_bot) return null;
    if (worldBot && (worldBot.generation ?? session.generation) === session.generation) {
      return { ...worldBot, generation: session.generation, is_bot: true };
    }
    if (tracked && (tracked.generation ?? session.generation) === session.generation) {
      return { ...tracked, generation: session.generation, is_bot: true };
    }
    return { ...session.player, generation: session.generation, is_bot: true };
  }
  if (worldBot && worldBot.is_bot) return worldBot;
  return tracked && tracked.is_bot ? tracked : null;
}

function resolveBot(ctx: AdapterContext, ref: ActorRef | null | undefined): PlayerRef | null {
  if (!ref) return null;
  const p = liveBot(ctx, ref.guid);
  return p && (p.generation ?? 0) === ref.generation ? p : null;
}

function liveBotsInWorld(ctx: AdapterContext): PlayerRef[] | null {
  const world = worldView(ctx).current;
  const map = new Map<number, PlayerRef>();
  for (const [guid] of bodyTable(ctx).bots) {
    const live = liveBot(ctx, guid);
    if (live) map.set(guid, live);
  }
  for (const b of world.bots) {
    const live = liveBot(ctx, b.guid);
    if (live) map.set(b.guid, live);
  }
  if (map.size + world.humans.length > MAX_PLAYERS) return null;
  return [...map.values()];
}

async function safeObserve(
  ctx: AdapterContext,
  guid: number,
  generation: number,
  kinds: readonly string[],
  params?: Record<string, unknown>,
): Promise<Record<string, Record<string, unknown>> | null> {
  try {
    return await observe(ctx, guid, generation, kinds, params);
  } catch {
    return null;
  }
}

async function postAuthority(
  path: string,
  body: unknown,
): Promise<{ status: number; json: Record<string, unknown> | null }> {
  try {
    return await callRoute(featureRoutes.soulAuthority, path, body);
  } catch {
    return { status: 0, json: null };
  }
}

function sendReceipt(decisionId: string, guid: number, outcome: "issued" | "rejected" | "unknown"): void {
  void postAuthority("/receipt", {
    decision_id: decisionId,
    character_guid: guid,
    player_guid: guid,
    outcome,
  });
}

function endTripHandle(handle: LeaseHandle | null | undefined): void {
  if (!handle) return;
  const p = handle.phase();
  if (p === "walking" || p === "arrived" || p === "starting" || p === "admitted") {
    void handle.step("end_trip").catch(() => {
      handle.cancel("end_trip");
    });
  }
}

async function runCommandLease(
  ctx: AdapterContext,
  guid: number,
  ttlMs: number,
  adapter: "auction_list" | "auction_buy" | "auction_pickup" | "auction_collect",
  params: Record<string, unknown>,
): Promise<"issued" | "rejected" | "unknown"> {
  const fence = fenceFor(ctx.queued(), guid, { ttl_ms: Math.max(1, ttlMs) });
  if (!fence) return "rejected";
  const handle = lease(ctx.queued(), { adapter, fence, params });
  const admission = await handle.admitted;
  if (!admission.ok || !admission.admitted) {
    return admission.error === "timeout" ? "unknown" : "rejected";
  }
  const terminal = await handle.terminal;
  if (terminal.synthetic) return "unknown";
  if (terminal.phase === "completed" && terminal.receipt.submitted === true) return "issued";
  return terminal.phase === "denied" || terminal.phase === "failed" ? "rejected" : "unknown";
}

function startBoundedReconcileLoop(fn: () => Promise<boolean | void>): void {
  let remaining = WITNESS_POLL_REPEATS;
  const step = () => {
    if (remaining <= 0) return;
    remaining -= 1;
    auctionTimers.after(WITNESS_POLL_MS, () => {
      void Promise.resolve(fn())
        .catch(() => {})
        .finally(() => {
          if (remaining > 0) step();
        });
    });
  };
  step();
}

// ---------- state definitions ----------------------------------------------------------------

interface SeenLoot {
  owner: number;
  actor: ActorRef;
  item: number;
  count: number;
  bag: number;
  slot: number;
  at: number;
  native_origin?: NativeLootOrigin;
  decided?: boolean;
  bid?: number;
  buyout?: number;
  unitPrice?: number;
  money?: number;
  attempt?: number;
  approved?: string;
  decision_id?: string;
}

interface RouteInfo {
  spawn_id: number;
  distance_yards: number;
  snapshot: string;
  mail_id?: number;
  role?: string;
  quantity?: number;
  buyout_copper?: number;
  wallet_copper?: number;
  collect_copper?: number;
}

interface TrialJob {
  id: string;
  stage: "deciding" | "decided" | "claiming" | "claimed" | "travelling" | "travel_finished";
  record: SeenLoot;
  snapshot: string;
  bags: string;
  bid: number;
  buyout: number;
  unitPrice: number;
  auctioneerGuid?: number;
  route?: RouteInfo;
  trip?: LeaseHandle;
  deadlineMs?: number;
  claimOnce: (r: AuctionJournalRecord) => boolean;
  cancelTimeout?: () => void;
  drive: () => Promise<void>;
}

interface TrialState {
  done: boolean;
  seen: Map<number, SeenLoot>;
  pending: TrialJob | null;
  polling: boolean;
  decisions: number;
  sequence: number;
  reconcileAt: number;
  reconcilePending: boolean;
  reconcileDeadline: number;
  reconcileJob: object | null;
  reconcileEnded: boolean;
  reconcileAuctionId: number | null;
  counts: Partial<Record<AuditField, number>>;
  lastReport: number;
  nextDrive: number;
  nextPoll: number;
}

interface VisitJob {
  id: string;
  stage: "deciding" | "decided" | "claiming" | "claimed" | "travelling" | "travel_finished";
  actor: ActorRef;
  guid: number;
  generation: number;
  boot: string;
  auction: number;
  kind: "auctioneer" | "mailbox";
  wantRole: "buyer" | "seller";
  routeSnapshot: string;
  journalItem: number;
  journalCount: number;
  journalBuyout: number;
  trip?: LeaseHandle;
  deadlineMs: number;
  cancelTimeout?: () => void;
}

interface VisitState {
  pending: VisitJob | null;
  starting: boolean;
  decisions: number;
  sequence: number;
  seen: Map<string, number>;
}

interface ActionJob {
  id: string;
  stage: "deciding" | "decided" | "claiming" | "claimed" | "done";
  cancelTimeout?: () => void;
}

interface PurchaseState {
  pending: ActionJob | null;
  starting: boolean;
  decisions: number;
  sequence: number;
  seen: Map<string, number>;
  reported: Set<string>;
}

interface PickupState {
  pending: ActionJob | null;
  starting: boolean;
  decisions: number;
  sequence: number;
  seen: Map<string, number>;
  reported: Set<string>;
  completed: Set<number>;
}

interface CollectionState {
  pending: ActionJob | null;
  starting: boolean;
  decisions: number;
  sequence: number;
  seen: Map<string, number>;
}

function trialState(ctx: AdapterContext): TrialState {
  return ctx.state<TrialState>("owned-auction-trial", () => ({
    done: false, seen: new Map(), pending: null, polling: false, decisions: 0, sequence: 0,
    reconcileAt: 0, reconcilePending: false, reconcileDeadline: 0, reconcileJob: null, reconcileEnded: false,
    reconcileAuctionId: null, counts: {}, lastReport: nowSeconds(ctx), nextDrive: 0, nextPoll: 0,
  }));
}

function visitState(ctx: AdapterContext): VisitState {
  return ctx.state<VisitState>("owned-auction-visit", () => ({
    pending: null, starting: false, decisions: 0, sequence: 0, seen: new Map(),
  }));
}

function purchaseState(ctx: AdapterContext): PurchaseState {
  return ctx.state<PurchaseState>("owned-auction-purchase", () => ({
    pending: null, starting: false, decisions: 0, sequence: 0, seen: new Map(), reported: new Set(),
  }));
}

function pickupState(ctx: AdapterContext): PickupState {
  return ctx.state<PickupState>("owned-auction-pickup", () => ({
    pending: null, starting: false, decisions: 0, sequence: 0, seen: new Map(), reported: new Set(), completed: new Set(),
  }));
}

function collectionState(ctx: AdapterContext): CollectionState {
  return ctx.state<CollectionState>("owned-auction-collection", () => ({
    pending: null, starting: false, decisions: 0, sequence: 0, seen: new Map(),
  }));
}

function count(T: TrialState, key: AuditField): void {
  T.counts[key] = Math.min(1_000_000, (T.counts[key] ?? 0) + 1);
}

export function ownedAuctionStatus(ctx: AdapterContext) {
  const T = trialState(ctx), V = visitState(ctx), B = purchaseState(ctx), P = pickupState(ctx), C = collectionState(ctx);
  return {
    trial: {
      done: T.done,
      pending: T.pending !== null,
      decisions: T.decisions,
      seen: T.seen.size,
      reconcileAt: T.reconcileAt,
      reconcilePending: T.reconcilePending,
      reconcileEnded: T.reconcileEnded,
      reconcileAuctionId: T.reconcileAuctionId,
    },
    visit: { pending: V.pending !== null, decisions: V.decisions },
    purchase: { pending: B.pending !== null, decisions: B.decisions, reported: B.reported.size },
    pickup: { pending: P.pending !== null, decisions: P.decisions, completed: [...P.completed] },
    collection: { pending: C.pending !== null, decisions: C.decisions },
  };
}

// ---------- 1. Trial: loot observation, quote, trip/list, audit (04_owned_auction_trial.lua) -

function nativeOriginOf(ctx: AdapterContext, player: PlayerRef, nowSec: number): NativeLootOrigin | undefined {
  const boot = nativeSessionsReady(ctx);
  const session = sessionOf(ctx, player.guid);
  const gen = player.generation ?? 0;
  if (!validUuid(boot) || !session || !session.online || session.generation !== gen ||
      !int(session.native_generation, 1, MAX_SAFE) || !int(gen, 0, MAX_SAFE) || nowSec < 1) {
    return undefined;
  }
  return {
    source: "native_loot_body",
    boot_id: boot,
    character_guid: player.guid,
    actor_generation: gen,
    native_generation: session.native_generation,
    observed_at_ms: nowSec * 1000,
  };
}

export function reportOwnedAuctionTrial(ctx: AdapterContext, nowSec = nowSeconds(ctx)): boolean {
  const T = trialState(ctx);
  if (nowSec - T.lastReport < REPORT_INTERVAL_S) return false;
  const parts = [
    `[ai-mmo] owned_auction_trial_audit window_seconds=${Math.max(0, nowSec - T.lastReport)}`,
    `done=${T.done ? 1 : 0}`,
    `pending=${T.pending ? 1 : 0}`,
    `decisions=${T.decisions}`,
    ...AUDIT_FIELDS.map((k) => `${k}=${T.counts[k] ?? 0}`),
  ];
  console.log(parts.join(" "));
  T.counts = {};
  T.lastReport = nowSec;
  return true;
}

export function observeLoot(ctx: AdapterContext, event: EventOf<"player.loot_item">): boolean {
  const T = trialState(ctx);
  const nowSec = nowSeconds(ctx);
  count(T, "loot_events");
  if (T.done) return false;
  const cohort = fixedCohortGuids();
  const id = event.player.guid;
  if (!event.player.is_bot || (cohort.size > 0 && !cohort.has(id))) {
    count(T, "loot_ineligible");
    return false;
  }
  if (event.entry !== LINEN_ENTRY) {
    count(T, "loot_other_item");
    return false;
  }
  if (event.count !== event.stack_count || event.count < 1 || event.count > 20) {
    count(T, "loot_stack_rejected");
    return false;
  }
  let n = 0;
  for (const [key, r] of T.seen) {
    if (nowSec - r.at > SEEN_LOOT_TTL_S) T.seen.delete(key);
    else n += 1;
  }
  if (n >= SEEN_LOOT_CAP && !T.seen.has(id)) {
    count(T, "loot_capacity");
    return false;
  }
  const live = liveBot(ctx, id);
  if (!live || (event.player.generation !== undefined && (live.generation ?? 0) !== event.player.generation)) {
    count(T, "loot_no_session");
    return false;
  }
  const actor = capture(live);
  T.seen.set(id, {
    owner: id,
    actor,
    item: event.item_guid,
    count: event.count,
    bag: event.bag,
    slot: event.slot,
    at: nowSec,
    native_origin: nativeOriginOf(ctx, live, nowSec),
  });
  count(T, "observed");
  return true;
}

interface EconomicFacts {
  source: "native_loot_and_inventory";
  item_id: 2589;
  stack_count: number;
  retained_count: number;
  wallet_copper: number;
  bag_slots: number;
  occupied_slots: number;
  free_slots: number;
  buyer_demand: "unknown";
}

function bagSnapshot(f: EconomicFacts): string {
  return [f.bag_slots, f.occupied_slots, f.free_slots, f.retained_count, f.wallet_copper, f.item_id, f.stack_count].join(":");
}

function validRoute(raw: unknown): raw is RouteInfo {
  return isRecord(raw) && typeof raw.snapshot === "string" && raw.snapshot.length > 0 && raw.snapshot.length <= 200 &&
    int(raw.spawn_id, 1, MAX_U32) && typeof raw.distance_yards === "number" &&
    Number.isFinite(raw.distance_yards) && raw.distance_yards > 5 && raw.distance_yards <= 1500;
}

function eligibleListingRead(q: Record<string, unknown>, owner: number): boolean {
  const cohort = fixedCohortGuids();
  if (q.bot !== true || q.alive !== true || q.in_combat !== false) return false;
  if (q.cohort === false || (cohort.size > 0 && !cohort.has(owner))) return false;
  if (typeof q.tailoring === "number" && q.tailoring < 75) return false;
  if (typeof q.first_aid === "number" && q.first_aid < 80) return false;
  return q.quest_for_item === false;
}

interface QuotedListing {
  record: SeenLoot;
  live: PlayerRef;
  snapshot: string;
  observation: EconomicFacts | null;
  bags: string | null;
  bid: number;
  buyout: number;
  unitPrice: number;
  money: number;
  attempt: number;
  auctioneerGuid?: number;
  route?: RouteInfo;
}

function evaluateListingQuote(
  ctx: AdapterContext,
  T: TrialState,
  r: SeenLoot,
  live: PlayerRef,
  q: Record<string, unknown>,
  nowSec: number,
  target: { kind: "npc"; npc: Record<string, unknown> } | { kind: "route" },
): QuotedListing | null {
  if (T.done) return null;
  if (!eligibleListingRead(q, r.owner)) {
    count(T, "ineligible");
    return null;
  }
  if (nowSec - r.at > SEEN_LOOT_TTL_S) {
    count(T, "stale");
    return null;
  }
  if (r.native_origin) {
    const liveOrigin = nativeOriginOf(ctx, live, nowSec);
    if (!liveOrigin || liveOrigin.boot_id !== r.native_origin.boot_id ||
        liveOrigin.character_guid !== r.native_origin.character_guid ||
        liveOrigin.actor_generation !== r.native_origin.actor_generation ||
        liveOrigin.native_generation !== r.native_origin.native_generation) {
      count(T, "stale");
      return null;
    }
  }
  const item = q.item;
  if (!isRecord(item) || item.guid !== r.item || item.entry !== LINEN_ENTRY ||
      item.count !== r.count || item.owned !== true || !int(item.sell_price, 0, MAX_U32)) {
    count(T, "inventory_changed");
    T.seen.delete(r.owner);
    return null;
  }
  // Classic 1.60 lists linen as a commodity at one unit price (bid == buyout == unit * count, equal to 3.3.5's buyout).
  const sellPrice = item.sell_price as number;
  const unitPrice = ctx.core === "forever"
    ? Math.max(1, sellPrice * 4)
    : Math.max(1, Math.ceil((Math.max(1, sellPrice * r.count * 2) * 2) / r.count));
  const buyout = ctx.core === "forever" ? unitPrice * r.count : Math.max(1, sellPrice * r.count * 2) * 2;
  const bid = ctx.core === "forever" ? buyout : Math.max(1, sellPrice * r.count * 2);
  const money = q.money;
  const carried = q.carried;
  if (r.count < 2 || buyout > 10000 || !int(money, 1100, MAX_U32) || !int(carried, 0, MAX_U32) || carried - r.count < 2) {
    count(T, "reserve_blocked");
    return null;
  }
  let auctioneerGuid: number | undefined;
  let route: RouteInfo | undefined;
  if (target.kind === "npc") {
    if (target.npc.auctioneer !== true) {
      count(T, "not_auctioneer");
      return null;
    }
    if (target.npc.interactable === false || !int(target.npc.guid, 1, MAX_U32)) return null;
    auctioneerGuid = target.npc.guid;
  } else {
    if (!validRoute(q.route)) return null;
    route = q.route;
  }
  let observation: EconomicFacts | null = null;
  const bags = q.bags;
  if (isRecord(bags) && int(bags.bag_slots, 16, 160) && int(bags.occupied_slots, 0, 160) &&
      int(bags.free_slots, 0, 160) && bags.occupied_slots + bags.free_slots === bags.bag_slots) {
    observation = {
      source: "native_loot_and_inventory",
      item_id: LINEN_ENTRY,
      stack_count: r.count,
      retained_count: carried - r.count,
      wallet_copper: money,
      bag_slots: bags.bag_slots,
      occupied_slots: bags.occupied_slots,
      free_slots: bags.free_slots,
      buyer_demand: "unknown",
    };
  }
  r.bid = bid;
  r.buyout = buyout;
  r.unitPrice = unitPrice;
  r.money = money;
  r.attempt = nowSec;
  const snapshot = [
    r.owner, r.item, r.count, r.bag, r.slot, r.at, bid, buyout, money,
    auctioneerGuid !== undefined ? String(auctioneerGuid) : `trip:${route!.snapshot}`,
    scopeOf(live),
  ].join("|");
  return {
    record: r,
    live,
    snapshot,
    observation,
    bags: observation ? bagSnapshot(observation) : null,
    bid,
    buyout,
    unitPrice,
    money,
    attempt: nowSec,
    auctioneerGuid,
    route,
  };
}

async function readFreshListingQuote(
  ctx: AdapterContext,
  T: TrialState,
  r: SeenLoot,
  auctioneerGuid?: number,
): Promise<QuotedListing | null> {
  const nowSec = nowSeconds(ctx);
  if (nowSec - r.at > SEEN_LOOT_TTL_S) {
    count(T, "stale");
    return null;
  }
  const live = resolveBot(ctx, r.actor);
  if (!live) {
    T.seen.delete(r.owner);
    return null;
  }
  const data = await safeObserve(ctx, live.guid, live.generation ?? 0, ["auction_listing_quote"], {
    bag: r.bag,
    slot: r.slot,
    item_guid: r.item,
    ...(auctioneerGuid !== undefined ? { auctioneer_guid: auctioneerGuid } : {}),
  });
  const q = data?.auction_listing_quote;
  if (!q) return null;
  if (auctioneerGuid !== undefined) {
    if (!isRecord(q.auctioneer)) return null;
    return evaluateListingQuote(ctx, T, r, live, q, nowSec, { kind: "npc", npc: q.auctioneer });
  }
  return evaluateListingQuote(ctx, T, r, live, q, nowSec, { kind: "route" });
}

async function emitTravelOutcome(
  ctx: AdapterContext,
  player: PlayerRef,
  decisionId: string,
  spawnId: number,
  phase: "completed" | "failed",
): Promise<void> {
  let soul = knownSoulForBot(ctx, player.guid);
  if (!soul) {
    try {
      soul = await soulForBot(ctx, player.guid);
    } catch {
      soul = null;
    }
  }
  if (!soul) return;
  enqueueLifeEvent(
    ctx,
    { guid: player.guid, generation: player.generation ?? 0 },
    soul,
    `auction.travel.${phase}`,
    `auction:travel:${decisionId}:${phase}`,
    {
      decision_id: decisionId,
      spawn_id: spawnId,
      available_adapters: [],
      evidence_source: "native_auction_trip",
      listing_verified: false,
      sale_verified: false,
    },
  );
}

async function attemptListing(
  ctx: AdapterContext,
  T: TrialState,
  r: SeenLoot,
  auctioneerGuid: number,
  claimOnce: (rec: AuctionJournalRecord) => boolean,
  tripLeaseId?: string,
): Promise<"issued" | "rejected" | "unknown"> {
  const fresh = await readFreshListingQuote(ctx, T, r, auctioneerGuid);
  if (!fresh || r.approved !== fresh.snapshot || !r.decision_id) return "rejected";
  r.approved = undefined;
  T.done = true;
  const journalRecord: AuctionJournalRecord = {
    decision_id: r.decision_id,
    owner: r.owner,
    item: r.item,
    count: r.count,
    money: fresh.money,
    bid: fresh.bid,
    buyout: fresh.buyout,
    at: r.at,
    attempt: Math.max(r.at, fresh.attempt),
    native_origin: r.native_origin,
  };
  if (!claimOnce(journalRecord)) {
    console.log("[ai-mmo] owned_auction_trial outcome=rejected_or_indeterminate");
    return "rejected";
  }
  const outcome = await runCommandLease(ctx, fresh.live.guid, LEASE_CMD_TTL_MS, "auction_list", {
    bag: r.bag,
    slot: r.slot,
    item_guid: r.item,
    count: r.count,
    unit_price: fresh.unitPrice,
    auctioneer_guid: auctioneerGuid,
    ...(tripLeaseId ? { trip_lease_id: tripLeaseId } : {}),
  });
  console.log(`[ai-mmo] owned_auction_trial outcome=${outcome === "issued" ? "submitted_unconfirmed" : "rejected_or_indeterminate"}`);
  return outcome;
}

function startTrialRequest(
  ctx: AdapterContext,
  T: TrialState,
  quoted: QuotedListing,
  claimOnce: (rec: AuctionJournalRecord) => boolean,
): boolean {
  const r = quoted.record;
  if (T.pending || T.decisions >= TRIAL_DECISION_CAP || r.decided) return false;
  if (!quoted.observation || !quoted.bags) {
    count(T, "candidate_failed");
    return false;
  }
  r.decided = true;
  T.decisions += 1;
  T.sequence += 1;
  count(T, "requested");

  const nowSec = nowSeconds(ctx);
  const id = formatDecisionId(nowSec, T.sequence, 0x4000, 0x8000, r.owner);
  const { snapshot, bags, bid, buyout, unitPrice, auctioneerGuid, route, observation } = quoted;

  const finish = () => {
    if (T.pending !== job) return;
    job.cancelTimeout?.();
    if (job.trip) endTripHandle(job.trip);
    T.pending = null;
  };

  const current = async (): Promise<QuotedListing | null> => {
    if (T.pending !== job || T.done || T.seen.get(r.owner) !== r) return null;
    const fresh = await readFreshListingQuote(ctx, T, r, route ? undefined : auctioneerGuid);
    if (!fresh || fresh.record !== r || fresh.snapshot !== snapshot || fresh.bags !== bags) return null;
    return fresh;
  };

  const settleTravelArrival = async (arrivedGuid: number) => {
    if (T.pending !== job || job.stage !== "travelling") return;
    job.stage = "travel_finished";
    const live = resolveBot(ctx, r.actor);
    if (!live || (job.deadlineMs !== undefined && ctx.now() >= job.deadlineMs) || !int(arrivedGuid, 1, MAX_U32)) {
      if (live && route) {
        count(T, "travel_failed");
        await emitTravelOutcome(ctx, live, id, route.spawn_id, "failed");
        sendReceipt(id, r.owner, "rejected");
      } else {
        sendReceipt(id, r.owner, "unknown");
      }
      finish();
      return;
    }
    count(T, "travel_arrived");
    await emitTravelOutcome(ctx, live, id, route!.spawn_id, "completed");
    const fresh = await readFreshListingQuote(ctx, T, r, arrivedGuid);
    if (fresh && fresh.record === r && fresh.bags === bags && fresh.bid === bid && fresh.buyout === buyout) {
      r.approved = fresh.snapshot;
      r.decision_id = id;
      const outcome = await attemptListing(ctx, T, r, arrivedGuid, claimOnce, job.trip?.lease_id);
      sendReceipt(id, r.owner, outcome);
      finish();
      return;
    }
    sendReceipt(id, r.owner, "rejected");
    finish();
  };

  const settleTravelFailure = async (actorLost: boolean) => {
    if (T.pending !== job || job.stage !== "travelling") return;
    job.stage = "travel_finished";
    const live = resolveBot(ctx, r.actor);
    if (actorLost || !live) {
      sendReceipt(id, r.owner, "unknown");
      finish();
      return;
    }
    count(T, "travel_failed");
    if (route) await emitTravelOutcome(ctx, live, id, route.spawn_id, "failed");
    sendReceipt(id, r.owner, "rejected");
    finish();
  };

  const job: TrialJob = {
    id,
    stage: "deciding",
    record: r,
    snapshot,
    bags,
    bid,
    buyout,
    unitPrice,
    auctioneerGuid,
    route,
    claimOnce,
    async drive() {
      if (T.pending !== job || job.stage !== "travelling") return;
      const live = resolveBot(ctx, r.actor);
      if (!live) {
        await settleTravelFailure(true);
        return;
      }
      if (job.deadlineMs !== undefined && ctx.now() >= job.deadlineMs) {
        await settleTravelFailure(false);
      }
    },
  };
  T.pending = job;
  job.cancelTimeout = auctionTimers.after(DECISION_TIMEOUT_MS, () => {
    if (T.pending === job && job.stage !== "travelling") finish();
  });

  const hours = ctx.core === "forever" ? 24 : 12;
  const description = (route
    ? `First walk toward the observed auctioneer about ${Math.floor(route.distance_yards)} yards away, for at most five minutes. Route and live NPC availability are unverified. `
    : "") +
    `Attempt listing earned item GUID ${r.item}, linen entry 2589, count ${r.count}, starting bid ${bid} copper, buyout ${buyout} copper, for ${hours} hours; wallet ${quoted.money} copper. Price is a trial quote, not observed market value.`;

  ctx.background("owned-auction-trial", async (bg) => {
    const decide = await postAuthority("/decide", {
      decision_id: id,
      character_guid: r.owner,
      player_guid: r.owner,
      channel: "activity",
      message: route
        ? "You observed earned inventory and a known auctioneer location. Decide whether to attempt a five-minute selling trip for this exact stack and quote, or keep it and continue your work."
        : "You observed earned inventory and a nearby auctioneer. Decide whether selling this stack now serves your goal, or keep it and continue your work.",
      snapshot,
      economic_observation: observation,
      context: (`Source: native loot and inventory. Not human chat or a sale receipt. Retain at least 2 linen and native deposit reserve. Buyer demand is unknown. Current activity: ${describeProgress(bg, r.owner)}`).slice(0, 4000),
      options: [{ action: "list_auction", description: description.slice(0, 500) }],
    });
    if (T.pending !== job || job.stage !== "deciding") return;
    job.stage = "decided";
    if (!(await current())) {
      finish();
      return;
    }
    if (decide.status !== 200 || decide.json?.choice !== "accept" || decide.json?.action !== "list_auction") {
      console.log("[ai-mmo] owned_auction_trial decision=declined_or_unavailable");
      finish();
      return;
    }

    job.stage = "claiming";
    const claim = await postAuthority("/claim", {
      decision_id: id,
      character_guid: r.owner,
      player_guid: r.owner,
      snapshot,
    });
    if (T.pending !== job || job.stage !== "claiming") return;
    job.stage = "claimed";
    const freshAfterClaim = await current();
    if (!freshAfterClaim || claim.status !== 200 || claim.json?.action !== "list_auction") {
      finish();
      return;
    }

    if (route) {
      const fence = fenceFor(bg.queued(), freshAfterClaim.live.guid, { ttl_ms: TRIP_DURATION_MS });
      if (!fence) {
        sendReceipt(id, r.owner, "rejected");
        finish();
        return;
      }
      const handle = lease(bg.queued(), {
        adapter: "auction_trip",
        fence,
        params: { decision_id: id, route_snapshot: route.snapshot },
      });
      job.trip = handle;
      const admission = await handle.admitted;
      if (T.pending !== job) {
        endTripHandle(handle);
        return;
      }
      if (!admission.ok || !admission.admitted) {
        job.trip = undefined;
        sendReceipt(id, r.owner, admission.error === "timeout" ? "unknown" : "rejected");
        finish();
        return;
      }
      count(T, "travel_started");
      job.stage = "travelling";
      job.deadlineMs = bg.now() + TRIP_DURATION_MS;
      handle.onUpdate((u) => {
        if (u.phase === "arrived") {
          const arrivedNpc = Number(u.receipt.auctioneer_guid);
          bg.background("owned-auction-trial-arrival", () => settleTravelArrival(arrivedNpc));
        }
      });
      void handle.terminal.then((term) => {
        if (T.pending !== job || job.stage !== "travelling") return;
        const lost = term.phase === "revoked" || term.reason === "actor_unavailable" ||
          term.reason === "stale_generation" || term.reason === "stale_boot";
        bg.background("owned-auction-trial-trip-end", () => settleTravelFailure(lost));
      });
      return;
    }

    r.approved = snapshot;
    r.decision_id = id;
    const outcome = await attemptListing(bg, T, r, auctioneerGuid!, claimOnce);
    sendReceipt(id, r.owner, outcome);
    finish();
  });

  return true;
}

export async function pollOwnedAuctionTrial(
  ctx: AdapterContext,
  claimOnce: (rec: AuctionJournalRecord) => boolean = (rec) => auctionJournal.claim(rec),
): Promise<void> {
  const T = trialState(ctx);
  if (T.pending) await T.pending.drive();
  if (T.done || T.pending || T.polling) return;
  T.polling = true;
  try {
    const nowSec = nowSeconds(ctx);
    for (const [id, r] of [...T.seen.entries()]) {
      if (T.done || T.pending) return;
      const live = nowSec - r.at <= SEEN_LOOT_TTL_S ? resolveBot(ctx, r.actor) : null;
      if (!live) {
        count(T, "stale");
        T.seen.delete(id);
        continue;
      }
      if (r.decided) continue;
      const data = await safeObserve(ctx, live.guid, live.generation ?? 0, ["auction_listing_quote"], {
        bag: r.bag,
        slot: r.slot,
        item_guid: r.item,
      });
      if (T.done || T.pending) return;
      const q = data?.auction_listing_quote;
      if (!q) {
        count(T, "candidate_failed");
        continue;
      }
      if (!eligibleListingRead(q, r.owner)) {
        count(T, "ineligible");
        continue;
      }
      const nearby = Array.isArray(q.nearby) ? q.nearby.filter(isRecord) : [];
      if (nearby.length === 0) count(T, "no_nearby_creature");
      for (const npc of nearby.slice(0, 12)) {
        const quoted = evaluateListingQuote(ctx, T, r, live, q, nowSeconds(ctx), { kind: "npc", npc });
        if (quoted && startTrialRequest(ctx, T, quoted, claimOnce)) return;
        if (T.done || T.pending || r.decided || !T.seen.has(id)) break;
      }
      if (T.done || T.pending || r.decided || !T.seen.has(id) || !validRoute(q.route)) continue;
      const routeQuote = evaluateListingQuote(ctx, T, r, live, q, nowSeconds(ctx), { kind: "route" });
      if (routeQuote && startTrialRequest(ctx, T, routeQuote, claimOnce)) return;
    }
  } finally {
    T.polling = false;
  }
}

// ---------- 2. Reconciliation loop (04_owned_auction_trial.lua T.reconcile) ------------------

interface ParsedJournal {
  decision_id?: string;
  owner: number;
  item?: number;
  count?: number;
  buyout?: number;
  native_origin?: NativeLootOrigin;
}

function parseJournal(raw: string): ParsedJournal | null {
  try {
    const v = JSON.parse(raw);
    if (!isRecord(v) || !int(v.owner, 1, MAX_U32)) return null;
    return v as unknown as ParsedJournal;
  } catch {
    return null;
  }
}

export async function reconcileOwnedAuctionTrial(
  ctx: AdapterContext,
  readJournal: () => string | null = () => auctionJournal.read(),
): Promise<boolean> {
  const T = trialState(ctx);
  const nowSec = nowSeconds(ctx);
  if (T.reconcilePending && nowSec >= T.reconcileDeadline) {
    T.reconcilePending = false;
    T.reconcileJob = null;
  }
  if (T.reconcileEnded || T.reconcilePending || nowSec < T.reconcileAt) return false;
  T.reconcileAt = nowSec + RECONCILE_INTERVAL_S;
  const raw = readJournal();
  if (typeof raw !== "string" || raw.length < 2 || raw.length > 2048) return false;

  const job = {};
  T.reconcileJob = job;
  T.reconcilePending = true;
  T.reconcileDeadline = nowSec + RECONCILE_TIMEOUT_S;

  ctx.background("owned-auction-reconcile", async (bg) => {
    const request: Record<string, unknown> = { intent_json: raw };
    const journal = parseJournal(raw);
    const boot = nativeSessionsReady(bg);

    if (journal && isRecord(journal.native_origin) && boot && journal.native_origin.boot_id === boot &&
        int(journal.item, 1, MAX_U32)) {
      const live = liveBot(bg, journal.owner);
      if (live && (live.generation ?? 0) === journal.native_origin.actor_generation) {
        const obs = await safeObserve(bg, journal.owner, live.generation ?? 0, ["auction_witness"], {
          kind: "listing",
          item_guid: journal.item,
        });
        const w = obs?.auction_witness?.witness;
        if (isRecord(w) && w.boot_id === journal.native_origin.boot_id && w.character_guid === journal.owner &&
            w.item_guid === journal.item && w.native_generation === journal.native_origin.native_generation) {
          request.native_listing = { ...w, actor_generation: journal.native_origin.actor_generation };
        }
      }
    }

    if (journal && T.reconcileAuctionId && boot) {
      const live = liveBot(bg, journal.owner);
      if (live) {
        const obs = await safeObserve(bg, journal.owner, live.generation ?? 0, ["auction_witness"], {
          kind: "collection",
          auction_id: T.reconcileAuctionId,
        });
        const w = obs?.auction_witness?.witness;
        if (isRecord(w) && w.boot_id === boot && w.character_guid === journal.owner &&
            w.auction_id === T.reconcileAuctionId) {
          request.native_collection = { ...w, actor_generation: live.generation ?? 0 };
        }
      }
    }

    if (T.reconcileJob !== job) return;
    const res = await postAuthority("/auction-reconcile", request);
    if (T.reconcileJob !== job) return;
    T.reconcileJob = null;
    T.reconcilePending = false;

    if (res.status === 200 && res.json) {
      const phase = typeof res.json.phase === "string" ? res.json.phase : "";
      if (int(res.json.auction_id, 1, MAX_U32)) {
        T.reconcileAuctionId = res.json.auction_id;
      }
      const auctionId = T.reconcileAuctionId;
      if (phase === "listing_verified" && auctionId) {
        const bought = await considerAuctionPurchase(bg, raw, auctionId);
        if (!bought && !purchaseState(bg).pending) {
          await considerAuctioneerVisit(bg, raw, auctionId);
        }
      }
      if (phase === "sale_mail_verified" && auctionId) {
        const collected = await considerAuctionCollection(bg, raw, auctionId);
        if (!collected && !collectionState(bg).pending) {
          await considerMailboxVisit(bg, raw, auctionId, "seller");
        }
      }
      if (auctionId) {
        const P = pickupState(bg);
        const picked = await considerAuctionPickup(bg, raw, auctionId);
        if (!picked && !P.pending && !P.completed.has(auctionId)) {
          await considerMailboxVisit(bg, raw, auctionId, "buyer");
        }
      }
      if (phase === "expired_return_verified" ||
          (phase === "seller_wallet_collected" && auctionId !== null && pickupState(bg).completed.has(auctionId))) {
        T.reconcileEnded = true;
      }
    } else if (res.status === 409) {
      const reason = typeof res.json?.reason === "string" ? res.json.reason : "";
      if (reason !== "auction_collection_actor_not_current" && reason !== "auction_listing_actor_not_current") {
        T.reconcileEnded = true;
      }
    }
  });

  return true;
}

// ---------- 3. Independent visits (04_owned_auction_visit.lua) -------------------------------

function visitEnabled(): boolean {
  return process.env.AI_MMO_OWNED_AUCTION_TRIAL === "1";
}

async function readVisitRoute(
  ctx: AdapterContext,
  player: PlayerRef,
  kind: "auctioneer" | "mailbox",
  auction: number,
  journal: ParsedJournal,
): Promise<RouteInfo | null> {
  const reader = kind === "auctioneer" ? "auction_lot_route" : "mailbox_route";
  const params: Record<string, unknown> = {
    auction_id: auction,
    ...(kind === "mailbox" && int(journal.item, 1, MAX_U32) ? { item_guid: journal.item } : {}),
    ...(kind === "mailbox" && int(journal.count, 1, 20) ? { quantity: journal.count } : {}),
    ...(kind === "mailbox" && int(journal.buyout, 1, 10000) ? { buyout_copper: journal.buyout } : {}),
  };
  const data = await safeObserve(ctx, player.guid, player.generation ?? 0, [reader], params);
  const r = data?.[reader];
  if (!r || r.available !== true || !validRoute(r)) return null;
  return r;
}

function startVisit(
  ctx: AdapterContext,
  player: PlayerRef,
  auction: number,
  kind: "auctioneer" | "mailbox",
  wantRole: "buyer" | "seller",
  route: RouteInfo,
  journal: ParsedJournal,
): boolean {
  const V = visitState(ctx);
  const boot = nativeSessionsReady(ctx);
  if (!visitEnabled() || V.pending || V.decisions >= VISIT_DECISION_CAP || !boot) return false;
  const actor = capture(player);
  const guid = player.guid;
  const generation = actor.generation;
  const action = kind === "auctioneer" ? "visit_auctioneer" : "visit_mailbox";
  const snapshot = [action, boot, guid, generation, auction, wantRole, route.snapshot].join("|");
  const nowSec = nowSeconds(ctx);
  const prior = V.seen.get(snapshot);
  if (prior !== undefined && nowSec - prior < OFFER_COOLDOWN_S) return false;
  V.seen.set(snapshot, nowSec);
  V.decisions += 1;
  V.sequence += 1;

  const id = formatDecisionId(nowSec, V.sequence, 0x4001, 0x8000, guid);
  const job: VisitJob = {
    id,
    stage: "deciding",
    actor,
    guid,
    generation,
    boot,
    auction,
    kind,
    wantRole,
    routeSnapshot: route.snapshot,
    journalItem: journal.item ?? 0,
    journalCount: journal.count ?? 0,
    journalBuyout: journal.buyout ?? 0,
    deadlineMs: 0,
  };
  V.pending = job;

  const finish = () => {
    if (V.pending !== job) return;
    job.cancelTimeout?.();
    if (job.stage === "travelling" || job.stage === "travel_finished") {
      endTripHandle(job.trip);
    }
    V.pending = null;
  };

  const current = async (c: AdapterContext): Promise<PlayerRef | null> => {
    if (V.pending !== job || !visitEnabled() || nativeSessionsReady(c) !== job.boot) return null;
    const live = resolveBot(c, actor);
    if (!live || (live.generation ?? 0) !== generation) return null;
    const fresh = await readVisitRoute(c, live, kind, auction, {
      owner: 0,
      item: job.journalItem || undefined,
      count: job.journalCount || undefined,
      buyout: job.journalBuyout || undefined,
    });
    if (!fresh || fresh.snapshot !== route.snapshot) return null;
    if (kind === "mailbox" && fresh.role !== wantRole) return null;
    return live;
  };

  const settleVisit = (arrived: boolean, lost: boolean) => {
    if (V.pending !== job || job.stage !== "travelling") return;
    job.stage = "travel_finished";
    job.cancelTimeout?.();
    endTripHandle(job.trip);
    V.pending = null;
    if (lost) {
      sendReceipt(id, guid, "unknown");
      return;
    }
    sendReceipt(id, guid, arrived ? "issued" : "rejected");
    if (arrived) {
      trialState(ctx).reconcileAt = 0;
    }
  };

  job.cancelTimeout = auctionTimers.after(DECISION_TIMEOUT_MS, () => {
    if (V.pending === job && job.stage !== "travelling") finish();
  });

  const dist = Math.floor(route.distance_yards);
  const message = kind === "auctioneer"
    ? "An observed Linen Cloth auction matches an unfulfilled bandage recipe deficit, and a reachable auctioneer is known. Decide whether to walk there first or continue your work."
    : wantRole === "seller"
      ? "Delivered sale proceeds from your auction are waiting at a reachable mailbox. Decide whether to walk to the mailbox first or continue your work."
      : "Your already-paid auction item is waiting at a reachable mailbox. Decide whether to walk to the mailbox first or continue your work.";
  const detail = kind === "auctioneer"
    ? `Walk about ${dist} yards toward auctioneer spawn ${route.spawn_id} (at most five minutes) to inspect auction ${auction} (${Number(route.quantity) || 0} linen, ${Number(route.buyout_copper) || 0} copper buyout, ${Number(route.wallet_copper) || 0} copper wallet). Arrival does not buy; buying requires a separate choice.`
    : wantRole === "seller"
      ? `Walk about ${dist} yards toward mailbox spawn ${route.spawn_id} (at most five minutes) for auction ${auction} mail ${Number(route.mail_id) || 0} (${Number(route.collect_copper) || 0} copper proceeds). Arrival does not collect money; collection requires a separate choice.`
      : `Walk about ${dist} yards toward mailbox spawn ${route.spawn_id} (at most five minutes) for auction ${auction} mail ${Number(route.mail_id) || 0} (${Number(route.quantity) || 0} linen). Arrival does not take mail; pickup requires a separate choice.`;

  ctx.background("owned-auction-visit", async (bg) => {
    const decide = await postAuthority("/decide", {
      decision_id: id,
      character_guid: guid,
      player_guid: guid,
      channel: "activity",
      snapshot,
      message,
      context: (`Source: native auction/mail state and pathfinder route. Walking never commits a purchase or mail action. Current activity: ${describeProgress(bg, guid)}`).slice(0, 4000),
      options: [{ action, description: detail.slice(0, 500) }],
    });
    if (V.pending !== job || job.stage !== "deciding") return;
    job.stage = "decided";
    const livePre = await current(bg);
    if (!livePre || decide.status !== 200 || decide.json?.choice !== "accept" || decide.json?.action !== action) {
      finish();
      return;
    }

    job.stage = "claiming";
    const claim = await postAuthority("/claim", {
      decision_id: id,
      character_guid: guid,
      player_guid: guid,
      snapshot,
    });
    if (V.pending !== job || job.stage !== "claiming") return;
    job.stage = "claimed";
    if (claim.status !== 200 || claim.json?.action !== action) {
      finish();
      return;
    }
    const live = await current(bg);
    if (!live) {
      sendReceipt(id, guid, "rejected");
      finish();
      return;
    }

    const fence = fenceFor(bg.queued(), guid, { ttl_ms: TRIP_DURATION_MS });
    if (!fence) {
      sendReceipt(id, guid, "rejected");
      finish();
      return;
    }
    const handle = lease(bg.queued(), {
      adapter: kind === "auctioneer" ? "auction_trip" : "mailbox_trip",
      fence,
      params: { decision_id: id, route_snapshot: route.snapshot },
    });
    job.trip = handle;
    const admission = await handle.admitted;
    if (V.pending !== job) {
      endTripHandle(handle);
      return;
    }
    if (!admission.ok || !admission.admitted) {
      job.trip = undefined;
      sendReceipt(id, guid, admission.error === "timeout" ? "unknown" : "rejected");
      finish();
      return;
    }
    job.stage = "travelling";
    job.deadlineMs = bg.now() + TRIP_DURATION_MS;
    handle.onUpdate((u) => {
      if (u.phase === "arrived") {
        const arrivedNow = bg.now() < job.deadlineMs;
        const liveNow = resolveBot(bg, actor);
        const lost = !liveNow || nativeSessionsReady(bg) !== job.boot || (liveNow.generation ?? 0) !== job.generation;
        settleVisit(arrivedNow && !lost, lost);
      }
    });
    void handle.terminal.then((term) => {
      if (V.pending !== job || job.stage !== "travelling") return;
      const lost = term.phase === "revoked" || term.reason === "actor_unavailable" ||
        term.reason === "stale_generation" || term.reason === "stale_boot" ||
        nativeSessionsReady(bg) !== job.boot || !resolveBot(bg, actor);
      settleVisit(false, lost);
    });
  });

  return true;
}

export function driveOwnedAuctionVisit(ctx: AdapterContext): boolean {
  const V = visitState(ctx);
  const job = V.pending;
  if (!job || job.stage !== "travelling") return false;
  const live = resolveBot(ctx, job.actor);
  if (!live || nativeSessionsReady(ctx) !== job.boot || (live.generation ?? 0) !== job.generation) {
    job.stage = "travel_finished";
    job.cancelTimeout?.();
    endTripHandle(job.trip);
    V.pending = null;
    sendReceipt(job.id, job.guid, "unknown");
    return true;
  }
  if (ctx.now() >= job.deadlineMs) {
    job.stage = "travel_finished";
    job.cancelTimeout?.();
    endTripHandle(job.trip);
    V.pending = null;
    sendReceipt(job.id, job.guid, "rejected");
    return true;
  }
  return false;
}

export async function considerAuctioneerVisit(ctx: AdapterContext, raw: string, auction: number): Promise<boolean> {
  const V = visitState(ctx);
  if (!visitEnabled() || V.pending || V.starting || V.decisions >= VISIT_DECISION_CAP || !int(auction, 1, MAX_U32) ||
      process.env.AI_MMO_SOUL_AUCTION_PURCHASE_ENABLED !== "1" || !nativeSessionsReady(ctx)) {
    return false;
  }
  const journal = parseJournal(raw);
  const bots = journal ? liveBotsInWorld(ctx) : null;
  if (!journal || !bots) return false;
  V.starting = true;
  try {
    for (const p of bots) {
      if (V.pending || V.decisions >= VISIT_DECISION_CAP) return false;
      if (p.guid === journal.owner) continue;
      const route = await readVisitRoute(ctx, p, "auctioneer", auction, journal);
      if (route && startVisit(ctx, p, auction, "auctioneer", "buyer", route, journal)) return true;
    }
    return false;
  } finally {
    V.starting = false;
  }
}

export async function considerMailboxVisit(
  ctx: AdapterContext,
  raw: string,
  auction: number,
  wantRole: "seller" | "buyer",
): Promise<boolean> {
  const V = visitState(ctx);
  if (!visitEnabled() || V.pending || V.starting || V.decisions >= VISIT_DECISION_CAP || !int(auction, 1, MAX_U32) ||
      (wantRole !== "seller" && wantRole !== "buyer") ||
      (wantRole === "seller" && process.env.AI_MMO_SOUL_AUCTION_COLLECTION_ENABLED !== "1") ||
      (wantRole === "buyer" && process.env.AI_MMO_SOUL_AUCTION_PICKUP_ENABLED !== "1") ||
      !nativeSessionsReady(ctx)) {
    return false;
  }
  const journal = parseJournal(raw);
  const bots = journal ? liveBotsInWorld(ctx) : null;
  if (!journal || !bots) return false;
  V.starting = true;
  try {
    for (const p of bots) {
      if (V.pending || V.decisions >= VISIT_DECISION_CAP) return false;
      const roleMatch = wantRole === "seller" ? p.guid === journal.owner : p.guid !== journal.owner;
      if (!roleMatch) continue;
      const route = await readVisitRoute(ctx, p, "mailbox", auction, journal);
      if (route && route.role === wantRole && startVisit(ctx, p, auction, "mailbox", wantRole, route, journal)) {
        return true;
      }
    }
    return false;
  } finally {
    V.starting = false;
  }
}

// ---------- 4. Buyer purchase (04_owned_auction_purchase.lua) --------------------------------

function purchaseEnabled(): boolean {
  return process.env.AI_MMO_SOUL_AUCTION_PURCHASE_ENABLED === "1";
}

export async function reconcileAuctionPurchase(
  ctx: AdapterContext,
  guid: number,
  journal: ParsedJournal,
  auction: number,
): Promise<boolean> {
  const B = purchaseState(ctx);
  const boot = nativeSessionsReady(ctx);
  const live = liveBot(ctx, guid);
  if (!boot || !live || typeof journal.decision_id !== "string") return false;
  const obs = await safeObserve(ctx, guid, live.generation ?? 0, ["auction_witness"], {
    kind: "purchase",
    auction_id: auction,
  });
  const w = obs?.auction_witness?.witness;
  if (!isRecord(w) || w.boot_id !== boot || w.auction_id !== auction || w.character_guid !== guid ||
      w.seller_character_guid !== journal.owner || typeof w.purchase_decision_id !== "string" ||
      B.reported.has(w.purchase_decision_id)) {
    return false;
  }
  const id = w.purchase_decision_id;
  const payload = { ...w, actor_generation: live.generation ?? 0, listing_decision_id: journal.decision_id };
  const res = await postAuthority("/auction-purchase-reconcile", payload);
  if (res.status === 200 && res.json?.phase === "buyer_paid_mail_delivered") {
    B.reported.add(id);
  }
  return true;
}

function startPurchaseRequest(
  ctx: AdapterContext,
  player: PlayerRef,
  offerRaw: Record<string, unknown>,
  journal: ParsedJournal,
  auction: number,
): boolean {
  const B = purchaseState(ctx);
  const boot = nativeSessionsReady(ctx);
  if (!purchaseEnabled() || B.pending || B.decisions >= STAGE_DECISION_CAP || !boot || player.guid === journal.owner ||
      typeof journal.decision_id !== "string") {
    return false;
  }
  if (offerRaw.boot_id !== boot || offerRaw.character_guid !== player.guid ||
      offerRaw.seller_character_guid !== journal.owner || offerRaw.item_guid !== journal.item ||
      offerRaw.quantity !== journal.count || offerRaw.buyout_copper !== journal.buyout ||
      offerRaw.auction_id !== auction || typeof offerRaw.native_snapshot !== "string" ||
      offerRaw.native_snapshot.length === 0 || offerRaw.native_snapshot.length > 1000 ||
      typeof offerRaw.auctioneer_guid !== "string" || typeof offerRaw.observed_at_ms !== "number") {
    return false;
  }
  const actor = capture(player);
  const snapshot = `${offerRaw.native_snapshot}|${actor.generation}`;
  const nowSec = nowSeconds(ctx);
  const prior = B.seen.get(snapshot);
  if (prior !== undefined && nowSec - prior < OFFER_COOLDOWN_S) return false;
  B.seen.set(snapshot, nowSec);
  B.decisions += 1;
  B.sequence += 1;

  const o: Record<string, unknown> = { ...offerRaw, listing_decision_id: journal.decision_id, actor_generation: actor.generation };
  const deadline = (offerRaw.observed_at_ms as number) + 60_000;
  const npcGuid = offerRaw.auctioneer_guid;
  const id = formatDecisionId(nowSec, B.sequence, 0x4000, 0xa000, player.guid);
  const job: ActionJob = { id, stage: "deciding" };
  B.pending = job;

  const finish = () => {
    if (B.pending !== job) return;
    job.cancelTimeout?.();
    B.pending = null;
  };
  job.cancelTimeout = auctionTimers.after(DECISION_TIMEOUT_MS, finish);

  const resolveCurrent = async (c: AdapterContext): Promise<PlayerRef | null> => {
    if (B.pending !== job || c.now() >= deadline || !purchaseEnabled() || nativeSessionsReady(c) !== boot) return null;
    const live = resolveBot(c, actor);
    if (!live || (live.generation ?? 0) !== actor.generation) return null;
    const freshData = await safeObserve(c, live.guid, live.generation ?? 0, ["auction_purchase_offer"], {
      auction_id: auction,
      auctioneer_guid: npcGuid,
    });
    const offers = freshData?.auction_purchase_offer?.offers;
    const fresh = Array.isArray(offers) && isRecord(offers[0]) ? offers[0] : null;
    return fresh && fresh.native_snapshot === offerRaw.native_snapshot ? live : null;
  };

  ctx.background("owned-auction-purchase", async (bg) => {
    const decide = await postAuthority("/decide", {
      decision_id: id,
      character_guid: player.guid,
      player_guid: player.guid,
      channel: "activity",
      snapshot,
      purchase_observation: o,
      message: "You know this recipe and lack its carried reagents and output. Does buying this exact entire auction lot serve your own goals now, or would you rather continue your work?",
      context: (`A recipe deficit is a possible use, not a desire or command. Buying would deliver mail, not usable inventory. No travel, pickup or crafting is offered. Current activity: ${describeProgress(bg, player.guid)}`).slice(0, 4000),
      options: [{
        action: "buy_auction",
        description: `Attempt one buyout: ${o.quantity} linen for ${o.buyout_copper} total copper, ${o.wallet_copper} copper in wallet, retain at least ${o.reserve_copper}. One learned recipe cast lacks ${o.deficit_count} linen; ${o.excess_quantity} purchased units are excess. No usable output is carried. May decline or continue.`,
      }],
    });
    if (B.pending !== job || job.stage !== "deciding") return;
    job.stage = "decided";
    if (!(await resolveCurrent(bg)) || decide.status !== 200 || decide.json?.choice !== "accept" ||
        decide.json?.action !== "buy_auction") {
      finish();
      return;
    }

    job.stage = "claiming";
    const claim = await postAuthority("/claim", {
      decision_id: id,
      character_guid: player.guid,
      player_guid: player.guid,
      snapshot,
    });
    if (B.pending !== job || job.stage !== "claiming") return;
    job.stage = "claimed";
    if (claim.status !== 200 || claim.json?.action !== "buy_auction") {
      finish();
      return;
    }
    const live = await resolveCurrent(bg);
    if (!live) {
      sendReceipt(id, player.guid, "rejected");
      finish();
      return;
    }

    const outcome = await runCommandLease(bg, live.guid, Math.max(1, deadline - bg.now()), "auction_buy", {
      decision_id: id,
      auctioneer_guid: npcGuid,
      auction_id: auction,
      snapshot: offerRaw.native_snapshot,
      deadline_ms: deadline,
    });
    sendReceipt(id, player.guid, outcome);
    finish();
    if (outcome === "issued" || outcome === "unknown") {
      startBoundedReconcileLoop(async () => {
        if (nativeSessionsReady(bg) !== boot) return;
        const currentPlayer = resolveBot(bg, actor);
        if (currentPlayer) await reconcileAuctionPurchase(bg, currentPlayer.guid, journal, auction);
      });
    }
  });

  return true;
}

export async function considerAuctionPurchase(ctx: AdapterContext, raw: string, auction: number): Promise<boolean> {
  const B = purchaseState(ctx);
  if (!purchaseEnabled() || B.pending || B.starting || B.decisions >= STAGE_DECISION_CAP ||
      !int(auction, 1, MAX_U32) || !nativeSessionsReady(ctx)) {
    return false;
  }
  const journal = parseJournal(raw);
  const bots = journal && typeof journal.decision_id === "string" ? liveBotsInWorld(ctx) : null;
  if (!journal || !bots) return false;
  B.starting = true;
  try {
    for (const p of bots) {
      if (B.pending || B.decisions >= STAGE_DECISION_CAP) return false;
      if (p.guid === journal.owner) continue;
      const data = await safeObserve(ctx, p.guid, p.generation ?? 0, ["auction_purchase_offer"], { auction_id: auction });
      const offers = data?.auction_purchase_offer?.offers;
      if (!Array.isArray(offers)) continue;
      for (const rawOffer of offers.slice(0, 12)) {
        if (isRecord(rawOffer) && startPurchaseRequest(ctx, p, rawOffer, journal, auction)) return true;
      }
    }
    return false;
  } finally {
    B.starting = false;
  }
}

// ---------- 5. Buyer mail pickup (04_owned_auction_pickup.lua) -------------------------------

function pickupEnabled(): boolean {
  return process.env.AI_MMO_SOUL_AUCTION_PICKUP_ENABLED === "1";
}

export async function reconcileAuctionPickup(
  ctx: AdapterContext,
  guid: number,
  journal: ParsedJournal,
  auction: number,
): Promise<boolean> {
  const P = pickupState(ctx);
  const boot = nativeSessionsReady(ctx);
  const live = liveBot(ctx, guid);
  if (!boot || !live || typeof journal.decision_id !== "string") return false;
  const obs = await safeObserve(ctx, guid, live.generation ?? 0, ["auction_witness"], {
    kind: "pickup",
    auction_id: auction,
  });
  const w = obs?.auction_witness?.witness;
  if (!isRecord(w) || w.boot_id !== boot || w.auction_id !== auction || w.character_guid !== guid ||
      w.seller_character_guid !== journal.owner || typeof w.pickup_decision_id !== "string" ||
      P.reported.has(w.pickup_decision_id)) {
    return false;
  }
  const id = w.pickup_decision_id;
  const payload = { ...w, actor_generation: live.generation ?? 0, listing_decision_id: journal.decision_id };
  const res = await postAuthority("/auction-pickup-reconcile", payload);
  if (res.status === 200 && res.json?.phase === "buyer_usable_inventory") {
    P.reported.add(id);
    P.completed.add(auction);
  }
  return true;
}

function startPickupRequest(
  ctx: AdapterContext,
  player: PlayerRef,
  offerRaw: Record<string, unknown>,
  journal: ParsedJournal,
  auction: number,
): boolean {
  const P = pickupState(ctx);
  const boot = nativeSessionsReady(ctx);
  if (!pickupEnabled() || P.pending || P.decisions >= STAGE_DECISION_CAP || P.completed.has(auction) ||
      !boot || player.guid === journal.owner || typeof journal.decision_id !== "string") {
    return false;
  }
  if (offerRaw.boot_id !== boot || offerRaw.character_guid !== player.guid ||
      offerRaw.seller_character_guid !== journal.owner || offerRaw.item_guid !== journal.item ||
      offerRaw.quantity !== journal.count || offerRaw.buyout_copper !== journal.buyout ||
      offerRaw.auction_id !== auction || typeof offerRaw.native_snapshot !== "string" ||
      offerRaw.native_snapshot.length === 0 || offerRaw.native_snapshot.length > 1000 ||
      typeof offerRaw.mailbox_guid !== "string" || typeof offerRaw.observed_at_ms !== "number" ||
      !int(offerRaw.item_guid, 1, MAX_U32)) {
    return false;
  }
  const actor = capture(player);
  const snapshot = `${offerRaw.native_snapshot}|${actor.generation}`;
  const nowSec = nowSeconds(ctx);
  const prior = P.seen.get(snapshot);
  if (prior !== undefined && nowSec - prior < OFFER_COOLDOWN_S) return false;
  P.seen.set(snapshot, nowSec);
  P.decisions += 1;
  P.sequence += 1;

  const o: Record<string, unknown> = { ...offerRaw, listing_decision_id: journal.decision_id, actor_generation: actor.generation };
  const deadline = (offerRaw.observed_at_ms as number) + 60_000;
  const boxGuid = offerRaw.mailbox_guid;
  const itemGuid = offerRaw.item_guid;
  const id = formatDecisionId(nowSec, P.sequence, 0x4000, 0xb000, player.guid);
  const job: ActionJob = { id, stage: "deciding" };
  P.pending = job;

  const finish = () => {
    if (P.pending !== job) return;
    job.cancelTimeout?.();
    P.pending = null;
  };
  job.cancelTimeout = auctionTimers.after(DECISION_TIMEOUT_MS, finish);

  const resolveCurrent = async (c: AdapterContext): Promise<PlayerRef | null> => {
    if (P.pending !== job || c.now() >= deadline || !pickupEnabled() || nativeSessionsReady(c) !== boot) return null;
    const live = resolveBot(c, actor);
    if (!live || (live.generation ?? 0) !== actor.generation) return null;
    const freshData = await safeObserve(c, live.guid, live.generation ?? 0, ["auction_pickup_offer"], {
      auction_id: auction,
      item_guid: itemGuid,
      mailbox_guid: boxGuid,
    });
    const offers = freshData?.auction_pickup_offer?.offers;
    const fresh = Array.isArray(offers) && isRecord(offers[0]) ? offers[0] : null;
    return fresh && fresh.native_snapshot === offerRaw.native_snapshot ? live : null;
  };

  ctx.background("owned-auction-pickup", async (bg) => {
    const decide = await postAuthority("/decide", {
      decision_id: id,
      character_guid: player.guid,
      player_guid: player.guid,
      channel: "activity",
      snapshot,
      pickup_observation: o,
      message: "Your exact already-paid auction item is available at this nearby mailbox. Independently choose whether to take it into your bags now or continue your work.",
      context: (`Prior buying consent is not consent to take mail. This offers no travel, purchase, crafting or use. Current activity: ${describeProgress(bg, player.guid)}`).slice(0, 4000),
      options: [{
        action: "take_auction_item",
        description: `Attempt taking exactly ${o.quantity} linen from your auction mail ${o.mail_id} into an empty carried slot once. It is already paid; no money or other mail is taken. You may decline or continue.`,
      }],
    });
    if (P.pending !== job || job.stage !== "deciding") return;
    job.stage = "decided";
    if (!(await resolveCurrent(bg)) || decide.status !== 200 || decide.json?.choice !== "accept" ||
        decide.json?.action !== "take_auction_item") {
      finish();
      return;
    }

    job.stage = "claiming";
    const claim = await postAuthority("/claim", {
      decision_id: id,
      character_guid: player.guid,
      player_guid: player.guid,
      snapshot,
    });
    if (P.pending !== job || job.stage !== "claiming") return;
    job.stage = "claimed";
    if (claim.status !== 200 || claim.json?.action !== "take_auction_item") {
      finish();
      return;
    }
    const live = await resolveCurrent(bg);
    if (!live) {
      sendReceipt(id, player.guid, "rejected");
      finish();
      return;
    }

    const outcome = await runCommandLease(bg, live.guid, Math.max(1, deadline - bg.now()), "auction_pickup", {
      decision_id: id,
      mailbox_guid: boxGuid,
      auction_id: auction,
      item_guid: itemGuid,
      snapshot: offerRaw.native_snapshot,
      deadline_ms: deadline,
    });
    sendReceipt(id, player.guid, outcome);
    finish();
    if (outcome === "issued" || outcome === "unknown") {
      startBoundedReconcileLoop(async () => {
        if (nativeSessionsReady(bg) !== boot) return;
        const currentPlayer = resolveBot(bg, actor);
        if (currentPlayer) await reconcileAuctionPickup(bg, currentPlayer.guid, journal, auction);
      });
    }
  });

  return true;
}

export async function considerAuctionPickup(ctx: AdapterContext, raw: string, auction: number): Promise<boolean> {
  const P = pickupState(ctx);
  if (!int(auction, 1, MAX_U32) || P.completed.has(auction) || P.starting) return false;
  const journal = parseJournal(raw);
  const bots = journal && typeof journal.decision_id === "string" ? liveBotsInWorld(ctx) : null;
  if (!journal || !bots || !int(journal.item, 1, MAX_U32)) return false;
  P.starting = true;
  try {
    for (const p of bots) {
      if (p.guid === journal.owner) continue;
      if (await reconcileAuctionPickup(ctx, p.guid, journal, auction)) return true;
      if (pickupEnabled() && !P.pending && P.decisions < STAGE_DECISION_CAP && !P.completed.has(auction)) {
        const data = await safeObserve(ctx, p.guid, p.generation ?? 0, ["auction_pickup_offer"], {
          auction_id: auction,
          item_guid: journal.item,
        });
        const offers = data?.auction_pickup_offer?.offers;
        if (!Array.isArray(offers)) continue;
        for (const rawOffer of offers.slice(0, 12)) {
          if (isRecord(rawOffer) && startPickupRequest(ctx, p, rawOffer, journal, auction)) return true;
        }
      }
    }
    return false;
  } finally {
    P.starting = false;
  }
}

// ---------- 6. Seller proceeds collection (04_owned_auction_collection.lua) ------------------

function collectionEnabled(): boolean {
  return process.env.AI_MMO_SOUL_AUCTION_COLLECTION_ENABLED === "1";
}

function startCollectionRequest(
  ctx: AdapterContext,
  player: PlayerRef,
  offerRaw: Record<string, unknown>,
  journal: ParsedJournal,
  auction: number,
): boolean {
  const C = collectionState(ctx);
  const boot = nativeSessionsReady(ctx);
  if (!collectionEnabled() || C.pending || C.decisions >= STAGE_DECISION_CAP || !boot ||
      player.guid !== journal.owner || typeof journal.decision_id !== "string") {
    return false;
  }
  if (offerRaw.boot_id !== boot || offerRaw.character_guid !== journal.owner || offerRaw.auction_id !== auction ||
      typeof offerRaw.native_snapshot !== "string" || offerRaw.native_snapshot.length === 0 ||
      offerRaw.native_snapshot.length > 1000 || typeof offerRaw.mailbox_guid !== "string" ||
      typeof offerRaw.observed_at_ms !== "number" || !int(offerRaw.quantity, 1, 20) ||
      !int(offerRaw.buyout_copper, 1, 10000)) {
    return false;
  }
  const actor = capture(player);
  const snapshot = `${offerRaw.native_snapshot}|${actor.generation}`;
  const nowSec = nowSeconds(ctx);
  const prior = C.seen.get(snapshot);
  if (prior !== undefined && nowSec - prior < OFFER_COOLDOWN_S) return false;
  C.seen.set(snapshot, nowSec);
  C.decisions += 1;
  C.sequence += 1;

  const offer: Record<string, unknown> = { ...offerRaw, listing_decision_id: journal.decision_id, actor_generation: actor.generation };
  const deadline = (offerRaw.observed_at_ms as number) + 60_000;
  const boxGuid = offerRaw.mailbox_guid;
  const quantity = offerRaw.quantity;
  const buyoutCopper = offerRaw.buyout_copper;
  const id = formatDecisionId(nowSec, C.sequence, 0x4000, 0x9000, journal.owner);
  const job: ActionJob = { id, stage: "deciding" };
  C.pending = job;

  const finish = () => {
    if (C.pending !== job) return;
    job.cancelTimeout?.();
    C.pending = null;
  };
  job.cancelTimeout = auctionTimers.after(DECISION_TIMEOUT_MS, finish);

  const resolveCurrent = async (c: AdapterContext): Promise<PlayerRef | null> => {
    if (C.pending !== job || c.now() >= deadline || !collectionEnabled() || nativeSessionsReady(c) !== boot) return null;
    const live = resolveBot(c, actor);
    if (!live || (live.generation ?? 0) !== actor.generation) return null;
    const freshData = await safeObserve(c, live.guid, live.generation ?? 0, ["auction_collection_offer"], {
      auction_id: auction,
      quantity,
      buyout_copper: buyoutCopper,
      mailbox_guid: boxGuid,
    });
    const offers = freshData?.auction_collection_offer?.offers;
    const fresh = Array.isArray(offers) && isRecord(offers[0]) ? offers[0] : null;
    return fresh && fresh.native_snapshot === offerRaw.native_snapshot ? live : null;
  };

  ctx.background("owned-auction-collection", async (bg) => {
    const decide = await postAuthority("/decide", {
      decision_id: id,
      character_guid: journal.owner,
      player_guid: journal.owner,
      channel: "activity",
      snapshot,
      collection_observation: offer,
      message: "Native sale proceeds are available at this nearby mailbox. Independently decide whether to collect this exact payment now or continue your work.",
      context: (`This is a new collection choice, not prior listing consent, travel permission or proof of buyer need. Current activity: ${describeProgress(bg, journal.owner)}`).slice(0, 4000),
      options: [{
        action: "collect_auction",
        description: `Attempt taking ${offer.collect_copper} copper from exact auction mail ${offer.mail_id} at this mailbox once; wallet before ${offer.wallet_copper} copper. Native delivery, capacity and persistence still require verification.`,
      }],
    });
    if (C.pending !== job || job.stage !== "deciding") return;
    job.stage = "decided";
    if (!(await resolveCurrent(bg)) || decide.status !== 200 || decide.json?.choice !== "accept" ||
        decide.json?.action !== "collect_auction") {
      finish();
      return;
    }

    job.stage = "claiming";
    const claim = await postAuthority("/claim", {
      decision_id: id,
      character_guid: journal.owner,
      player_guid: journal.owner,
      snapshot,
    });
    if (C.pending !== job || job.stage !== "claiming") return;
    job.stage = "claimed";
    if (claim.status !== 200 || claim.json?.action !== "collect_auction") {
      finish();
      return;
    }
    const live = await resolveCurrent(bg);
    if (!live) {
      sendReceipt(id, journal.owner, "rejected");
      finish();
      return;
    }

    const outcome = await runCommandLease(bg, live.guid, Math.max(1, deadline - bg.now()), "auction_collect", {
      decision_id: id,
      mailbox_guid: boxGuid,
      auction_id: auction,
      quantity,
      buyout_copper: buyoutCopper,
      snapshot: offerRaw.native_snapshot,
      deadline_ms: deadline,
    });
    sendReceipt(id, journal.owner, outcome);
    finish();
  });

  return true;
}

export async function considerAuctionCollection(ctx: AdapterContext, raw: string, auction: number): Promise<boolean> {
  const C = collectionState(ctx);
  if (!collectionEnabled() || C.pending || C.starting || C.decisions >= STAGE_DECISION_CAP ||
      !int(auction, 1, MAX_U32) || !nativeSessionsReady(ctx)) {
    return false;
  }
  const journal = parseJournal(raw);
  if (!journal || typeof journal.decision_id !== "string" || !int(journal.count, 1, 20) ||
      !int(journal.buyout, 1, 10000)) {
    return false;
  }
  const bots = liveBotsInWorld(ctx);
  if (!bots) return false;
  const p = bots.find((b) => b.guid === journal.owner);
  if (!p) return false;
  C.starting = true;
  try {
    const data = await safeObserve(ctx, p.guid, p.generation ?? 0, ["auction_collection_offer"], {
      auction_id: auction,
      quantity: journal.count,
      buyout_copper: journal.buyout,
    });
    const offers = data?.auction_collection_offer?.offers;
    if (!Array.isArray(offers)) return false;
    for (const rawOffer of offers.slice(0, 12)) {
      if (isRecord(rawOffer) && startCollectionRequest(ctx, p, rawOffer, journal, auction)) return true;
    }
    return false;
  } finally {
    C.starting = false;
  }
}

// ---------- 7. Controller (player.loot_item + world.snapshot drive loop) ---------------------

const OWNED_AUCTION_KINDS = [
  "actor.session",
  "player.login",
  "player.logout",
  "player.loot_item",
  "world.snapshot",
] as const;

export const ownedAuctionController: Controller<(typeof OWNED_AUCTION_KINDS)[number]> = {
  name: "owned-auction",
  feature: "owned_auction",
  kinds: OWNED_AUCTION_KINDS,
  handle(ctx, event) {
    const bodies = bodyTable(ctx);
    if (event.kind === "actor.session") {
      if (event.online && event.player.is_bot) {
        bodies.bots.set(event.player.guid, { ...event.player, generation: event.generation, is_bot: true });
      } else {
        bodies.bots.delete(event.player.guid);
      }
      return;
    }
    if (event.kind === "player.login") {
      if (event.player.is_bot) bodies.bots.set(event.player.guid, event.player);
      else bodies.bots.delete(event.player.guid);
      return;
    }
    if (event.kind === "player.logout") {
      bodies.bots.delete(event.player.guid);
      return;
    }
    if (process.env.AI_MMO_OWNED_AUCTION_TRIAL !== "1") return;

    if (event.kind === "player.loot_item") {
      observeLoot(ctx, event);
      return;
    }

    for (const b of event.bots) {
      bodies.bots.set(b.guid, b);
    }

    const T = trialState(ctx);
    const nowSec = nowSeconds(ctx);
    if (nowSec < T.nextDrive) return;
    T.nextDrive = nowSec + 1;

    ctx.background("owned-auction-drive", async (bg) => {
      driveOwnedAuctionVisit(bg);
      await reconcileOwnedAuctionTrial(bg);
      if (T.pending) await T.pending.drive();
      if (nowSeconds(bg) >= T.nextPoll) {
        T.nextPoll = nowSeconds(bg) + POLL_INTERVAL_S;
        await pollOwnedAuctionTrial(bg);
      }
      reportOwnedAuctionTrial(bg);
    });
  },
};
