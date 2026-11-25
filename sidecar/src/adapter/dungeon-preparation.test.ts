// Port of lua/tests/continuous_dungeon_test.lua, lua/tests/continuous_dungeon_coordination_test.lua, and the
// dungeon readiness / instance / run-progress cases of lua/tests/dungeon_observation_test.lua on protocol v2.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { setPoolForTests } from "../db.ts";
import { sessionCohort } from "./controllers/native-sessions.ts";
import { publishSnapshot } from "./continuous-life.ts";
import { accept as acceptEncounter, dungeonDriver, dungeonPeers, encounterTimers } from "./dungeon-encounter.ts";
import {
  dungeonInstanceObservation,
  dungeonObservation,
  drivePreparations,
  observePreparationCandidate,
  preparationBodies,
  preparationDriver,
  preparationState,
  preparationTimers,
  publishDungeonRunProgress,
  requestPreparation,
} from "./dungeon-preparation.ts";
import { featureRoutes } from "./feature-routes.ts";
import { BOOT, FakeEngine, lifeRouteStub, lookupStub, until, type StartedLease } from "./test-engine.ts";
import { DEADMINES_LFG_DUNGEON_ID, DEADMINES_MAP_ID } from "../soul-runtime/dungeon-ids.ts";
import { DungeonInstanceObservationSchema, DungeonObservationSchema } from "../soul-runtime/dungeon-observation.ts";
import { validateDungeonPreparationTerminal } from "../soul-runtime/dungeon-preparation-terminal.ts";

const original = { ...featureRoutes };
const originalCohort = sessionCohort.souls;
const originalPrepTimers = preparationTimers.after;
const originalEncounterTimers = encounterTimers.after;
const ENV = [
  "AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED",
  "AI_MMO_SOUL_DUNGEON_ENABLED",
  "AI_MMO_SOUL_DUNGEON_MOTOR_ENABLED",
  "AI_MMO_SOUL_AUTONOMOUS_DUEL_GUIDS",
  "AI_MMO_FIXED_COHORT_SIZE",
] as const;
const savedEnv: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const k of ENV) savedEnv[k] = process.env[k];
  process.env.AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED = "1";
  process.env.AI_MMO_SOUL_DUNGEON_ENABLED = "1";
  process.env.AI_MMO_SOUL_DUNGEON_MOTOR_ENABLED = "1";
  process.env.AI_MMO_SOUL_AUTONOMOUS_DUEL_GUIDS = Array.from({ length: 100 }, (_, i) => 101 + i).join(",");
  delete process.env.AI_MMO_FIXED_COHORT_SIZE;
  dungeonDriver.loop = false;
  preparationDriver.loop = false;
  dungeonPeers.preparationBodies = preparationBodies;
  preparationTimers.after = (ms, fn) => {
    const x = setTimeout(fn, Math.min(ms, 200));
    return () => clearTimeout(x);
  };
});

afterEach(() => {
  for (const k of ENV) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  setPoolForTests(null);
  Object.assign(featureRoutes, original);
  sessionCohort.souls = originalCohort;
  preparationTimers.after = originalPrepTimers;
  encounterTimers.after = originalEncounterTimers;
  dungeonPeers.preparationBodies = preparationBodies;
  dungeonDriver.loop = true;
  preparationDriver.loop = true;
});

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const BODIES = [101, 102, 103, 104, 105] as const;
const GEN = 7;

