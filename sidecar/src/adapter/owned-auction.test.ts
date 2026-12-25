// Port of lua/tests/owned_auction_{trial,travel,visit,purchase,pickup,collection}_test.lua
// to Protocol v2 (ownedAuctionController, feature: "owned_auction").
// Verifies earned-loot custody, tailoring/first-aid/quest/reserve protections, stale/relogin/bag fences,
// bounded auctioneer/mailbox trip leases, listing/purchase/pickup/collection command leases, read-only
// witness reconciliation, audit rate-limiting, and 100% Zod schema parity with authority-route.ts.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { AuthorityRequestSchema } from "../soul-runtime/authority.ts";
import { AuctionCollectionWitnessSchema } from "../soul-runtime/auction-collection.ts";
import { AuctionListingWitnessSchema } from "../soul-runtime/auction-listing.ts";
import { AuctionPickupWitnessSchema } from "../soul-runtime/auction-pickup.ts";
import { AuctionPurchaseWitnessSchema } from "../soul-runtime/auction-purchase.ts";
import { AuctionJournalSchema } from "../soul-runtime/auction-reconciliation.ts";
import { sessionCohort } from "./controllers/native-sessions.ts";
import { featureRoutes } from "./feature-routes.ts";
import {
  auctionJournal,
  auctionTimers,
  considerAuctionCollection,
  considerAuctionPickup,
  considerAuctionPurchase,
  considerAuctioneerVisit,
  considerMailboxVisit,
  driveOwnedAuctionVisit,
  observeLoot,
  ownedAuctionController,
  ownedAuctionStatus,
  pollOwnedAuctionTrial,
  reconcileOwnedAuctionTrial,
  reportOwnedAuctionTrial,
  serializeAuctionJournal,
} from "./owned-auction.ts";
import { BOOT, FakeEngine, lifeRouteStub, lookupStub, type StartedLease } from "./test-engine.ts";

const SELLER = 7;
const BUYER = 8;
const OTHER_BOOT = "22222222-2222-4222-8222-222222222222";
const LISTING_DECISION = "00000000-0000-4000-8000-000000000002";

const originalRoutes = { ...featureRoutes };
const originalCohort = sessionCohort.souls;
const originalTimer = auctionTimers.after;
const originalClaim = auctionJournal.claim;
const originalRead = auctionJournal.read;
const savedEnv = { ...process.env };

interface ScheduledTimer {
  ms: number;
  fn: () => void;
  cancelled: boolean;
}

interface PendingHttp {
  path: string;
  body: any;
  resolve: (json: unknown, status?: number) => void;
}

let timers: ScheduledTimer[] = [];
let savedJournalRaw: string | null = null;
let claimAllowed = true;
let claimCalls = 0;

beforeEach(() => {
  timers = [];
  savedJournalRaw = null;
  claimAllowed = true;
  claimCalls = 0;
  auctionTimers.after = (ms, fn) => {
    const entry: ScheduledTimer = { ms, fn, cancelled: false };
    timers.push(entry);
    return () => {
      entry.cancelled = true;
    };
  };
  auctionJournal.claim = (r) => {
    claimCalls += 1;
    if (!claimAllowed || savedJournalRaw !== null) return false;
    savedJournalRaw = serializeAuctionJournal(r).trim();
    return true;
  };
  auctionJournal.read = () => savedJournalRaw;

  for (const k of Object.keys(process.env)) {
    if (k.startsWith("AI_MMO_")) delete process.env[k];
  }
  process.env.AI_MMO_CORE_DIALECT = "forever";
  process.env.AI_MMO_OWNED_AUCTION_TRIAL = "1";
  process.env.AI_MMO_SOUL_AUCTION_PURCHASE_ENABLED = "1";
  process.env.AI_MMO_SOUL_AUCTION_PICKUP_ENABLED = "1";
  process.env.AI_MMO_SOUL_AUCTION_COLLECTION_ENABLED = "1";
});

afterEach(() => {
  Object.assign(featureRoutes, originalRoutes);
  sessionCohort.souls = originalCohort;
  auctionTimers.after = originalTimer;
  auctionJournal.claim = originalClaim;
  auctionJournal.read = originalRead;
  for (const k of Object.keys(process.env)) {
    if (!(k in savedEnv)) delete process.env[k];
  }
  Object.assign(process.env, savedEnv);
});

/** Start an async controller call whose `soul.observe` / `soul.lease.*` actions are answered by pumping FakeEngine. */
async function run<T>(e: FakeEngine, work: () => Promise<T>): Promise<T> {
  const pending = work();
  await e.pump();
  const result = await pending;
  await e.pump();
  return result;
}

