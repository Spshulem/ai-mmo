// Port of lua/tests/continuous_dungeon_loot_test.lua: own reads -> separate persisted choice -> one-shot dispatch and
// consume -> native owner motor (dungeon_loot lease) -> copied factual terminal.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { setPoolForTests } from "../db.ts";
import { sessionCohort } from "./controllers/native-sessions.ts";
import { featureRoutes } from "./feature-routes.ts";
import { dungeonDriver, encounterTimers } from "./dungeon-encounter.ts";
import { claimLoot, driveLoot, lootDriver, lootState, trackLoot } from "./dungeon-loot.ts";
import { preparationDriver } from "./dungeon-preparation.ts";
import { BOOT, FakeEngine, lifeRouteStub, lookupStub, until } from "./test-engine.ts";
import { DEADMINES_MAP_ID } from "../soul-runtime/dungeon-ids.ts";

const original = { ...featureRoutes };
const originalCohort = sessionCohort.souls;
const originalTimers = encounterTimers.after;
const ENV = ["AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED", "AI_MMO_SOUL_DUNGEON_ENABLED", "AI_MMO_SOUL_DUNGEON_MOTOR_ENABLED",
  "AI_MMO_SOUL_AUTONOMOUS_DUEL_GUIDS", "AI_MMO_FIXED_COHORT_SIZE"] as const;
const savedEnv: Record<string, string | undefined> = {};
beforeEach(() => {
  for (const k of ENV) savedEnv[k] = process.env[k];
  process.env.AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED = "1";
  process.env.AI_MMO_SOUL_DUNGEON_ENABLED = "1";
  process.env.AI_MMO_SOUL_DUNGEON_MOTOR_ENABLED = "1";
  process.env.AI_MMO_SOUL_AUTONOMOUS_DUEL_GUIDS = Array.from({ length: 100 }, (_, i) => 101 + i).join(",");
  delete process.env.AI_MMO_FIXED_COHORT_SIZE;
  dungeonDriver.loop = false;
  lootDriver.loop = false;
  preparationDriver.loop = false;
  encounterTimers.after = (ms, fn) => { const x = setTimeout(fn, Math.min(ms, 200)); return () => clearTimeout(x); };
});
afterEach(() => {
  for (const k of ENV) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  setPoolForTests(null);
  Object.assign(featureRoutes, original);
  sessionCohort.souls = originalCohort;
  encounterTimers.after = originalTimers;
  dungeonDriver.loop = true;
  lootDriver.loop = true;
  preparationDriver.loop = true;
});

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const GEN = 1, NATIVE = 22, TARGET = "f130000284000064";

