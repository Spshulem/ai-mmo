// Port of lua/tests/continuous_dungeon_encounter_test.lua and continuous_dungeon_encounter_coordination_test.lua:
// the five-owner encounter coordinator on protocol v2 (native mailbox = dungeon_encounter lease, facts = the
// dungeon_encounter reader).

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { setPoolForTests } from "../db.ts";
import { sessionCohort } from "./controllers/native-sessions.ts";
import { featureRoutes } from "./feature-routes.ts";
import { accept, dungeonDriver, dungeonPeers, driveEncounters, encounterState, encounterTimers, observeCandidate,
  observeGroup } from "./dungeon-encounter.ts";
import { lootDriver } from "./dungeon-loot.ts";
import { preparationDriver } from "./dungeon-preparation.ts";
import { BOOT, FakeEngine, lifeRouteStub, lookupStub, until } from "./test-engine.ts";
import { DEADMINES_LFG_DUNGEON_ID, DEADMINES_MAP_ID } from "../soul-runtime/dungeon-ids.ts";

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
  dungeonPeers.preparationBodies = () => new Set();
  dungeonDriver.loop = true;
  lootDriver.loop = true;
  preparationDriver.loop = true;
});

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const TARGET = "f130000284000064";
const BODIES = [101, 102, 103, 104, 105];
const ROLE: Record<number, number> = { 101: 2, 102: 4, 103: 8, 104: 8, 105: 8 };
const GEN = 1, NATIVE = 22;

function fixture(n: number, now: number) {
  const encounter = uuid(1000 + n), dispatch = uuid(2000 + n), expires = now + 100_000;
  const leases = BODIES.map((b) => uuid(3000 + n * 10 + (b - 100)));
  const roster = BODIES.map((b, i) => `${b}:${NATIVE}:${GEN}:${ROLE[b]}:${leases[i]}`).join(";");
  return { boot_id: BOOT, encounter_id: encounter, dispatch_id: dispatch, expires_at_ms: expires, native_execution_observed: false,
    evidence_source: "persisted_dungeon_encounter_dispatch",
    members: BODIES.map((b, i) => ({ soul_id: b - 100, lease_id: leases[i]!, character_guid: b,
      wire: ["enc1", BOOT, encounter, dispatch, b, DEADMINES_LFG_DUNGEON_ID, DEADMINES_MAP_ID, 44, 55, 1, 1, 644, TARGET, expires, roster].join("|") })) };
}
type Fixture = ReturnType<typeof fixture>;


async function setup() {
  const e = new FakeEngine();
  const calls: Array<{ path: string; body: any }> = [];
  const handlers: Record<string, (body: any) => { status?: number; json: unknown }> = {};
  featureRoutes.continuousLife = lifeRouteStub(calls, handlers);
  const souls: Record<number, number> = {};
  for (let b = 101; b <= 200; b++) souls[b] = b - 100;
  featureRoutes.playerbot = lookupStub(souls);
  await e.boot(BODIES.map((guid) => ({ guid, generation: GEN, native: NATIVE })));
  // Native mailbox per body (ReadSoulDungeonEncounter), keyed by lease.
  const mail = new Map<number, Record<string, any>>();
  let t: Fixture | null = null;
  const mailbox = (guid: number, lease: string) => {
    const m = mail.get(guid);
    if (!t || !m || m.lease_id !== lease) return null;
    return { boot_id: BOOT, encounter_id: t.encounter_id, dispatch_id: t.dispatch_id, evidence_source: "native_encounter_owner_bridge",
      character_guid: guid, native_generation: NATIVE, actor_generation: GEN, expires_at_ms: t.expires_at_ms, observed_at_ms: e.now(),
      target_defeat_observed: false, cast_action_pending: false, cast_ready: false, approach_action_pending: false,
      approach_needed: false, melee_ready: false, gameplay_completion_observed: false, ...m };
  };
  e.readers.dungeon_encounter = (params, guid) => ({ observation: null,
    mailbox: params?.lease_id ? mailbox(guid!, String(params.lease_id)) : null });
  e.startResult = (s) => {
    if (t) {
      const own = t.members.find((m) => m.lease_id === s.lease_id);
      if (own) mail.set(own.character_guid, { lease_id: own.lease_id, phase: "submitted", reason: "owner_update_pending" });
    }
    return { ok: true, data: { admitted: true, native_reason: "admitted", phase: "submitted" } };
  };
  const setPhase = (phase: string, reason = "x", bodies = BODIES) => {
    for (const b of bodies) { const m = mail.get(b); if (m) Object.assign(m, { phase, reason }); }
  };
  const posts = (suffix: string, from = 0) => calls.slice(from).filter((c) => c.path.endsWith(suffix));
  const drive = async () => { await until(e, driveEncounters(e.ctx)); };
  return { e, calls, handlers, mail, setPhase, posts, drive, use: (f: Fixture) => { t = f; return f; },
    events: () => calls.filter((c) => c.path === "/events").map((c) => c.body) };
}