function createAuthorityHarness(opts: {
  autoDecide?: "accept" | "decline" | "clarify" | "continue" | null;
  autoClaim?: boolean;
  decideStatus?: number;
  claimStatus?: number;
  reconcileHandler?: (body: any) => { status?: number; json: unknown };
  purchaseReconcilePhase?: string;
  pickupReconcilePhase?: string;
} = {}) {
  const calls: Array<{ path: string; body: any }> = [];
  const receipts: Array<{ decision_id: string; guid: number; outcome: string }> = [];
  const deferredDecides: PendingHttp[] = [];
  const deferredClaims: PendingHttp[] = [];
  const deferredReconciles: PendingHttp[] = [];

  const route = new Hono();
  route.post("/decide", async (c) => {
    const body = await c.req.json();
    // Validate every authority request against the production AuthorityRequestSchema!
    AuthorityRequestSchema.parse(body);
    calls.push({ path: "/decide", body });
    if (opts.autoDecide === null) {
      const ans = await new Promise<{ json: unknown; status: number }>((resolve) =>
        deferredDecides.push({ path: "/decide", body, resolve: (json, status = 200) => resolve({ json, status }) }));
      return c.json(ans.json as object, ans.status as 200);
    }
    const choice = opts.autoDecide ?? "accept";
    const status = opts.decideStatus ?? 200;
    const action = choice === "accept" ? body.options[0]?.action ?? null : null;
    return c.json({ choice, action, say: "", reason: "test" }, status as 200);
  });

  route.post("/claim", async (c) => {
    const body = await c.req.json();
    calls.push({ path: "/claim", body });
    if (opts.autoClaim === false) {
      const ans = await new Promise<{ json: unknown; status: number }>((resolve) =>
        deferredClaims.push({ path: "/claim", body, resolve: (json, status = 200) => resolve({ json, status }) }));
      return c.json(ans.json as object, ans.status as 200);
    }
    const status = opts.claimStatus ?? 200;
    const priorDecide = [...calls].reverse().find((x) => x.path === "/decide" && x.body.decision_id === body.decision_id);
    return c.json({ decision_id: body.decision_id, action: priorDecide?.body.options[0]?.action ?? "list_auction" }, status as 200);
  });

  route.post("/receipt", async (c) => {
    const body = await c.req.json();
    calls.push({ path: "/receipt", body });
    receipts.push({ decision_id: body.decision_id, guid: body.character_guid, outcome: body.outcome });
    return c.json({ recorded: true, completion_certified: false });
  });

  route.post("/auction-reconcile", async (c) => {
    const body = await c.req.json();
    calls.push({ path: "/auction-reconcile", body });
    if (opts.reconcileHandler) {
      const r = opts.reconcileHandler(body);
      return c.json(r.json as object, (r.status ?? 200) as 200);
    }
    const ans = await new Promise<{ json: unknown; status: number }>((resolve) =>
      deferredReconciles.push({ path: "/auction-reconcile", body, resolve: (json, status = 200) => resolve({ json, status }) }));
    return c.json(ans.json as object, ans.status as 200);
  });

  route.post("/auction-purchase-reconcile", async (c) => {
    const body = await c.req.json();
    AuctionPurchaseWitnessSchema.parse(body);
    calls.push({ path: "/auction-purchase-reconcile", body });
    return c.json({ recorded: true, phase: opts.purchaseReconcilePhase ?? "buyer_paid_mail_delivered" });
  });

  route.post("/auction-pickup-reconcile", async (c) => {
    const body = await c.req.json();
    AuctionPickupWitnessSchema.parse(body);
    calls.push({ path: "/auction-pickup-reconcile", body });
    return c.json({ recorded: true, phase: opts.pickupReconcilePhase ?? "buyer_usable_inventory" });
  });

  return { route, calls, receipts, deferredDecides, deferredClaims, deferredReconciles };
}

async function setupEngine(authorityOpts: Parameters<typeof createAuthorityHarness>[0] = {}) {
  const e = new FakeEngine(10_000);
  const controllers = (e.runtime as unknown as { controllers: Array<{ name: string }> }).controllers;
  if (!controllers.some((c) => c.name === ownedAuctionController.name)) {
    e.runtime.register(ownedAuctionController);
  }
  const lifeCalls: Array<{ path: string; body: any }> = [];
  const auth = createAuthorityHarness(authorityOpts);
  featureRoutes.soulAuthority = auth.route;
  featureRoutes.playerbot = lookupStub({ [SELLER]: 70, [BUYER]: 80 });
  featureRoutes.continuousLife = lifeRouteStub(lifeCalls, {});
  await e.boot([
    { guid: SELLER, generation: 1, native: 7 },
    { guid: BUYER, generation: 1, native: 8 },
  ], [70, 80]);
  await e.pump();

  const state = {
    immediateMode: "complete" as "complete" | "deny",
    steps: [] as Array<{ lease_id: string; step: string }>,
  };
  e.startResult = (s: StartedLease) => {
    if (state.immediateMode === "deny") {
      return { ok: false, error: "native_denied", data: { admitted: false, native_reason: "rejected_by_engine" } };
    }
    const isImmediate = ["auction_list", "auction_buy", "auction_pickup", "auction_collect"].includes(s.adapter);
    if (isImmediate) {
      queueMicrotask(() => {
        void e.terminal(s, "completed", "submitted", {
          submitted: true,
          ...(s.adapter === "auction_list" ? { auction_id: 30, listing_recorded: true } : {}),
        });
      });
      return { ok: true, data: { admitted: true, immediate: true, native_reason: "submitted", phase: "submitted" } };
    }
    return { ok: true, data: { admitted: true, native_reason: "walking", phase: "walking" } };
  };

  const origDrain = e.runtime.drain.bind(e.runtime);
  e.runtime.drain = (core, max) => {
    const actions = origDrain(core, max);
    const passthrough = [];
    for (const q of actions) {
      if (q.action.kind === "soul.lease.step") {
        state.steps.push({ lease_id: q.action.lease_id, step: q.action.step });
        void e.send([{ kind: "action.result", action_id: q.id, ok: true, data: {} }]);
      } else {
        passthrough.push(q);
      }
    }
    return passthrough;
  };

  return { e, auth, lifeCalls, state };
}