async function setup() {
  const e = new FakeEngine();
  const calls: Array<{ path: string; body: any }> = [];
  const handlers: Record<string, (body: any) => { status?: number; json: unknown }> = {};
  featureRoutes.continuousLife = lifeRouteStub(calls, handlers);
  const souls: Record<number, number> = {};
  for (let b = 101; b <= 200; b++) souls[b] = b - 100;
  featureRoutes.playerbot = lookupStub(souls);
  await e.boot([101, 102, 103, 104, 105].map((guid) => ({ guid, generation: GEN, native: NATIVE })));
  const now = e.now(), defeat = now - 10_000, expires = now + 20_000;
  const reads = { read: null as Record<string, any> | null, receipt: null as Record<string, any> | null };
  e.readers.dungeon_loot = () => ({ read: reads.read, receipt: reads.receipt });
  e.readers.recovery_state = () => ({ map_id: DEADMINES_MAP_ID, instance_id: 44, generation: GEN, snapshot: "s" });
  const fixture = (n: number, body = 101) => {
    const c = { boot_id: BOOT, soul_id: body - 100, character_guid: body, actor_generation: GEN, activity_id: uuid(200 + n),
      activity_version: 1, fresh_event_id: uuid(300 + n) };
    const lease = { adapter: "dungeon_loot", lease_id: uuid(100 + n), activity_id: c.activity_id, activity_version: 1,
      soul_id: c.soul_id, expires_at_ms: expires, execution_available: false, native_execution_observed: false,
      offer: { boot_id: BOOT, character_guid: body, actor_generation: GEN } };
    const wire = ["loot1", lease.lease_id, BOOT, uuid(2), uuid(3), uuid(4), uuid(5), body, DEADMINES_MAP_ID, 44, 55, 1, 1, 644,
      118, 2, 0, 3, NATIVE, GEN, TARGET, defeat, expires, "ordinary", "own", "101;102;103;104;105"].join("|");
    const t = { lease_id: lease.lease_id, activity_id: c.activity_id, activity_version: 1, boot_id: BOOT, soul_id: c.soul_id,
      character_guid: body, actor_generation: GEN, native_generation: NATIVE, expires_at_ms: expires,
      native_execution_observed: false, evidence_source: "persisted_dungeon_loot_dispatch", wire };
    return { c, lease, t };
  };
  const receipt = (lease: string, patch: Record<string, unknown> = {}) => ({ lease_id: lease, boot_id: BOOT, encounter_id: uuid(2),
    dispatch_id: uuid(3), defeat_lease_id: uuid(4), defeat_action_id: uuid(5), character_guid: 101, native_generation: NATIVE,
    actor_generation: GEN, map_id: DEADMINES_MAP_ID, instance_id: 44, group_guid: 55, phase_mask: 1, target_phase_mask: 1,
    target_entry: 644, item_id: 118, quantity: 2, slot: 0, loot_method: 3, target_guid: TARGET, defeat_observed_at_ms: defeat,
    expires_at_ms: expires, member_character_guids: [101, 102, 103, 104, 105], phase: "completed",
    reason: "native_corpse_inventory_acquisition", observed_at_ms: now - 500, item_guid: "4611686018427388003", in_inventory: false,
    custody_observed: true, dungeon_completion_observed: false, evidence_source: "native_corpse_inventory_acquisition", ...patch });
  const events = () => calls.filter((c) => c.path === "/events").map((c) => c.body);
  return { e, calls, handlers, reads, fixture, receipt, events, defeat, expires,
    drive: () => until(e, driveLoot(e.ctx)), posts: (s: string) => calls.filter((c) => c.path.endsWith(s)) };
}