describe("dungeon encounter coordinator", () => {
  beforeEach(() => { encounterTimers.after = (ms, fn) => { const x = setTimeout(fn, Math.min(ms, 200)); return () => clearTimeout(x); }; });
  test("submission is not reservation; five reservations consume once; acknowledgment is not a second consume", async () => {
    const h = await setup();
    const t = h.use(fixture(1, h.e.now()));
    expect(await until(h.e, accept(h.e.ctx, t))).toBe(true);
    await h.e.pump();
    expect(h.e.started.filter((s) => s.adapter === "dungeon_encounter")).toHaveLength(5);
    expect(h.e.started[0]!.params).toEqual({ wire: t.members[0]!.wire });
    expect(h.e.started[0]!.fence).toMatchObject({ boot_id: BOOT, guid: 101, generation: GEN, native_generation: NATIVE,
      expires_at_ms: t.expires_at_ms });
    await h.drive();
    expect(h.posts("/consume")).toHaveLength(0); // submission is not native reservation
    h.setPhase("native_reserved", "durable_database_consume_required", [101, 102, 103, 104]);
    await h.drive();
    expect(h.posts("/consume")).toHaveLength(0); // four reservations cannot consume any owner
    h.handlers["/dungeon-encounters/consume"] = () => ({ json: { consumed: true, native_execution_observed: false } });
    h.setPhase("native_reserved", "durable_database_consume_required");
    await h.drive();
    const consumes = h.posts("/consume");
    expect(consumes).toHaveLength(5);
    consumes.forEach((q, i) => {
      expect(q.body).toMatchObject({ owner_soul_id: i + 1, owner_lease_id: t.members[i]!.lease_id, wire: t.members[i]!.wire,
        boot_id: BOOT, encounter_id: t.encounter_id });
      expect(q.body.lease_ids).toHaveLength(5);
    });
    expect(h.e.steps.filter((s) => s.step === "consume_ack")).toHaveLength(5);
    expect(h.e.steps[0]!.params).toEqual({ consumed: true });
    h.setPhase("database_acknowledged");
    await h.drive();
    expect(h.posts("/consume")).toHaveLength(5); // database acknowledgment is not a second consume
    h.handlers["/dungeon-encounters/current"] = () => ({ json: { boot_id: BOOT, encounter_id: t.encounter_id,
      dispatch_id: t.dispatch_id, current: true, native_execution_observed: false } });
    h.setPhase("consumed", "consent_currency_and_motor_required");
    await h.drive();
    expect(h.posts("/current")).toHaveLength(1);
    expect(encounterState(h.e.ctx).active.size).toBe(1); // consumed/current values never emit or certify gameplay
    expect(h.events()).toHaveLength(0);
    // Withdrawn consent stops all five and burns the run.
    h.handlers["/dungeon-encounters/current"] = () => ({ json: { boot_id: BOOT, encounter_id: t.encounter_id,
      dispatch_id: t.dispatch_id, current: false, native_execution_observed: false } });
    h.e.advance(2000);
    await h.drive();
    expect(encounterState(h.e.ctx).active.size).toBe(0);
    expect(h.e.cancels).toHaveLength(5);
    expect(await until(h.e, accept(h.e.ctx, t))).toBe(false); // withdrawn encounter cannot replay
  });

  test("malformed or substituted dispatches are rejected before any native read", async () => {
    const h = await setup();
    const bad = (mut: (t: Fixture) => void) => { const t = fixture(2, h.e.now()); mut(t); return t; };
    expect(await until(h.e, accept(h.e.ctx, bad((t) => { t.members[4]!.character_guid = 999; })))).toBe(false);
    expect(await until(h.e, accept(h.e.ctx, bad((t) => { t.members[4]!.wire = t.members[3]!.wire; })))).toBe(false);
    expect(await until(h.e, accept(h.e.ctx, bad((t) => { t.members[4]!.wire = t.members[4]!.wire.replace(TARGET, "f130000284000065"); })))).toBe(false);
    expect(await until(h.e, accept(h.e.ctx, bad((t) => { t.members[4]!.wire = t.members[4]!.wire.replace("|44|", "|45|"); })))).toBe(false);
    expect(await until(h.e, accept(h.e.ctx, bad((t) => { t.members[4]!.wire += "|extra"; })))).toBe(false);
    expect(await until(h.e, accept(h.e.ctx, bad((t) => { t.members[4]!.wire = t.members[4]!.wire.replace("|105|", "|0105|"); })))).toBe(false);
    dungeonPeers.preparationBodies = () => new Set([105]);
    expect(await until(h.e, accept(h.e.ctx, fixture(2, h.e.now())))).toBe(false); // preparation still owns the body
    dungeonPeers.preparationBodies = () => new Set();
    process.env.AI_MMO_SOUL_DUNGEON_ENABLED = "0";
    expect(await until(h.e, accept(h.e.ctx, fixture(3, h.e.now())))).toBe(false);
    expect(h.e.observes).toHaveLength(0);
    expect(h.e.started).toHaveLength(0);
  });

  test("a partial submit failure burns the run and cancels the submitted owners", async () => {
    const h = await setup();
    const t = h.use(fixture(4, h.e.now()));
    const start = h.e.startResult;
    h.e.startResult = (s) => s.fence.guid === 103 ? { ok: false, error: "native_denied", data: { admitted: false } } : start(s);
    expect(await until(h.e, accept(h.e.ctx, t))).toBe(false);
    await h.e.pump();
    expect(encounterState(h.e.ctx).active.size).toBe(0);
    expect(h.e.started).toHaveLength(3);
    h.e.startResult = start;
    expect(await until(h.e, accept(h.e.ctx, t))).toBe(false); // partial bind failure burns the run
  });

  test("uncertain, contradicted or late consumes stop the run without acknowledgment", async () => {
    for (const answer of [{ status: 503, json: {} }, { json: { consumed: true, native_execution_observed: true } }]) {
      const h = await setup();
      const t = h.use(fixture(5, h.e.now()));
      await until(h.e, accept(h.e.ctx, t));
      await h.e.pump();
      h.handlers["/dungeon-encounters/consume"] = () => answer;
      h.setPhase("native_reserved");
      await h.drive();
      expect(encounterState(h.e.ctx).active.size).toBe(0);
      expect(h.e.steps.filter((s) => s.step === "consume_ack")).toHaveLength(0);
      expect(await until(h.e, accept(h.e.ctx, t))).toBe(false); // a lost consume response cannot replay
    }
    // Unanswered consumes time out without retry.
    const h = await setup();
    encounterTimers.after = (_ms, fn) => { const x = setTimeout(fn, 5); return () => clearTimeout(x); };
    const t = h.use(fixture(6, h.e.now()));
    await until(h.e, accept(h.e.ctx, t));
    await h.e.pump();
    const never = new (await import("hono")).Hono();
    never.post("/*", () => new Promise<Response>(() => {}));
    never.get("/*", () => new Promise<Response>(() => {}));
    featureRoutes.continuousLife = never;
    h.setPhase("native_reserved");
    await until(h.e, driveEncounters(h.e.ctx));
    await new Promise((r) => setTimeout(r, 30));
    await h.e.pump();
    expect(encounterState(h.e.ctx).active.size).toBe(0);
    expect(h.e.steps).toHaveLength(0);
  });

  test("a replaced owner and a finite lease both stop the run", async () => {
    const h = await setup();
    const t = h.use(fixture(7, h.e.now()));
    await until(h.e, accept(h.e.ctx, t));
    await h.e.pump();
    await h.e.session(105, GEN + 1, NATIVE, true);
    await h.drive();
    expect(encounterState(h.e.ctx).active.size).toBe(0); // replaced owner revokes all
    const g = await setup();
    const u = g.use(fixture(8, g.e.now()));
    await until(g.e, accept(g.e.ctx, u));
    await g.e.pump();
    g.e.advance(101_000);
    await g.drive();
    expect(encounterState(g.e.ctx).active.size).toBe(0); // finite lease expires without renewal
  });

  test("only a copied native defeat ends the encounter; peers fail, never inferred wins", async () => {
    const h = await setup();
    const t = h.use(fixture(9, h.e.now()));
    await until(h.e, accept(h.e.ctx, t));
    await h.e.pump();
    h.setPhase("consumed", "consent_currency_and_motor_required");
    const at = h.e.now() - 500;
    const items = [{ slot: 0, item_id: 118, count: 2, blocked_by_native_distribution: false }];
    Object.assign(h.mail.get(101)!, { target_defeat_observed: true, defeat_evidence_source: "native_unit_kill_action",
      defeat_action_id: uuid(77), defeat_spell_id: 0, defeat_observed_at_ms: at, defeat_target_guid: TARGET, defeat_target_entry: 644,
      loot_observation: { evidence_source: "native_attributed_corpse_loot", defeat_action_id: uuid(77), target_guid: TARGET,
        target_entry: 644, observed_at_ms: at, map_id: DEADMINES_MAP_ID, instance_id: 44, group_guid: 55, phase_mask: 1,
        target_phase_mask: 1, loot_method: 3, distance_yards: 3, native_loot_allowed: true, copper_available: 10,
        actor_in_combat: false, execution_available: false, custody_observed: false, inventory_capacity_verified: false, items } });
    await h.drive();
    expect(encounterState(h.e.ctx).active.size).toBe(0);
    expect(h.e.cancels).toHaveLength(5);
    let ev = h.events();
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ kind: "dungeon.encounter.ended", occurred_at_ms: at, dedupe_key: `dungeon:encounter:${t.members[0]!.lease_id}:terminal`,
      payload: { execution_lease_id: t.members[0]!.lease_id, reason: "native_exact_target_defeated",
        dungeon_encounter_receipt: { phase: "encounter_ended", gameplay_completion_observed: false,
          defeat: { action_id: uuid(77), target_guid: TARGET, target_entry: 644, evidence_source: "native_unit_kill_action" } } } });
    expect(ev[0].payload.dungeon_encounter_receipt.loot_observation.items[0].item_id).toBe(118);
    items[0]!.item_id = 999; // native loot values are frozen across retries
    expect(ev[0].payload.dungeon_encounter_receipt.loot_observation.custody_observed).toBe(false);
    h.setPhase("cancelled", "native_cancelled", [102, 103, 104, 105]);
    await h.drive();
    ev = h.events();
    expect(ev).toHaveLength(5);
    for (const x of ev.slice(1)) {
      expect(x.kind).toBe("dungeon.encounter.failed");
      expect(x.payload.dungeon_encounter_receipt.defeat).toBeUndefined();
    }
    await h.drive();
    expect(h.events()).toHaveLength(5); // the immutable native event is enqueued once
    expect(encounterState(h.e.ctx).retired.size).toBe(0); // all five own boundaries release the retained run
  });

  test("motor: a consumed run asks for one exact melee ticket and transports it to the owner", async () => {
    const h = await setup();
    const t = h.use(fixture(10, h.e.now()));
    await until(h.e, accept(h.e.ctx, t));
    await h.e.pump();
    h.handlers["/dungeon-encounters/current"] = () => ({ json: { boot_id: BOOT, encounter_id: t.encounter_id,
      dispatch_id: t.dispatch_id, current: true, native_execution_observed: false } });
    h.handlers["/dungeon-encounters/melee-action"] = (b) => ({ json: { action_id: b.action_id, owner_lease_id: b.owner_lease_id,
      wire: b.wire, native_execution_observed: false, expires_at_ms: h.e.now() + 2000 } });
    h.setPhase("consumed", "consent_currency_and_motor_required");
    h.mail.get(101)!.melee_ready = true;
    h.mail.get(102)!.melee_ready = true; // the healer never swings
    await h.drive();
    const melee = h.posts("/melee-action");
    expect(melee).toHaveLength(1);
    expect(melee[0]!.body).toMatchObject({ owner_soul_id: 1, owner_lease_id: t.members[0]!.lease_id });
    const step = h.e.steps.find((s) => s.step === "melee")!;
    expect(step.params).toEqual({ action_id: melee[0]!.body.action_id, expires_at_ms: h.e.now() + 2000 });
    expect(encounterState(h.e.ctx).active.size).toBe(1);
    // A refused ticket stops the run.
    h.e.stepResult = () => ({ ok: false, error: "native_refused" });
    h.e.advance(1000);
    await h.drive();
    expect(encounterState(h.e.ctx).active.size).toBe(0);
  });
});