function defaultListingQuote(overrides: Record<string, unknown> = {}) {
  return {
    bot: true,
    alive: true,
    in_combat: false,
    cohort: true,
    tailoring: null,
    first_aid: null,
    quest_for_item: false,
    carried: 43,
    money: 2000,
    item: { guid: 77, entry: 2589, count: 3, owned: true, sell_price: 13 },
    nearby: [{ guid: 90, auctioneer: true, interactable: true, spawn_id: 501 }],
    auctioneer: { guid: 90, auctioneer: true, interactable: true, spawn_id: 501 },
    route: null,
    bags: { bag_slots: 28, occupied_slots: 1, free_slots: 27 },
    ...overrides,
  };
}

function lootEvent(overrides: Partial<{
  guid: number; is_bot: boolean; generation: number; item_guid: number; entry: number; count: number; stack_count: number; bag: number; slot: number;
}> = {}) {
  return {
    kind: "player.loot_item" as const,
    player: {
      guid: overrides.guid ?? SELLER,
      name: `Body${overrides.guid ?? SELLER}`,
      is_bot: overrides.is_bot ?? true,
      generation: overrides.generation ?? 1,
      map: 0,
      zone: 12,
      x: 0,
      y: 0,
      z: 0,
      o: 0,
      level: 20,
      race: 1,
      class: 1,
    },
    item_guid: overrides.item_guid ?? 77,
    entry: overrides.entry ?? 2589,
    count: overrides.count ?? 3,
    stack_count: overrides.stack_count ?? 3,
    bag: overrides.bag ?? 255,
    slot: overrides.slot ?? 35,
  };
}