describe("dungeon loot custody", () => {
  test("claim, dispatch and consume never prove an attempt; one exact owner submission; copied terminal delivered once", async () => {
    const h = await setup();
    const { c, lease, t } = h.fixture(1);
    h.handlers["/dungeon-loot/claim"] = () => ({ json: lease });
    h.handlers["/dungeon-loot/dispatch"] = () => ({ json: t });
    h.handlers["/dungeon-loot/consume"] = () => ({ json: { consumed: true, native_execution_observed: false } });
    expect(claimLoot(h.e.ctx, c)).toBe(true);
    expect(claimLoot(h.e.ctx, c)).toBe(false); // one pending claim per body
    await h.e.pump();
    await until(h.e, new Promise((r) => setTimeout(r, 20)));
    expect(h.posts("/claim")[0]!.body.fresh_event_id).toBe(c.fresh_event_id);
    expect(h.posts("/dispatch")[0]!.body.lease_id).toBe(lease.lease_id);
    expect(h.posts("/consume")[0]!.body.wire).toBe(t.wire);
    const loot = h.e.started.filter((s) => s.adapter === "dungeon_loot");
    expect(loot).toHaveLength(1); // one exact owner submission after own durable consume only
    expect(loot[0]).toMatchObject({ lease_id: lease.lease_id, params: { wire: t.wire },
      fence: { boot_id: BOOT, guid: 101, generation: GEN, native_generation: NATIVE, expires_at_ms: h.expires } });
    await h.drive();
    expect(h.events().filter((e) => e.kind.startsWith("dungeon.loot"))).toHaveLength(0); // no receipt, no outcome
    // A defeat starts the bounded own read window.
    const readAt = h.e.now() - 100;
    h.reads.read = { character_guid: 101, native_generation: NATIVE, actor_generation: GEN, encounter_id: uuid(2),
      dispatch_id: uuid(3), defeat_lease_id: uuid(4), defeat_action_id: uuid(5), defeat_observed_at_ms: h.defeat,
      member_character_guids: [101, 102, 103, 104, 105], loot_observation: { evidence_source: "native_attributed_corpse_loot",
        observed_at_ms: readAt, actor_in_combat: false, execution_available: false, custody_observed: false,
        inventory_capacity_verified: false } };
    expect(trackLoot(h.e.ctx, 101, GEN, 1, BOOT, h.defeat)).toBe(true);
    await h.drive();
    const snap = h.events().find((e) => e.kind === "quest.snapshot")!;
    expect(snap.dedupe_key).toBe(`loot:read:${uuid(5)}:${readAt}`);
    expect(snap.occurred_at_ms).toBe(readAt);
    expect(snap.payload.dungeon_loot_read.defeat_observed_at_ms).toBe(h.defeat);
    // The copied native receipt survives later mutation.
    const r = h.receipt(lease.lease_id);
    h.reads.receipt = r;
    await h.drive();
    r.item_guid = "0";
    (r as any).slot = 9;
    const done = h.events().find((e) => e.kind === "dungeon.loot.completed")!;
    expect(done.occurred_at_ms).toBe(r.observed_at_ms);
    expect(done.payload).toMatchObject({ execution_lease_id: lease.lease_id, reason: "native_corpse_inventory_acquisition",
      dungeon_loot_receipt: { item_guid: "4611686018427388003", slot: 0 } });
    expect(lootState(h.e.ctx).active.size).toBe(0);
    await h.drive();
    expect(h.events().filter((e) => e.kind === "dungeon.loot.completed")).toHaveLength(1);
  });

  test("a lost dispatch response burns the attempt; a mismatched wire never submits", async () => {
    const h = await setup();
    const { c, lease, t } = h.fixture(2);
    h.handlers["/dungeon-loot/claim"] = () => ({ json: lease });
    h.handlers["/dungeon-loot/dispatch"] = () => ({ status: 503, json: t });
    claimLoot(h.e.ctx, c);
    await until(h.e, new Promise((r) => setTimeout(r, 20)));
    expect(h.e.started).toHaveLength(0);
    expect(lootState(h.e.ctx).pending.size).toBe(0);
    const g = await setup();
    const f = g.fixture(3);
    g.handlers["/dungeon-loot/claim"] = () => ({ json: f.lease });
    g.handlers["/dungeon-loot/dispatch"] = () => ({ json: { ...f.t, wire: f.t.wire.replace("|ordinary|", "|quest|") } });
    claimLoot(g.e.ctx, f.c);
    await until(g.e, new Promise((r) => setTimeout(r, 20)));
    expect(g.posts("/consume")).toHaveLength(0);
    expect(g.e.started).toHaveLength(0);
  });

  test("an expired submitted lease is cancelled once and its native failure is delivered", async () => {
    const h = await setup();
    const { c, lease, t } = h.fixture(4);
    h.handlers["/dungeon-loot/claim"] = () => ({ json: lease });
    h.handlers["/dungeon-loot/dispatch"] = () => ({ json: t });
    h.handlers["/dungeon-loot/consume"] = () => ({ json: { consumed: true, native_execution_observed: false } });
    claimLoot(h.e.ctx, c);
    await until(h.e, new Promise((r) => setTimeout(r, 20)));
    h.e.advance(21_000);
    await h.drive();
    await h.drive();
    expect(h.e.cancels).toEqual([lease.lease_id]);
    h.reads.receipt = h.receipt(lease.lease_id, { phase: "failed", reason: "native_loot_cancelled", custody_observed: false,
      item_guid: "0", observed_at_ms: h.defeat + 25_000 });
    await h.drive();
    expect(h.events().find((e) => e.kind === "dungeon.loot.failed")!.payload.dungeon_loot_receipt.reason).toBe("native_loot_cancelled");
  });

  test("track refuses stale defeats and disabled motors", async () => {
    const h = await setup();
    expect(trackLoot(h.e.ctx, 101, GEN, 1, BOOT, h.e.now() - 31_000)).toBe(false);
    expect(trackLoot(h.e.ctx, 101, GEN + 1, 1, BOOT, h.defeat)).toBe(false);
    process.env.AI_MMO_SOUL_DUNGEON_MOTOR_ENABLED = "0";
    expect(trackLoot(h.e.ctx, 101, GEN, 1, BOOT, h.defeat)).toBe(false);
  });
});
