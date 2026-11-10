// Port of lua/tests/native_sessions_test.lua: the sidecar-side native session
// reporter on protocol v2 (boot, cohort manifest, mapping verification, session
// heartbeats as in-process calls).

import { afterEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { setPoolForTests } from "../db.ts";
import { createAdapterRuntime } from "./controllers/index.ts";
import { nativeSessionConfirmed, nativeSessionStatus, nativeSessionsReady, sessionCohort } from "./controllers/native-sessions.ts";
import { featureRoutes } from "./feature-routes.ts";
import type { AdapterRuntime } from "./runtime.ts";

const BOOT = "11111111-1111-4111-8111-111111111111";
const original = { ...featureRoutes };
const originalCohort = sessionCohort.souls;
afterEach(() => {
  Object.assign(featureRoutes, original);
  sessionCohort.souls = originalCohort;
  setPoolForTests(null);
});

type Call = { method: string; path: string; body: Record<string, any> | null };

function livingWorldStub(calls: Call[], opts: {
  members?: () => Array<{ soul_id: number; character_guid: number }> | null;
  boot?: () => number;
  session?: () => number;
} = {}) {
  const route = new Hono();
  route.post("/native/boot", async (c) => {
    calls.push({ method: "POST", path: "/native/boot", body: await c.req.json() });
    const status = opts.boot?.() ?? 200;
    return c.json({ boot_id: BOOT }, status as 200);
  });
  route.post("/native/session", async (c) => {
    calls.push({ method: "POST", path: "/native/session", body: await c.req.json() });
    const status = opts.session?.() ?? 200;
    return c.json({ result: "update" }, status as 200);
  });
  route.get("/native/cohort", (c) => {
    calls.push({ method: "GET", path: "/native/cohort", body: null });
    const members = opts.members ? opts.members() : [{ soul_id: 7, character_guid: 70 }, { soul_id: 8, character_guid: 80 }];
    if (!members) return c.json({ error: "native_cohort_unavailable" }, 409);
    return c.json({ boot_id: c.req.query("boot_id"), members, observation_only: true, command_authorized: false });
  });
  featureRoutes.livingWorld = route;
}

function resolverStub(calls: Call[], resolve: (guid: number) => number | null) {
  const route = new Hono();
  route.post("/*", async (c) => {
    const body = await c.req.json();
    calls.push({ method: "POST", path: c.req.path, body });
    return c.json({ soul_id: resolve(Number(body.character_guid)) });
  });
  featureRoutes.playerbot = route;
}

function clock(start = 1_000_000) {
  let t = start;
  return { now: () => t, advance: (ms: number) => { t += ms; } };
}

const ref = (guid: number, isBot = true) => ({ guid, name: `Body${guid}`, level: 20, is_bot: isBot, generation: 1 });
const session = (guid: number, generation: number, online: boolean, isBot = true, at = 0) =>
  ({ kind: "actor.session", player: { ...ref(guid, isBot), generation }, online, generation, native_generation: isBot ? 3 : 0, observed_ms: at });
const hello = { kind: "adapter.hello", adapter_version: 1, boot_id: BOOT, protocol: 2 };
const snapshot = { kind: "world.snapshot", humans: [], bots: [], creatures: [] };

async function settled(runtime: AdapterRuntime, events: unknown[]) {
  await runtime.dispatch("forever", events);
  await runtime.settle();
}

function sessions(calls: Call[]) {
  return calls.filter((c) => c.path === "/native/session").map((c) => c.body!);
}

async function bootedRuntime(calls: Call[], c: ReturnType<typeof clock>, resolve = (guid: number) => guid / 10) {
  sessionCohort.souls = () => [7, 8];
  setPoolForTests({ async execute() { return [[], []]; } } as never);
  livingWorldStub(calls);
  resolverStub(calls, resolve);
  const runtime = createAdapterRuntime({ clock: c.now });
  await settled(runtime, [hello]);
  return runtime;
}

describe("native session reporter", () => {
  test("boot registers once; only verified cohort bot bodies report; acknowledgements are fresh and per generation", async () => {
    const calls: Call[] = [];
    const c = clock();
    const runtime = await bootedRuntime(calls, c);
    const boots = calls.filter((x) => x.path === "/native/boot");
    expect(boots).toHaveLength(1);
    expect(boots[0]!.body).toEqual({ boot_id: BOOT, started_ms: 1_000_000 });
    // Manifest and mapping verification run on the next ticks.
    await settled(runtime, [snapshot]);
    await settled(runtime, [snapshot]);
    expect(calls.filter((x) => x.path === "/lookup").map((x) => x.body!.character_guid).sort()).toEqual([70, 80]);
    // A human and an unenrolled bot never report.
    await settled(runtime, [session(90, 1, true, false, c.now()), session(70, 1, true, true, c.now())]);
    await settled(runtime, [snapshot]);
    await settled(runtime, [session(80, 1, true, true, c.now())]);
    await settled(runtime, [snapshot]);
    const sent = sessions(calls);
    expect(sent.map((s) => s.soul_id)).toEqual([7, 8]);
    expect(sent[0]).toMatchObject({ boot_id: BOOT, character_guid: 70, generation: 1, online: true, is_bot: true, sequence_number: 1 });
    expect(sent[1]!.sequence_number).toBe(2);
  });

  test("confirmed needs a fresh acknowledged session of the current login; logout invalidates; a human body retires", async () => {
    const calls: Call[] = [];
    const c = clock();
    const runtime = await bootedRuntime(calls, c);
    await settled(runtime, [snapshot]);
    await settled(runtime, [snapshot]);
    const ctx = contextOf(runtime);
    await runtime.dispatch("forever", [session(70, 1, true, true, c.now())]);
    expect(nativeSessionConfirmed(ctx, 70)).toBe(false); // queued registration is not an acknowledgement
    await runtime.settle();
    expect(nativeSessionConfirmed(ctx, 70)).toBe(true);
    c.advance(31_000);
    expect(nativeSessionConfirmed(ctx, 70)).toBe(false); // an expired acknowledgement cannot authorize
    c.advance(-31_000);
    await settled(runtime, [session(70, 1, false, true, c.now())]);
    expect(nativeSessionConfirmed(ctx, 70)).toBe(false);
    expect(sessions(calls).at(-1)).toMatchObject({ online: false, generation: 1 });
    await settled(runtime, [session(70, 2, true, true, c.now())]);
    expect(sessions(calls).at(-1)).toMatchObject({ online: true, generation: 2 });
    expect(nativeSessionConfirmed(ctx, 70)).toBe(true);
    // A human logs into the formerly bot-controlled body.
    await settled(runtime, [session(70, 3, true, false, c.now())]);
    expect(sessions(calls).at(-1)).toMatchObject({ online: false, generation: 3 });
    expect(nativeSessionConfirmed(ctx, 70)).toBe(false);
  });

  test("one request in flight; failures back off; stale pending data is dropped", async () => {
    const calls: Call[] = [];
    const c = clock();
    sessionCohort.souls = () => [7, 8];
    setPoolForTests({ async execute() { return [[], []]; } } as never);
    let sessionStatus = 503;
    livingWorldStub(calls, { session: () => sessionStatus });
    resolverStub(calls, (g) => g / 10);
    const runtime = createAdapterRuntime({ clock: c.now });
    await settled(runtime, [hello]);
    await settled(runtime, [snapshot]);
    await settled(runtime, [snapshot]);
    await settled(runtime, [session(70, 1, true, true, c.now()), session(80, 1, true, true, c.now())]);
    expect(sessions(calls)).toHaveLength(1);
    await settled(runtime, [snapshot]);
    expect(sessions(calls)).toHaveLength(1); // retry waits out 2 s
    c.advance(2_000);
    sessionStatus = 200;
    await settled(runtime, [snapshot]);
    expect(sessions(calls).length).toBeGreaterThanOrEqual(2);
    expect(nativeSessionStatus(contextOf(runtime))).toMatchObject({ ready: true, targets: 2, verified_targets: 2 });
    sessionStatus = 503;
    c.advance(30_000);
    await settled(runtime, [session(70, 1, true, true, c.now())]);
    const before = sessions(calls).length;
    c.advance(26_000);
    sessionStatus = 200;
    await settled(runtime, [snapshot]);
    expect(sessions(calls).length).toBe(before); // pending for over 25 s: dropped, never reported late
  });

  test("a manifest identity the resolver contradicts fails closed; a partial manifest authorizes nothing", async () => {
    const calls: Call[] = [];
    const c = clock();
    const runtime = await bootedRuntime(calls, c, () => 999);
    await settled(runtime, [snapshot]);
    await settled(runtime, [snapshot]);
    await settled(runtime, [session(70, 1, true, true, c.now())]);
    expect(sessions(calls)).toHaveLength(0);
    expect(nativeSessionStatus(contextOf(runtime))).toMatchObject({ verified_targets: 0, fresh_acknowledged: 0 });
    // Bounded backoff: the next lookup waits 2 s.
    const lookups = calls.filter((x) => x.path === "/lookup").length;
    await settled(runtime, [snapshot]);
    expect(calls.filter((x) => x.path === "/lookup").length).toBe(lookups);

    const partial: Call[] = [];
    sessionCohort.souls = () => [7, 8];
    livingWorldStub(partial, { members: () => [{ soul_id: 7, character_guid: 70 }] });
    resolverStub(partial, (g) => g / 10);
    const other = createAdapterRuntime({ clock: c.now });
    await settled(other, [hello]);
    await settled(other, [snapshot]);
    await settled(other, [snapshot, session(70, 1, true, true, c.now())]);
    expect(nativeSessionStatus(contextOf(other)).targets).toBe(0); // the partial manifest installs no targets
    expect(sessions(partial)).toHaveLength(0); // a hint alone never registers a body
    // Without a manifest the resolver itself still verifies an enrolled bot body (the 3.3.5 scan path).
    await settled(other, [session(70, 1, true, true, c.now())]);
    expect(sessions(partial).map((x) => x.soul_id)).toEqual([7]);
  });

  test("startup outage: the manifest retries in a bounded batch, then a minute cooldown", async () => {
    const calls: Call[] = [];
    const c = clock();
    sessionCohort.souls = () => [7, 8];
    setPoolForTests({ async execute() { return [[], []]; } } as never);
    let attempts = 0;
    livingWorldStub(calls, { members: () => (++attempts <= 3 ? null : [{ soul_id: 7, character_guid: 70 }, { soul_id: 8, character_guid: 80 }]) });
    resolverStub(calls, (g) => g / 10);
    const runtime = createAdapterRuntime({ clock: c.now });
    await settled(runtime, [hello]);
    await settled(runtime, [snapshot]);
    expect(attempts).toBe(1);
    c.advance(10_000); await settled(runtime, [snapshot]);
    c.advance(10_000); await settled(runtime, [snapshot]);
    expect(attempts).toBe(3);
    c.advance(30_000); await settled(runtime, [snapshot]);
    expect(attempts).toBe(3); // the failed batch observes its full cooldown
    c.advance(30_000); await settled(runtime, [snapshot]);
    expect(attempts).toBe(4);
    expect(nativeSessionStatus(contextOf(runtime)).targets).toBe(2);
    expect(sessions(calls)).toHaveLength(0); // a lookup hint is not native presence
  });

  test("a new engine boot voids the old acknowledgements; a sidecar restart re-registers the stored start time", async () => {
    const calls: Call[] = [];
    const c = clock();
    const runtime = await bootedRuntime(calls, c);
    await settled(runtime, [snapshot]);
    await settled(runtime, [snapshot]);
    await settled(runtime, [session(70, 1, true, true, c.now())]);
    const ctx = contextOf(runtime);
    expect(nativeSessionsReady(ctx)).toBe(BOOT);
    const boot2 = "22222222-2222-4222-8222-222222222222";
    await runtime.dispatch("forever", [{ ...hello, boot_id: boot2 }]);
    expect(nativeSessionConfirmed(ctx, 70)).toBe(false);

    const restarted: Call[] = [];
    sessionCohort.souls = () => [7, 8];
    setPoolForTests({ async execute() { return [[{ boot_id: BOOT, started_ms: 555 }], []]; } } as never);
    livingWorldStub(restarted);
    resolverStub(restarted, (g) => g / 10);
    const again = createAdapterRuntime({ clock: c.now });
    await settled(again, [hello]);
    expect(restarted.find((x) => x.path === "/native/boot")!.body).toEqual({ boot_id: BOOT, started_ms: 555 });
  });

  test("idle without an enrolled cohort (the 3.3.5 realm keeps 09_native_sessions.lua)", async () => {
    const calls: Call[] = [];
    sessionCohort.souls = () => [];
    setPoolForTests({ async execute() { return [[], []]; } } as never);
    livingWorldStub(calls);
    const runtime = createAdapterRuntime({ clock: clock().now });
    await settled(runtime, [hello, snapshot]);
    expect(calls).toHaveLength(0);
  });
});

// The runtime's per-core context, for the exported read helpers.
function contextOf(runtime: AdapterRuntime) {
  return (runtime as unknown as { context(core: string, sink: null): never }).context("forever", null);
}