describe("F12 owned auction trial: loot custody, eligibility, stale fences, bounded decisions, audit", () => {
  test("earned-loot custody filters humans, non-linen, merged stacks, and protects tailoring/first-aid/quests/reserves", async () => {
    const { e, auth } = await setupEngine();
    let quoteRow = defaultListingQuote();
    e.readers.auction_listing_quote = () => quoteRow;

    expect(observeLoot(e.ctx, lootEvent({ is_bot: false }))).toBe(false);
    expect(observeLoot(e.ctx, lootEvent({ entry: 2592 }))).toBe(false);
    expect(observeLoot(e.ctx, lootEvent({ count: 2, stack_count: 3 }))).toBe(false);

    expect(observeLoot(e.ctx, lootEvent())).toBe(true);

    quoteRow = defaultListingQuote({ tailoring: 74 });
    await run(e, () => pollOwnedAuctionTrial(e.ctx));
    expect(e.started).toHaveLength(0);

    quoteRow = defaultListingQuote({ tailoring: 75, first_aid: 79 });
    await run(e, () => pollOwnedAuctionTrial(e.ctx));
    expect(e.started).toHaveLength(0);

    quoteRow = defaultListingQuote({ tailoring: 75, first_aid: 80, quest_for_item: true });
    await run(e, () => pollOwnedAuctionTrial(e.ctx));
    expect(e.started).toHaveLength(0);

    quoteRow = defaultListingQuote({ in_combat: true });
    await run(e, () => pollOwnedAuctionTrial(e.ctx));
    expect(e.started).toHaveLength(0);

    quoteRow = defaultListingQuote({ money: 1099 });
    await run(e, () => pollOwnedAuctionTrial(e.ctx));
    expect(e.started).toHaveLength(0);

    quoteRow = defaultListingQuote({ carried: 4 });
    await run(e, () => pollOwnedAuctionTrial(e.ctx));
    expect(e.started).toHaveLength(0);
    expect(auth.calls).toHaveLength(0);

    quoteRow = defaultListingQuote({ tailoring: 75, first_aid: 80 });
    await run(e, () => pollOwnedAuctionTrial(e.ctx));

    expect(e.started).toHaveLength(1);
    expect(e.started[0]!.adapter).toBe("auction_list");
    expect(e.started[0]!.params).toMatchObject({
      bag: 255, slot: 35, item_guid: 77, count: 3, unit_price: 52, auctioneer_guid: 90,
    });
    expect(claimCalls).toBe(1);
    expect(savedJournalRaw).not.toBeNull();
    const parsedJournal = AuctionJournalSchema.parse(savedJournalRaw!);
    expect(parsedJournal).toMatchObject({
      owner: SELLER, item: 77, entry: 2589, count: 3, bid: 156, buyout: 156, money_before: 2000,
      native_origin: { boot_id: BOOT, character_guid: SELLER, actor_generation: 1, native_generation: 7, observed_at_ms: 10_000 },
    });
    expect(auth.receipts).toEqual([{ decision_id: parsedJournal.decision_id, guid: SELLER, outcome: "issued" }]);
    expect(ownedAuctionStatus(e.ctx).trial.done).toBe(true);

    await run(e, () => pollOwnedAuctionTrial(e.ctx));
    expect(e.started).toHaveLength(1);
  });

  test("refusals do not list even with full bags, and inference is bounded to 8 decisions", async () => {
    for (const refusal of ["decline", "clarify", "continue"] as const) {
      const { e } = await setupEngine({ autoDecide: refusal });
      e.readers.auction_listing_quote = () =>
        defaultListingQuote({ bags: { bag_slots: 28, occupied_slots: 28, free_slots: 0 } });
      expect(observeLoot(e.ctx, lootEvent())).toBe(true);
      await run(e, () => pollOwnedAuctionTrial(e.ctx));
      expect(e.started).toHaveLength(0);
      expect(claimCalls).toBe(0);
    }

    const { e } = await setupEngine({ autoDecide: "decline" });
    e.readers.auction_listing_quote = () => defaultListingQuote();
    for (let i = 0; i < 12; i++) {
      expect(observeLoot(e.ctx, lootEvent())).toBe(true);
      await run(e, () => pollOwnedAuctionTrial(e.ctx));
    }
    expect(ownedAuctionStatus(e.ctx).trial.decisions).toBe(8);
    expect(e.started).toHaveLength(0);
  });

  test("combat, changed wallet, changed bag occupancy, despawned NPC, relogin, or native epoch change during inference abort execution", async () => {
    for (const mutation of ["combat", "wallet", "bags", "despawn", "relogin", "native_gen"] as const) {
      const { e, auth } = await setupEngine({ autoDecide: null });
      let quoteRow = defaultListingQuote();
      e.readers.auction_listing_quote = () => quoteRow;
      expect(observeLoot(e.ctx, lootEvent())).toBe(true);
      await run(e, () => pollOwnedAuctionTrial(e.ctx));
      expect(auth.deferredDecides).toHaveLength(1);

      if (mutation === "combat") quoteRow = defaultListingQuote({ in_combat: true });
      if (mutation === "wallet") quoteRow = defaultListingQuote({ money: 1999 });
      if (mutation === "bags") quoteRow = defaultListingQuote({ bags: { bag_slots: 28, occupied_slots: 28, free_slots: 0 } });
      if (mutation === "despawn") quoteRow = defaultListingQuote({ nearby: [], auctioneer: null });
      if (mutation === "relogin") await e.session(SELLER, 2, 7, true);
      if (mutation === "native_gen") await e.session(SELLER, 1, 99, true);

      auth.deferredDecides.shift()!.resolve({ choice: "accept", action: "list_auction", say: "", reason: "ok" });
      await e.pump();
      expect(e.started).toHaveLength(0);
      expect(ownedAuctionStatus(e.ctx).trial.pending).toBe(false);
    }
  });

  test("rate-limited aggregate audit log reports counts without actor PII and resets per 300s window", async () => {
    const { e } = await setupEngine();
    e.readers.auction_listing_quote = () => defaultListingQuote({ money: 100 });
    observeLoot(e.ctx, lootEvent({ is_bot: false }));
    observeLoot(e.ctx, lootEvent({ entry: 1 }));
    observeLoot(e.ctx, lootEvent({ count: 2, stack_count: 3 }));
    observeLoot(e.ctx, lootEvent());
    await run(e, () => pollOwnedAuctionTrial(e.ctx));

    const lines: string[] = [];
    const origLog = console.log;
    console.log = (...args: unknown[]) => lines.push(args.join(" "));
    try {
      expect(reportOwnedAuctionTrial(e.ctx, 10 + 299)).toBe(false);
      expect(reportOwnedAuctionTrial(e.ctx, 10 + 300)).toBe(true);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain("loot_events=4");
      expect(lines[0]).toContain("loot_ineligible=1");
      expect(lines[0]).toContain("loot_other_item=1");
      expect(lines[0]).toContain("loot_stack_rejected=1");
      expect(lines[0]).toContain("observed=1");
      expect(lines[0]).toContain("reserve_blocked=1");
      expect(lines[0]).not.toContain("Body7");
      expect(reportOwnedAuctionTrial(e.ctx, 10 + 300)).toBe(false);
      expect(reportOwnedAuctionTrial(e.ctx, 10 + 600)).toBe(true);
      expect(lines[1]).toContain("loot_events=0");
      expect(lines[1]).toContain("reserve_blocked=0");
    } finally {
      console.log = origLog;
    }
  });
});