function fixture(serial: number, expires = 1_300_000) {
  const runId = uuid(100 + serial);
  const dispatchId = uuid(200 + serial);
  const bindings = BODIES.map((guid, idx) => ({
    lease_id: uuid(serial * 100 + 10 + idx + 1),
    soul_id: idx + 1,
    activity_id: uuid(serial * 100 + 20 + idx + 1),
    activity_version: 1,
    character_guid: guid,
    actor_generation: GEN,
    native_generation: 21 + idx + 1,
    expires_at_ms: expires,
    native_role: (idx === 0 ? "tank" : idx === 1 ? "healer" : "damage") as "tank" | "healer" | "damage",
  }));
  const run = {
    run_constraint: `dungeon_run:${runId}`,
    execution_available: false as const,
    team_id: 0 as const,
    bindings,
  };
  const members = bindings.map((b, idx) => ({
    ...b,
    role_mask: idx === 0 ? 2 : idx === 1 ? 4 : 8,
  }));
  const roster_encoding = members
    .map((m) => `${m.character_guid}:${m.native_generation}:${m.role_mask}:${m.lease_id}`)
    .join(";");
  const transport = {
    run_id: runId,
    dispatch_id: dispatchId,
    boot_id: BOOT,
    team_id: 0 as const,
    dungeon_id: DEADMINES_LFG_DUNGEON_ID,
    dungeon_map_id: DEADMINES_MAP_ID,
    expires_at_ms: expires,
    members,
    roster_encoding,
    evidence_source: "persisted_dungeon_preparation" as const,
    native_execution_observed: false as const,
  };
  return { run, transport };
}

async function setup() {
  const e = new FakeEngine(1_000_000);
  const calls: Array<{ path: string; body: any }> = [];
  const handlers: Record<string, (body: any) => { status?: number; json: unknown }> = {};
  featureRoutes.continuousLife = lifeRouteStub(calls, handlers);
  const souls: Record<number, number> = {};
  for (let b = 101; b <= 200; b++) souls[b] = b - 100;
  featureRoutes.playerbot = lookupStub(souls);
  await e.boot(BODIES.map((guid, idx) => ({ guid, generation: GEN, native: 21 + idx + 1 })));
  e.startResult = () => ({ ok: true, data: { admitted: true, native_reason: "owner_update_pending", phase: "submitted" } });

  const sendUpdate = async (
    s: StartedLease,
    phase: string,
    reason: string,
    terminal: boolean,
    extra: Record<string, unknown> = {},
  ) => {
    const receipt = {
      lease_id: s.lease_id,
      run_id: s.params.run_id,
      dispatch_id: s.params.dispatch_id,
      boot_id: s.params.boot_id,
      character_guid: s.fence.guid,
      native_generation: s.fence.native_generation,
      expires_at_ms: s.fence.expires_at_ms,
      observed_at_ms: e.now(),
      queued_at_ms: 0,
      phase,
      reason,
      evidence_source: "native_dungeon_preparation",
      gameplay_completion_observed: false,
      ...extra,
    };
    const wirePhase = terminal && phase === "preparation_ended" ? "completed" : phase;
    await e.send([
      {
        kind: "lease.update",
        lease_id: s.lease_id,
        adapter: "dungeon_preparation",
        guid: s.fence.guid,
        generation: s.fence.generation,
        phase: wirePhase,
        terminal,
        reason,
        observed_at_ms: e.now(),
        receipt,
      },
    ]);
    await e.pump();
  };

  const setPhaseForRun = async (
    runId: string,
    phase: string,
    reason: string,
    terminal = false,
    extra: Record<string, unknown> = {},
  ) => {
    for (const s of e.started.filter((x) => x.adapter === "dungeon_preparation" && x.params.run_id === runId)) {
      await sendUpdate(s, phase, reason, terminal, extra);
    }
  };

  const posts = (suffix: string, from = 0) => calls.slice(from).filter((c) => c.path.endsWith(suffix));
  const events = () => calls.filter((c) => c.path === "/events").map((c) => c.body);
  const drive = async () => {
    await until(e, drivePreparations(e.ctx));
  };

  return { e, calls, handlers, sendUpdate, setPhaseForRun, posts, events, drive };
}