describe("encounter observations (coordination)", () => {
  function observation(guid: number, gen = GEN) {
    return { instance: { character_guid: guid, native_generation: NATIVE, actor_generation: gen, dungeon_id: DEADMINES_LFG_DUNGEON_ID,
      map_id: DEADMINES_MAP_ID, instance_id: 44, group_guid: 55, actor_phase_mask: 1, member_character_guids: BODIES,
      native_role: guid === 101 ? "tank" : guid === 102 ? "healer" : "damage", alive: true, in_combat: false,
      encounter_authority_available: false, gameplay_completion_observed: false, evidence_source: "native_dungeon_instance_membership" },
      target: { guid: TARGET, entry: 644, phase_mask: 1, distance_yards: 10, alive: true, hostile: true, attackable: true,
        evidence_source: "native_dungeon_hostile_creature" } };
  }
  const recovery = () => ({ map_id: DEADMINES_MAP_ID, instance_id: 44, generation: GEN, home_map_id: 0, native_generation: NATIVE,
    in_dungeon: true, grouped: true, can_return_home: false, at_home: false, snapshot: "s" });

  test("observe_group bootstraps five independent own observations once per group window", async () => {
    const h = await setup();
    h.e.readers.dungeon_encounter = (_p, guid) => ({ observation: observation(guid!), mailbox: null });
    h.e.readers.recovery_state = () => recovery();
    expect(await until(h.e, observeGroup(h.e.ctx, 101, 1, BOOT, observation(101)))).toBe(true);
    await h.e.pump();
    const batch = h.posts("/dungeon-encounters/observations");
    expect(batch).toHaveLength(1);
    expect(batch[0]!.body.boot_id).toBe(BOOT);
    const events = batch[0]!.body.events;
    expect(events).toHaveLength(5);
    events.forEach((e: any, i: number) => {
      expect(e).toMatchObject({ soul_id: i + 1, actor_soul_id: i + 1, actor_generation: GEN, kind: "quest.snapshot",
        dedupe_key: `encounter-observation:${e.event_id}`, authority: "observed", source: { kind: "native", boot_id: BOOT } });
      expect(e.payload.dungeon_encounter_observation.instance.character_guid).toBe(101 + i);
      expect(e.payload.recovery.snapshot).toBeUndefined();
      expect(e.payload.available_adapters).toBeUndefined();
      expect(e.payload.dungeon_encounter_offer).toBeUndefined();
    });
    expect(h.e.observes.every((o) => o.params?.expected_guid === TARGET)).toBe(true);
    expect(await until(h.e, observeGroup(h.e.ctx, 101, 1, BOOT, observation(101)))).toBe(false); // 120 s per group window
    // A body an active run owns, or outside the roster, never bootstraps.
    expect(await until(h.e, observeGroup(h.e.ctx, 106, 6, BOOT, observation(106)))).toBe(false);
  });

  test("a candidate is only a hint: five exact rereads, then the persisted native dispatch reaches each mailbox once", async () => {
    const h = await setup();
    const t = fixture(11, h.e.now());
    h.e.readers.dungeon_encounter = (params, guid) => ({ observation: params?.expected_guid ? observation(guid!) : null, mailbox: null });
    const candidate = { encounter_id: t.encounter_id, expires_at_ms: t.expires_at_ms, native_execution_observed: false,
      members: BODIES.map((b) => ({ soul_id: b - 100, observation: observation(b) })) };
    h.handlers["/dungeon-encounters/native-dispatch"] = () => ({ json: t });
    h.use(t);
    expect(await until(h.e, observeCandidate(h.e.ctx, candidate, BOOT))).toBe(true);
    await h.e.pump();
    const post = h.posts("/native-dispatch")[0]!;
    expect(post.body.encounter_id).toBe(t.encounter_id);
    expect(post.body.events).toHaveLength(5);
    expect(post.body.events[0]).toMatchObject({ dedupe_key: `encounter-readiness:${post.body.events[0].event_id}`,
      payload: { dungeon_encounter_observation: { target: { guid: TARGET } } } });
    expect(h.e.started).toHaveLength(5);
    expect(encounterState(h.e.ctx).active.has(t.encounter_id)).toBe(true);
    expect(await until(h.e, observeCandidate(h.e.ctx, candidate, BOOT))).toBe(false); // claimed once
    // A changed reread (another target) never claims.
    const g = await setup();
    g.e.readers.dungeon_encounter = (_p, guid) => ({ observation: { ...observation(guid!), target: { ...observation(guid!).target,
      entry: 645 } }, mailbox: null });
    expect(await until(g.e, observeCandidate(g.e.ctx, { ...candidate, encounter_id: uuid(91) }, BOOT))).toBe(false);
    expect(g.posts("/native-dispatch")).toHaveLength(0);
  });
});