describe("F12 auctioneer travel for trial listing and independent auctioneer/mailbox visits", () => {
  test("trial listing with route runs auction_trip lease, emits travel life event, revalidates arrival, and passes trip_lease_id to auction_list", async () => {
    const { e, auth, lifeCalls, state } = await setupEngine();
    let arrivedNpc = false;
    e.readers.auction_listing_quote = (params) => defaultListingQuote({
      nearby: arrivedNpc ? [{ guid: 90, auctioneer: true, interactable: true, spawn_id: 99 }] : [],
      auctioneer: params?.auctioneer_guid === 90 && arrivedNpc
        ? { guid: 90, auctioneer: true, interactable: true, spawn_id: 99 }
        : null,
      route: arrivedNpc ? null : { spawn_id: 99, distance_yards: 100, snapshot: "7:0:1:99" },
    });

    await e.send([lootEvent()]);
    await e.send([{ kind: "world.snapshot", humans: [], bots: [], creatures: [] }]);
    await e.pump();

    expect(e.started).toHaveLength(1);
    const trip = e.started[0]!;
    expect(trip.adapter).toBe("auction_trip");
    expect(trip.params).toMatchObject({ route_snapshot: "7:0:1:99" });
    expect(trip.fence.snapshot).toBeUndefined();

    for (const t of timers) if (!t.cancelled) t.fn();
    expect(ownedAuctionStatus(e.ctx).trial.pending).toBe(true);

    arrivedNpc = true;
    await e.send([{
      kind: "lease.update", lease_id: trip.lease_id, adapter: "auction_trip", guid: SELLER, generation: 1,
      phase: "arrived", terminal: false, observed_at_ms: e.now(), receipt: { phase: "arrived", auctioneer_guid: 90, spawn_id: 99 },
    }]);
    await e.pump();

    expect(e.started).toHaveLength(2);
    expect(e.started[1]!.adapter).toBe("auction_list");
    expect(e.started[1]!.params).toMatchObject({
      item_guid: 77, count: 3, unit_price: 52, auctioneer_guid: 90, trip_lease_id: trip.lease_id,
    });
    expect(state.steps).toContainEqual({ lease_id: trip.lease_id, step: "end_trip" });
    expect(auth.receipts[0]?.outcome).toBe("issued");
    expect(lifeCalls).toHaveLength(1);
    expect(lifeCalls[0]!.body).toMatchObject({
      kind: "auction.travel.completed",
      payload: { spawn_id: 99, listing_verified: false, sale_verified: false, evidence_source: "native_auction_trip" },
    });
  });

  test("changed state on trial trip arrival or failed trip aborts listing and reports travel.failed / rejected", async () => {
    for (const failure of ["wallet", "combat", "no_npc", "trip_failed"] as const) {
      savedJournalRaw = null;
      claimCalls = 0;
      const { e, auth, lifeCalls } = await setupEngine();
      let arrived = false;
      e.readers.auction_listing_quote = () => defaultListingQuote({
        money: arrived && failure === "wallet" ? 1999 : 2000,
        in_combat: arrived && failure === "combat",
        nearby: [],
        auctioneer: arrived && failure !== "no_npc" ? { guid: 90, auctioneer: true, interactable: true, spawn_id: 99 } : null,
        route: { spawn_id: 99, distance_yards: 80, snapshot: "7:0:1:99" },
      });

      expect(observeLoot(e.ctx, lootEvent())).toBe(true);
      await run(e, () => pollOwnedAuctionTrial(e.ctx));
      const trip = e.started[0]!;
      expect(trip.adapter).toBe("auction_trip");

      arrived = true;
      if (failure === "trip_failed") {
        await e.terminal(trip, "failed", "trip_failed", { phase: "failed", auctioneer_guid: 0, spawn_id: 99 });
      } else {
        await e.send([{
          kind: "lease.update", lease_id: trip.lease_id, adapter: "auction_trip", guid: SELLER, generation: 1,
          phase: "arrived", terminal: false, observed_at_ms: e.now(), receipt: { phase: "arrived", auctioneer_guid: 90, spawn_id: 99 },
        }]);
        await e.pump();
      }

      expect(e.started).toHaveLength(1);
      expect(auth.receipts[0]?.outcome).toBe("rejected");
      if (failure === "trip_failed") {
        expect(lifeCalls[0]?.body.kind).toBe("auction.travel.failed");
      }
    }
  });

  test("independent auctioneer and mailbox visits release movement lease on arrival without auto-transacting and wake reconcileAt", async () => {
    const { e, auth, state } = await setupEngine();
    const rawJournal = JSON.stringify({
      source: "native_loot_event", decision_id: LISTING_DECISION, owner: SELLER, item: 77, entry: 2589,
      count: 3, money_before: 2000, bid: 156, buyout: 156, observed_at: 10, attempt_at: 10,
    });

    e.readers.auction_lot_route = () => ({
      available: true, spawn_id: 501, distance_yards: 42.5, snapshot: "8:0:1:501",
      quantity: 3, buyout_copper: 156, wallet_copper: 2000, recipe_spell_id: 3276,
    });
    expect(await run(e, () => considerAuctioneerVisit(e.ctx, rawJournal, 30))).toBe(true);

    expect(e.started).toHaveLength(1);
    const buyerTrip = e.started[0]!;
    expect(buyerTrip.adapter).toBe("auction_trip");
    expect(buyerTrip.fence.guid).toBe(BUYER);
    expect(driveOwnedAuctionVisit(e.ctx)).toBe(false);

    await run(e, () => reconcileOwnedAuctionTrial(e.ctx, () => null));
    expect(ownedAuctionStatus(e.ctx).trial.reconcileAt).toBeGreaterThan(0);

    await e.send([{
      kind: "lease.update", lease_id: buyerTrip.lease_id, adapter: "auction_trip", guid: BUYER, generation: 1,
      phase: "arrived", terminal: false, observed_at_ms: e.now(), receipt: { phase: "arrived", auctioneer_guid: 900, spawn_id: 501 },
    }]);
    await e.pump();

    expect(state.steps).toContainEqual({ lease_id: buyerTrip.lease_id, step: "end_trip" });
    expect(ownedAuctionStatus(e.ctx).visit.pending).toBe(false);
    expect(ownedAuctionStatus(e.ctx).trial.reconcileAt).toBe(0);
    expect(auth.receipts.at(-1)?.outcome).toBe("issued");
    expect(e.started).toHaveLength(1);

    e.readers.mailbox_route = (params) => {
      expect(params).toMatchObject({ auction_id: 30, item_guid: 77, quantity: 3, buyout_copper: 156 });
      return {
        available: true, spawn_id: 601, distance_yards: 18.2, snapshot: "mailbox:7:0:1:601",
        mail_id: 401, role: "seller", quantity: 0, collect_copper: 159,
      };
    };
    await run(e, () => reconcileOwnedAuctionTrial(e.ctx, () => null));
    expect(await run(e, () => considerMailboxVisit(e.ctx, rawJournal, 30, "seller"))).toBe(true);

    expect(e.started).toHaveLength(2);
    const sellerTrip = e.started[1]!;
    expect(sellerTrip.adapter).toBe("mailbox_trip");
    expect(sellerTrip.fence.guid).toBe(SELLER);

    await e.send([{
      kind: "lease.update", lease_id: sellerTrip.lease_id, adapter: "mailbox_trip", guid: SELLER, generation: 1,
      phase: "arrived", terminal: false, observed_at_ms: e.now(), receipt: { phase: "arrived", mailbox_guid: 700, spawn_id: 601 },
    }]);
    await e.pump();

    expect(state.steps).toContainEqual({ lease_id: sellerTrip.lease_id, step: "end_trip" });
    expect(ownedAuctionStatus(e.ctx).visit.pending).toBe(false);
    expect(ownedAuctionStatus(e.ctx).trial.reconcileAt).toBe(0);
    expect(auth.receipts.at(-1)?.outcome).toBe("issued");
  });
});