describe("dungeon preparation coordinator", () => {
  test("submitted mailboxes are not native admission; five admitted + current consent dispatch once; revoked consent cancels and forgets without fabricating outcomes", async () => {
    const h = await setup();
    const { run, transport } = fixture(1);
    const input = { boot_id: BOOT, fresh_event_ids: [uuid(1), uuid(2), uuid(3), uuid(4), uuid(5)] };

    h.handlers["/dungeon-preparations/claim"] = () => ({ json: run });
    h.handlers["/dungeon-preparations/dispatch"] = () => ({ json: transport });
    h.handlers["/dungeon-preparations/current"] = () => ({
      json: { boot_id: BOOT, run_id: transport.run_id, dispatch_id: transport.dispatch_id, current: true },
    });

    expect(requestPreparation(h.e.ctx, input)).toBe(true);
    await h.e.pump();

    const started = h.e.started.filter((s) => s.adapter === "dungeon_preparation");
    expect(started).toHaveLength(5);
    expect(started[0]!.fence).toEqual({
      boot_id: BOOT,
      guid: 101,
      generation: GEN,
      native_generation: 22,
      expires_at_ms: 1_300_000,
    });
    expect(started[0]!.params).toEqual({
      run_id: transport.run_id,
      dispatch_id: transport.dispatch_id,
      boot_id: BOOT,
      expires_at_ms: 1_300_000,
      team_id: 0,
      roster: transport.roster_encoding,
    });
    expect(dungeonPeers.preparationBodies(h.e.ctx)).toEqual(new Set(BODIES));

    // Encounter accept must refuse bodies owned by an active preparation.
    const encRoster = BODIES.map((b, i) => `${b}:${22 + i}:${GEN}:${i === 0 ? 2 : i === 1 ? 4 : 8}:${uuid(900 + i)}`).join(";");
    const encDispatch = {
      boot_id: BOOT,
      encounter_id: uuid(880),
      dispatch_id: uuid(881),
      expires_at_ms: h.e.now() + 60_000,
      native_execution_observed: false,
      evidence_source: "persisted_dungeon_encounter_dispatch",
      members: BODIES.map((b, i) => ({
        soul_id: i + 1,
        lease_id: uuid(900 + i),
        character_guid: b,
        wire: ["enc1", BOOT, uuid(880), uuid(881), b, DEADMINES_LFG_DUNGEON_ID, DEADMINES_MAP_ID, 44, 55, 1, 1, 644,
          "f130000284000064", h.e.now() + 60_000, encRoster].join("|"),
      })),
    };
    expect(await until(h.e, acceptEncounter(h.e.ctx, encDispatch))).toBe(false);

    // Five submitted mailboxes are NOT native admission: /current runs, 0 dispatch commands sent.
    await h.drive();
    expect(h.posts("/current")).toHaveLength(1);
    expect(h.e.steps.filter((s) => s.step === "dispatch")).toHaveLength(0);

    // Only four admitted still cannot dispatch.
    for (const s of started.slice(0, 4)) await h.sendUpdate(s, "admitted", "native_preparation_admitted", false);
    h.e.advance(2000);
    await h.drive();
    expect(h.e.steps.filter((s) => s.step === "dispatch")).toHaveLength(0);

    // Fifth admitted + fresh /current read dispatches all five exactly once.
    await h.sendUpdate(started[4]!, "admitted", "native_preparation_admitted", false);
    h.e.advance(2000);
    await h.drive();
    expect(h.e.steps.filter((s) => s.step === "dispatch")).toHaveLength(5);
    expect(h.events()).toHaveLength(0); // queue commands never certify gameplay

    // Subsequent drive does not resend dispatch commands.
    h.e.advance(2000);
    await h.drive();
    expect(h.e.steps.filter((s) => s.step === "dispatch")).toHaveLength(5);

    // Revoked consent sends cancel steps, retains active tracking briefly, and forgets after 30 s with 0 events.
    h.handlers["/dungeon-preparations/current"] = () => ({
      json: { boot_id: BOOT, run_id: transport.run_id, dispatch_id: transport.dispatch_id, current: false },
    });
    h.e.advance(2000);
    await h.drive();
    expect(h.e.steps.filter((s) => s.step === "cancel")).toHaveLength(5);
    expect(preparationState(h.e.ctx).active.size).toBe(1);
    expect(h.events()).toHaveLength(0);

    h.e.advance(31_000);
    await h.drive();
    expect(preparationState(h.e.ctx).active.size).toBe(0);
    expect(dungeonPeers.preparationBodies(h.e.ctx).size).toBe(0);
    expect(h.events()).toHaveLength(0);

    // Burned run cannot replay after revocation.
    expect(requestPreparation(h.e.ctx, input)).toBe(true);
    await h.e.pump();
    expect(preparationState(h.e.ctx).active.size).toBe(0);
    expect(h.e.started.filter((s) => s.adapter === "dungeon_preparation")).toHaveLength(5);
  });

  test("actor replacement, roster tampering, /current failure, boot change, finite expiry, and disabled gate fail closed", async () => {
    const input = { boot_id: BOOT, fresh_event_ids: [uuid(1), uuid(2), uuid(3), uuid(4), uuid(5)] };

    // 1. Actor replacement between claim and dispatch denies the complete roster before any lease start.
    {
      const r = await setup();
      const f2 = fixture(2);
      r.handlers["/dungeon-preparations/claim"] = () => ({ json: f2.run });
      r.handlers["/dungeon-preparations/dispatch"] = () => {
        void r.e.session(105, GEN + 1, 26, true);
        return { json: f2.transport };
      };
      expect(requestPreparation(r.e.ctx, input)).toBe(true);
      await r.e.pump();
      expect(r.e.started).toHaveLength(0);
    }

    // 1b. Boot restart before dispatch denies old preparation without starting leases.
    {
      const b = await setup();
      const fb = fixture(22);
      b.handlers["/dungeon-preparations/claim"] = () => ({ json: fb.run });
      b.handlers["/dungeon-preparations/dispatch"] = () => {
        void b.e.send([{ kind: "adapter.hello", adapter_version: 1, boot_id: uuid(999), protocol: 2 }]);
        return { json: fb.transport };
      };
      expect(requestPreparation(b.e.ctx, input)).toBe(true);
      await b.e.pump();
      expect(b.e.started).toHaveLength(0);
    }

    const h = await setup();

    // 2. Transport roster substitution is rejected before native admission.
    const f3 = fixture(3);
    h.handlers["/dungeon-preparations/claim"] = () => ({ json: f3.run });
    h.handlers["/dungeon-preparations/dispatch"] = () => ({
      json: { ...f3.transport, roster_encoding: `${f3.transport.roster_encoding};` },
    });
    expect(requestPreparation(h.e.ctx, input)).toBe(true);
    await h.e.pump();
    expect(h.e.started).toHaveLength(0);

    // 3. /current 503 failure cancels without dispatching.
    const f4 = fixture(4);
    h.handlers["/dungeon-preparations/claim"] = () => ({ json: f4.run });
    h.handlers["/dungeon-preparations/dispatch"] = () => ({ json: f4.transport });
    h.handlers["/dungeon-preparations/current"] = () => ({ status: 503, json: null });
    expect(requestPreparation(h.e.ctx, input)).toBe(true);
    await h.e.pump();
    expect(h.e.started).toHaveLength(5);
    await h.setPhaseForRun(f4.transport.run_id, "admitted", "native_preparation_admitted");
    h.e.advance(2000);
    await h.drive();
    expect(h.e.steps.filter((s) => s.step === "dispatch")).toHaveLength(0);
    expect(h.e.steps.filter((s) => s.step === "cancel")).toHaveLength(5);
    h.e.advance(31_000);
    await h.drive();
    expect(preparationState(h.e.ctx).active.size).toBe(0);

    // 4. Finite preparation expires without renewal or invented outcomes.
    const f5 = fixture(5, h.e.now() + 20_000);
    h.handlers["/dungeon-preparations/claim"] = () => ({ json: f5.run });
    h.handlers["/dungeon-preparations/dispatch"] = () => ({ json: f5.transport });
    expect(requestPreparation(h.e.ctx, input)).toBe(true);
    await h.e.pump();
    h.e.advance(21_000);
    await h.drive();
    expect(h.e.steps.filter((s) => s.step === "dispatch")).toHaveLength(0);
    h.e.advance(31_000);
    await h.drive();
    expect(preparationState(h.e.ctx).active.size).toBe(0);
    expect(h.events()).toHaveLength(0);

    // 5. Unanswered /current times out via preparationTimers and cancels.
    const g = await setup();
    preparationTimers.after = (_ms, fn) => {
      const x = setTimeout(fn, 5);
      return () => clearTimeout(x);
    };
    const f6 = fixture(6, g.e.now() + 100_000);
    g.handlers["/dungeon-preparations/claim"] = () => ({ json: f6.run });
    g.handlers["/dungeon-preparations/dispatch"] = () => ({ json: f6.transport });
    expect(requestPreparation(g.e.ctx, input)).toBe(true);
    await g.e.pump();
    await g.setPhaseForRun(f6.transport.run_id, "admitted", "native_preparation_admitted");
    const never = new Hono();
    never.post("/*", () => new Promise<Response>(() => {}));
    never.get("/*", () => new Promise<Response>(() => {}));
    featureRoutes.continuousLife = never;
    g.e.advance(2000);
    await until(g.e, drivePreparations(g.e.ctx));
    await new Promise((r) => setTimeout(r, 30));
    await g.e.pump();
    expect(g.e.steps.filter((s) => s.step === "dispatch")).toHaveLength(0);
    expect(g.e.steps.filter((s) => s.step === "cancel")).toHaveLength(5);

    // 6. Disabled feature refuses requests immediately.
    process.env.AI_MMO_SOUL_DUNGEON_ENABLED = "0";
    expect(requestPreparation(h.e.ctx, input)).toBe(false);
  });

  test("five actual preparation_ended and terminal failure receipts emit validated life events once", async () => {
    const h = await setup();
    const input = { boot_id: BOOT, fresh_event_ids: [uuid(1), uuid(2), uuid(3), uuid(4), uuid(5)] };

    // Success terminal: preparation_ended -> dungeon.preparation.ended
    const f1 = fixture(10, h.e.now() + 200_000);
    h.handlers["/dungeon-preparations/claim"] = () => ({ json: f1.run });
    h.handlers["/dungeon-preparations/dispatch"] = () => ({ json: f1.transport });
    expect(requestPreparation(h.e.ctx, input)).toBe(true);
    await h.e.pump();
    const queuedAt = h.e.now() - 10;
    await h.setPhaseForRun(f1.transport.run_id, "preparation_ended", "formed_group_or_instance_observed", true, {
      queued_at_ms: queuedAt,
    });
    await h.drive();
    expect(preparationState(h.e.ctx).active.size).toBe(0);
    expect(dungeonPeers.preparationBodies(h.e.ctx).size).toBe(0);

    const ended = h.events();
    expect(ended).toHaveLength(5);
    ended.forEach((ev, idx) => {
      const b = f1.run.bindings[idx]!;
      expect(ev.kind).toBe("dungeon.preparation.ended");
      expect(ev.dedupe_key).toBe(`dungeon:preparation:${b.lease_id}:terminal`);
      expect(ev.payload.dungeon_id).toBe(DEADMINES_LFG_DUNGEON_ID);
      const parsed = validateDungeonPreparationTerminal(ev, {
        leaseId: b.lease_id,
        runId: f1.transport.run_id,
        dispatchId: f1.transport.dispatch_id,
        characterGuid: b.character_guid,
        nativeGeneration: b.native_generation,
        issuedAtMs: h.e.now() - 1000,
        expiresAtMs: b.expires_at_ms,
      });
      expect(parsed.gameplay_completion_observed).toBe(false);
    });

    // Failure terminal: denied / cancelled / failed -> dungeon.preparation.failed; invalid queued_at_ms=0 on preparation_ended ignored
    const f2 = fixture(11, h.e.now() + 200_000);
    h.handlers["/dungeon-preparations/claim"] = () => ({ json: f2.run });
    h.handlers["/dungeon-preparations/dispatch"] = () => ({ json: f2.transport });
    expect(requestPreparation(h.e.ctx, input)).toBe(true);
    await h.e.pump();
    const s2 = h.e.started.filter((x) => x.params.run_id === f2.transport.run_id);
    await h.sendUpdate(s2[0]!, "denied", "native_preparation_admission_denied", true, { queued_at_ms: 0 });
    await h.sendUpdate(s2[1]!, "failed", "native_dungeon_queue_denied", true, { queued_at_ms: 0 });
    await h.sendUpdate(s2[2]!, "cancelled", "native_cancelled", true, { queued_at_ms: h.e.now() - 5 });
    await h.sendUpdate(s2[3]!, "failed", "native_dungeon_packet_queued_authority_withdrawn", true, {
      queued_at_ms: h.e.now() - 5,
    });
    // Invalid: preparation_ended with queued_at_ms === 0 must never be emitted.
    await h.sendUpdate(s2[4]!, "preparation_ended", "formed_group_or_instance_observed", true, { queued_at_ms: 0 });
    await h.drive();
    const failures = h.events().slice(5);
    expect(failures).toHaveLength(4);
    expect(failures.every((ev) => ev.kind === "dungeon.preparation.failed")).toBe(true);
  });
});