describe("F12 full lifecycle: reconcile, buyer purchase, buyer mail pickup, and seller proceeds collection", () => {
  const rawJournal = JSON.stringify({
    source: "native_loot_event",
    decision_id: LISTING_DECISION,
    owner: SELLER,
    item: 77,
    entry: 2589,
    count: 3,
    money_before: 2000,
    bid: 156,
    buyout: 156,
    observed_at: 10,
    attempt_at: 10,
    native_origin: {
      source: "native_loot_body",
      boot_id: BOOT,
      character_guid: SELLER,
      actor_generation: 1,
      native_generation: 7,
      observed_at_ms: 10_000,
    },
  });

  function samplePurchaseOffer(nowMs: number, snap = "snap:purchase:1") {
    return {
      source: "native_recipe_deficit_and_auction",
      boot_id: BOOT,
      native_snapshot: snap,
      auctioneer_guid: "90",
      character_guid: BUYER,
      native_generation: 8,
      observed_at_ms: nowMs,
      seller_character_guid: SELLER,
      auction_id: 30,
      item_guid: 77,
      item_id: 2589,
      quantity: 3,
      buyout_copper: 156,
      wallet_copper: 2000,
      reserve_copper: 1000,
      recipe_spell_id: 3276,
      output_item_id: 2581,
      required_reagent_count: 2,
      carried_reagent_count: 0,
      carried_output_count: 0,
      deficit_count: 2,
      excess_quantity: 1,
    };
  }

  function samplePickupOffer(nowMs: number, snap = "snap:pickup:1") {
    return {
      source: "native_auction_item_mail",
      boot_id: BOOT,
      native_snapshot: snap,
      mailbox_guid: "700",
      character_guid: BUYER,
      native_generation: 8,
      observed_at_ms: nowMs,
      seller_character_guid: SELLER,
      mail_id: 401,
      auction_id: 30,
      item_guid: 77,
      item_id: 2589,
      quantity: 3,
      buyout_copper: 156,
      wallet_copper: 1844,
      carried_before: 0,
      bag_guid: 0,
      slot: 35,
    };
  }

  function sampleCollectionOffer(nowMs: number, snap = "snap:collect:1") {
    return {
      source: "native_auction_mail",
      boot_id: BOOT,
      native_snapshot: snap,
      mailbox_guid: "701",
      character_guid: SELLER,
      native_generation: 7,
      observed_at_ms: nowMs,
      mail_id: 402,
      auction_id: 30,
      item_id: 2589,
      quantity: 3,
      buyer_character_guid: BUYER,
      sale_copper: 156,
      buyout_copper: 156,
      deposit_returned_copper: 10,
      fee_copper: 7,
      collect_copper: 159,
      wallet_copper: 1990,
    };
  }

  test("buyer purchase dispatches auction_buy lease once and reconciles native-auction-purchase-v1 witness", async () => {
    const { e, auth } = await setupEngine();
    let purchaseDecisionId = "";
    e.readers.auction_purchase_offer = () => ({ offers: [samplePurchaseOffer(e.now())] });
    e.readers.auction_witness = (params) => {
      if (params?.kind === "purchase") {
        return {
          witness: {
            ...samplePurchaseOffer(e.now()),
            format: "native-auction-purchase-v1",
            purchase_decision_id: purchaseDecisionId,
            wallet_after_copper: 1844,
            durability_verified: false,
          },
        };
      }
      return { witness: null };
    };

    expect(await run(e, () => considerAuctionPurchase(e.ctx, rawJournal, 30))).toBe(true);

    expect(e.started).toHaveLength(1);
    expect(e.started[0]!.adapter).toBe("auction_buy");
    purchaseDecisionId = e.started[0]!.params.decision_id;
    expect(e.started[0]!.params).toMatchObject({
      auctioneer_guid: "90", auction_id: 30, snapshot: "snap:purchase:1",
    });
    expect(auth.receipts[0]?.outcome).toBe("issued");

    expect(await run(e, () => considerAuctionPurchase(e.ctx, rawJournal, 30))).toBe(false);

    const pollTimers = timers.filter((t) => t.ms === 5_000 && !t.cancelled);
    expect(pollTimers.length).toBeGreaterThan(0);
    pollTimers[0]!.fn();
    await e.pump();
    const nextPoll = timers.find((t) => t.ms === 5_000 && !t.cancelled && t !== pollTimers[0]);
    nextPoll?.fn();
    await e.pump();

    const projections = auth.calls.filter((c) => c.path === "/auction-purchase-reconcile");
    expect(projections).toHaveLength(1);
    expect(ownedAuctionStatus(e.ctx).purchase.reported).toBe(1);
  });

  test("buyer mail pickup dispatches auction_pickup lease into Forever backpack slot and marks auction completed on custody witness", async () => {
    const { e, auth } = await setupEngine();
    let pickupDecisionId = "";
    e.readers.auction_pickup_offer = () => ({ offers: [samplePickupOffer(e.now())] });
    e.readers.auction_witness = (params) => {
      if (params?.kind === "pickup" && pickupDecisionId) {
        return {
          witness: {
            ...samplePickupOffer(e.now()),
            format: "native-auction-pickup-v1",
            pickup_decision_id: pickupDecisionId,
            carried_after: 3,
            durability_verified: false,
          },
        };
      }
      return { witness: null };
    };

    expect(await run(e, () => considerAuctionPickup(e.ctx, rawJournal, 30))).toBe(true);

    expect(e.started).toHaveLength(1);
    expect(e.started[0]!.adapter).toBe("auction_pickup");
    pickupDecisionId = e.started[0]!.params.decision_id;
    expect(e.started[0]!.params).toMatchObject({
      mailbox_guid: "700", auction_id: 30, item_guid: 77, snapshot: "snap:pickup:1",
    });
    expect(auth.receipts[0]?.outcome).toBe("issued");

    const pollTimer = timers.find((t) => t.ms === 5_000 && !t.cancelled);
    pollTimer!.fn();
    await e.pump();

    expect(auth.calls.filter((c) => c.path === "/auction-pickup-reconcile")).toHaveLength(1);
    expect(ownedAuctionStatus(e.ctx).pickup.completed).toEqual([30]);
    expect(await run(e, () => considerAuctionPickup(e.ctx, rawJournal, 30))).toBe(false);
  });

  test("seller collection dispatches auction_collect lease and trial reconcile attaches listing + collection witnesses without suppressing buyer pickup", async () => {
    savedJournalRaw = rawJournal;
    const listingWitness = {
      format: "native-auction-listing-v1",
      evidence_source: "native_auction_sell_item",
      boot_id: BOOT,
      character_guid: SELLER,
      native_generation: 7,
      observed_at_ms: 10_500,
      auction_id: 30,
      item_guid: 77,
      item_id: 2589,
      quantity: 3,
      bid_copper: 156,
      buyout_copper: 156,
      deposit_copper: 10,
      wallet_before_copper: 2000,
      wallet_after_copper: 1990,
      durability_verified: false,
    };
    let collectionDecisionId = "";

    const { e, auth } = await setupEngine();
    e.readers.auction_collection_offer = () => ({ offers: [sampleCollectionOffer(e.now())] });
    e.readers.auction_pickup_offer = () => ({ offers: [] });
    e.readers.auction_witness = (params) => {
      if (params?.kind === "listing") return { witness: listingWitness };
      if (params?.kind === "collection" && collectionDecisionId) {
        return {
          witness: {
            format: "native-auction-collection-v1",
            evidence_source: "native_mail_take_money",
            boot_id: BOOT,
            character_guid: SELLER,
            native_generation: 7,
            observed_at_ms: e.now(),
            mail_id: 402,
            auction_id: 30,
            item_id: 2589,
            quantity: 3,
            buyer_character_guid: BUYER,
            sale_copper: 156,
            buyout_copper: 156,
            deposit_returned_copper: 10,
            fee_copper: 7,
            collected_copper: 159,
            wallet_before_copper: 1990,
            wallet_after_copper: 2149,
            collection_decision_id: collectionDecisionId,
            collection_snapshot: "snap:collect:1",
            durability_verified: false,
          },
        };
      }
      return { witness: null };
    };

    expect(await run(e, () => reconcileOwnedAuctionTrial(e.ctx))).toBe(true);
    const firstRec = auth.deferredReconciles.shift()!;
    expect(AuctionListingWitnessSchema.parse(firstRec.body.native_listing)).toBeTruthy();
    expect((listingWitness as Record<string, unknown>).actor_generation).toBeUndefined();
    firstRec.resolve({ recorded: true, phase: "sale_mail_verified", auction_id: 30 });
    await e.pump();

    expect(e.started).toHaveLength(1);
    expect(e.started[0]!.adapter).toBe("auction_collect");
    collectionDecisionId = e.started[0]!.params.decision_id;
    expect(e.started[0]!.params).toMatchObject({
      mailbox_guid: "701", auction_id: 30, quantity: 3, buyout_copper: 156, snapshot: "snap:collect:1",
    });

    e.advance(61_000);
    expect(await run(e, () => reconcileOwnedAuctionTrial(e.ctx))).toBe(true);
    const secondRec = auth.deferredReconciles.shift()!;
    expect(AuctionCollectionWitnessSchema.parse(secondRec.body.native_collection)).toBeTruthy();
    secondRec.resolve({ recorded: true, phase: "seller_wallet_collected", auction_id: 30 });
    await e.pump();
    expect(ownedAuctionStatus(e.ctx).trial.reconcileEnded).toBe(false);

    const pickupDecisionId = "00000000-0000-4000-b000-000000000008";
    e.readers.auction_witness = (params) => {
      if (params?.kind === "pickup") {
        return {
          witness: {
            ...samplePickupOffer(e.now()),
            format: "native-auction-pickup-v1",
            pickup_decision_id: pickupDecisionId,
            carried_after: 3,
            durability_verified: false,
          },
        };
      }
      return { witness: null };
    };
    expect(await run(e, () => considerAuctionPickup(e.ctx, rawJournal, 30))).toBe(true);
    expect(ownedAuctionStatus(e.ctx).pickup.completed).toEqual([30]);

    e.advance(61_000);
    expect(await run(e, () => reconcileOwnedAuctionTrial(e.ctx))).toBe(true);
    auth.deferredReconciles.shift()!.resolve({ recorded: true, phase: "seller_wallet_collected", auction_id: 30 });
    await e.pump();
    expect(ownedAuctionStatus(e.ctx).trial.reconcileEnded).toBe(true);
  });

  test("stale callbacks, lost reconcile replies, and retired-boot witnesses fail closed without replay", async () => {
    savedJournalRaw = rawJournal;
    const { e, auth, state } = await setupEngine();

    e.readers.auction_witness = () => ({ witness: null });
    expect(await run(e, () => reconcileOwnedAuctionTrial(e.ctx))).toBe(true);
    const lostJob = auth.deferredReconciles.shift()!;
    e.advance(1_000);
    expect(await run(e, () => reconcileOwnedAuctionTrial(e.ctx))).toBe(false);
    e.advance(60_000);
    expect(await run(e, () => reconcileOwnedAuctionTrial(e.ctx))).toBe(true);
    const activeJob = auth.deferredReconciles.shift()!;
    lostJob.resolve({ phase: "expired_return_verified" });
    await e.pump();
    expect(ownedAuctionStatus(e.ctx).trial.reconcileEnded).toBe(false);

    activeJob.resolve({ reason: "auction_listing_actor_not_current" }, 409);
    await e.pump();
    expect(ownedAuctionStatus(e.ctx).trial.reconcileEnded).toBe(false);

    e.readers.auction_witness = () => ({
      witness: { boot_id: OTHER_BOOT, character_guid: SELLER, item_guid: 77, native_generation: 7 },
    });
    e.advance(61_000);
    expect(await run(e, () => reconcileOwnedAuctionTrial(e.ctx))).toBe(true);
    const nextJob = auth.deferredReconciles.shift()!;
    expect(nextJob.body.native_listing).toBeUndefined();
    nextJob.resolve({ reason: "outside_fixed_cohort" }, 409);
    await e.pump();
    expect(ownedAuctionStatus(e.ctx).trial.reconcileEnded).toBe(true);

    state.immediateMode = "deny";
    e.readers.auction_collection_offer = () => ({ offers: [sampleCollectionOffer(e.now(), "snap:collect:deny")] });
    expect(await run(e, () => considerAuctionCollection(e.ctx, rawJournal, 30))).toBe(true);
    expect(auth.receipts.at(-1)?.outcome).toBe("rejected");
    expect(await run(e, () => considerAuctionCollection(e.ctx, rawJournal, 30))).toBe(false);
  });
});