describe("dungeon automatic coordination & readiness/instance observations", () => {
  function readinessRow(guid: number, idx: number, gen = GEN) {
    return {
      character_guid: guid,
      native_generation: 21 + idx + 1,
      actor_generation: gen,
      dungeon_id: DEADMINES_LFG_DUNGEON_ID,
      dungeon_map_id: DEADMINES_MAP_ID,
      level: 20,
      minimum_level: 17,
      maximum_level: 26,
      team_id: 0,
      talent_points: 11,
      native_role: idx === 0 ? "tank" : idx === 1 ? "healer" : "damage",
      level_in_catalog_range: true,
      native_lock_present: false,
      idle_for_lfg: true,
      execution_available: false,
      evidence_source: "native_lfg_readiness",
    };
  }

  test("candidate polling re-observes exact five cohort bodies, rejects outside-cohort or stale reads without native reads/claims, and claims once", async () => {
    const h = await setup();
    const f = fixture(20, h.e.now() + 200_000);
    const rows = new Map<number, Record<string, any>>();
    BODIES.forEach((guid, idx) => rows.set(guid, readinessRow(guid, idx)));

    h.e.readers.dungeon_readiness = (_params, guid) => {
      expect(guid! >= 101 && guid! <= 200).toBe(true);
      const r = rows.get(guid!);
      return r ? { available: true, ...r } : null;
    };

    const makeCandidate = () => ({
      run_id: f.transport.run_id,
      expires_at_ms: f.transport.expires_at_ms,
      native_execution_observed: false,
      members: BODIES.map((guid, idx) => ({ soul_id: idx + 1, observation: { ...readinessRow(guid, idx) } })),
    });

    // Outside-cohort member rejected BEFORE any native soul.observe read.
    const outside = makeCandidate();
    outside.members[4]!.observation.character_guid = 201;
    expect(await until(h.e, observePreparationCandidate(h.e.ctx, outside, BOOT))).toBe(false);
    expect(h.e.observes).toHaveLength(0);

    // Stale candidate actor generation denies complete claim.
    const staleEpoch = makeCandidate();
    staleEpoch.members[4]!.observation.actor_generation = GEN - 1;
    expect(await until(h.e, observePreparationCandidate(h.e.ctx, staleEpoch, BOOT))).toBe(false);
    expect(h.posts("/native-claim")).toHaveLength(0);

    // Changed native generation on re-observation denies claim.
    rows.set(105, { ...readinessRow(105, 4), native_generation: 999 });
    expect(await until(h.e, observePreparationCandidate(h.e.ctx, makeCandidate(), BOOT))).toBe(false);
    expect(h.posts("/native-claim")).toHaveLength(0);
    rows.set(105, readinessRow(105, 4));

    // Poll /dungeon-preparations/candidates -> /native-claim -> /dispatch -> 5 leases -> /current -> 5 dispatches.
    let nativeClaimBody: any = null;
    h.handlers["/dungeon-preparations/candidates"] = () => ({
      json: { boot_id: BOOT, candidates: [makeCandidate()] },
    });
    h.handlers["/dungeon-preparations/native-claim"] = (body) => {
      nativeClaimBody = body;
      return { json: f.run };
    };
    h.handlers["/dungeon-preparations/dispatch"] = (body) => {
      expect(body.fresh_event_ids).toEqual(nativeClaimBody.events.map((ev: any) => ev.event_id));
      return { json: f.transport };
    };
    h.handlers["/dungeon-preparations/current"] = () => ({
      json: { boot_id: BOOT, run_id: f.transport.run_id, dispatch_id: f.transport.dispatch_id, current: true },
    });

    await h.drive();
    await h.e.pump();
    expect(nativeClaimBody).not.toBeNull();
    expect(nativeClaimBody.run_constraint).toBe(`dungeon_run:${f.transport.run_id}`);
    expect(nativeClaimBody.events).toHaveLength(5);
    nativeClaimBody.events.forEach((ev: any, idx: number) => {
      expect(ev).toMatchObject({
        kind: "dungeon.preparation.snapshot",
        soul_id: idx + 1,
        actor_soul_id: idx + 1,
        actor_generation: GEN,
        authority: "observed",
        dedupe_key: `dungeon-readiness:${ev.event_id}`,
      });
      expect(DungeonObservationSchema.safeParse(ev.payload.dungeon_observation).success).toBe(true);
    });
    expect(h.e.started.filter((s) => s.adapter === "dungeon_preparation")).toHaveLength(5);

    await h.setPhaseForRun(f.transport.run_id, "admitted", "native_preparation_admitted");
    h.e.advance(2000);
    await h.drive();
    expect(h.e.steps.filter((s) => s.step === "dispatch")).toHaveLength(5);

    // Consumed run cannot replay through fresh candidate observation.
    expect(await until(h.e, observePreparationCandidate(h.e.ctx, makeCandidate(), BOOT))).toBe(false);
  });

  test("lifeHub contributor binds dungeon_readiness and dungeon_instance on quest.snapshot and deduplicates run_progress", async () => {
    const h = await setup();
    const rawReadiness = { available: true, ...readinessRow(101, 0) };
    const rawInstance: Record<string, any> = {
      available: true,
      character_guid: 101,
      native_generation: 22,
      dungeon_id: DEADMINES_LFG_DUNGEON_ID,
      map_id: DEADMINES_MAP_ID,
      instance_id: 44,
      group_guid: 55,
      actor_phase_mask: 1,
      member_character_guids: [101, 102, 103, 104, 105],
      native_role: "tank",
      alive: true,
      in_combat: false,
      encounter_authority_available: false,
      gameplay_completion_observed: false,
      evidence_source: "native_dungeon_instance_membership",
      run_progress: {
        run_id: uuid(333),
        dispatch_id: uuid(334),
        boot_id: BOOT,
        preparation_lease_id: uuid(335),
        preparation_expires_at_ms: h.e.now() + 100_000,
        queued_at_ms: h.e.now() - 200,
        preparation_ended_at_ms: h.e.now() - 100,
        observed_at_ms: h.e.now() - 50,
        difficulty: 0,
        required_mask: 5,
        final_mask: 4,
        completed_mask: 1,
        execution_available: false,
        evidence_source: "native_loaded_encounter_catalog_and_mask",
        encounters: [
          { encounter_id: 1, encounter_index: 0, credit_type: 0, credit_entry: 644, last_encounter_dungeon: 0 },
          { encounter_id: 2, encounter_index: 2, credit_type: 0, credit_entry: 639, last_encounter_dungeon: DEADMINES_LFG_DUNGEON_ID },
        ],
      },
    };

    // Validation unit checks (dungeon_observation_test.lua).
    expect(dungeonObservation({ ...rawReadiness, execution_available: true }, 101, GEN)).toBeNull();
    expect(dungeonObservation({ ...rawReadiness, character_guid: 102 }, 101, GEN)).toBeNull();
    expect(dungeonObservation({ ...rawReadiness, available: false }, 101, GEN)).toBeNull();
    expect(dungeonInstanceObservation({ ...rawInstance, gameplay_completion_observed: true }, 101, GEN)).toBeNull();
    expect(dungeonInstanceObservation({ ...rawInstance, member_character_guids: [101, 102, 103, 104, 104] }, 101, GEN)).toBeNull();
    expect(dungeonInstanceObservation({ ...rawInstance, member_character_guids: [102, 103, 104, 105, 106] }, 101, GEN)).toBeNull();

    h.e.readers.recovery_state = () => ({
      snapshot: "s",
      map_id: DEADMINES_MAP_ID,
      instance_id: 44,
      generation: GEN,
      home_map_id: 0,
      native_generation: 22,
      in_dungeon: true,
      grouped: true,
      can_return_home: false,
      at_home: false,
    });
    h.e.readers.dungeon_readiness = () => rawReadiness;
    h.e.readers.dungeon_instance = () => rawInstance;
    h.e.readers.dungeon_encounter = () => ({ observation: null, mailbox: null });
    h.e.readers.dungeon_loot = () => ({ read: null, receipt: null });

    const body = {
      player: { guid: 101, name: "Body101", level: 20, race: 1, class: 1, map: 36, zone: 1581, x: 0, y: 0, z: 0, o: 0, is_bot: true, generation: GEN },
      online: true,
      generation: GEN,
      native_generation: 22,
      observed_ms: h.e.now(),
    };
    expect(
      await until(
        h.e,
        publishSnapshot(h.e.ctx, BOOT, { soul_id: 1, character_guid: 101, due_cohort_review: true, observe_dungeon: true }, body),
      ),
    ).toBe(true);

    const evs = h.events();
    const progressEv = evs.find((e) => e.kind === "dungeon.run.progress")!;
    const snapEv = evs.find((e) => e.kind === "quest.snapshot")!;
    expect(progressEv).toBeDefined();
    expect(progressEv.occurred_at_ms).toBe(rawInstance.run_progress.observed_at_ms);
    expect(progressEv.payload.gameplay_certified).toBe(false);
    expect(DungeonObservationSchema.safeParse(snapEv.payload.dungeon_observation).success).toBe(true);
    expect(DungeonInstanceObservationSchema.safeParse(snapEv.payload.dungeon_instance_observation).success).toBe(true);

    // Same mask is enqueued once; full mask emits dungeon.run.completed.
    const parsedInstance = dungeonInstanceObservation(rawInstance, 101, GEN)!;
    expect(publishDungeonRunProgress(h.e.ctx, 101, GEN, 1, BOOT, parsedInstance)).toBe(false);
    parsedInstance.run_progress.completed_mask = 5;
    parsedInstance.run_progress.observed_at_ms = h.e.now() - 10;
    expect(publishDungeonRunProgress(h.e.ctx, 101, GEN, 1, BOOT, parsedInstance)).toBe(true);
    await h.e.pump();
    expect(h.events().find((e) => e.kind === "dungeon.run.completed")).toBeDefined();
  });
});
