import { describe, expect, test } from "bun:test";
import { ActionBodySchema, AdapterEventSchema, type QueuedAction } from "./protocol.ts";
import { AdapterRuntime, type AdapterContext } from "./runtime.ts";
import { cohortGuids } from "./controllers/config.ts";
import {
  AdapterActionError,
  currentBoot,
  fenceFor,
  lease,
  LEASE_LOST_AFTER_MS,
  observe,
  openLeases,
  sessionOf,
  v2Controller,
  type LeaseTerminal,
} from "./v2.ts";

const BOOT = "6f1c2a4e-8d3b-4c5a-9e7f-0a1b2c3d4e5f";
const BOOT2 = "7a2d3b5f-9e4c-4d6b-8f80-1b2c3d4e5f60";
const LEASE = "11111111-2222-4333-8444-555555555555";

const ref = { guid: 900, name: "Kaelen", level: 12, is_bot: true, generation: 3, team: 1 };

function clock(start = 1_700_000_000_000) {
  let t = start;
  return { now: () => t, advance: (ms: number) => { t += ms; } };
}

function setup() {
  const c = clock();
  const runtime = new AdapterRuntime({ clock: c.now }).register(v2Controller);
  let captured: AdapterContext | null = null;
  runtime.register({
    name: "probe",
    kinds: ["player.command"],
    handle(ctx) {
      ctx.background("probe", async (bg) => {
        captured = bg;
      });
    },
  });
  const ctx = async (core: "acore" | "forever" = "forever"): Promise<AdapterContext> => {
    await runtime.dispatch(core, [{ kind: "player.command", player: ref, text: ".probe" }]);
    await runtime.settle();
    return captured!;
  };
  const send = (events: unknown[], core: "acore" | "forever" = "forever") => runtime.dispatch(core, events);
  const drain = (core: "acore" | "forever" = "forever"): QueuedAction[] => runtime.drain(core, 64);
  const hello = (boot = BOOT) => send([{ kind: "adapter.hello", adapter_version: 1, protocol: 2, boot_id: boot }]);
  const session = (generation = 3, native = 41, online = true) =>
    send([{ kind: "actor.session", player: ref, online, generation, native_generation: native, observed_ms: c.now() }]);
  const result = (action_id: string, ok: boolean, data?: Record<string, unknown>, error?: string) =>
    send([{ kind: "action.result", action_id, ok, ...(data ? { data } : {}), ...(error ? { error } : {}) }]);
  const update = (phase: string, terminal: boolean, extra: Record<string, unknown> = {}, lease_id = LEASE) =>
    send([{
      kind: "lease.update", lease_id, adapter: "wait", guid: 900, generation: 3, phase, terminal,
      observed_at_ms: c.now(), receipt: {}, ...extra,
    }]);
  return { runtime, clock: c, ctx, send, drain, hello, session, result, update };
}

function fence(boot = BOOT, expiresIn = 30_000, now = 1_700_000_000_000) {
  return { boot_id: boot, guid: 900, generation: 3, native_generation: 41, expires_at_ms: now + expiresIn };
}

async function flush() {
  for (let i = 0; i < 5; i++) await Promise.resolve();
}

describe("protocol v2 schemas", () => {
  test("hello carries boot_id and protocol; PlayerRef carries generation and team", () => {
    const hello = AdapterEventSchema.parse({ kind: "adapter.hello", adapter_version: 1, boot_id: BOOT, protocol: 2 });
    expect(hello).toMatchObject({ boot_id: BOOT, protocol: 2 });
    expect(AdapterEventSchema.safeParse({ kind: "adapter.hello", adapter_version: 1, boot_id: "nope" }).success).toBe(false);
    const login = AdapterEventSchema.parse({ kind: "player.login", player: ref });
    expect(login.kind === "player.login" && login.player).toMatchObject({ generation: 3, team: 1 });
    expect(AdapterEventSchema.safeParse({ kind: "player.login", player: { ...ref, team: 2 } }).success).toBe(false);
  });

  test("actor.session and lease.update", () => {
    const s = AdapterEventSchema.parse({ kind: "actor.session", player: ref, online: true, generation: 3, observed_ms: 5 });
    expect(s.kind === "actor.session" && s.native_generation).toBe(0);
    const u = AdapterEventSchema.parse({
      kind: "lease.update", lease_id: LEASE, adapter: "wait", guid: 900, generation: 3,
      phase: "completed", terminal: true, observed_at_ms: 5,
    });
    expect(u.kind === "lease.update" && u.receipt).toEqual({});
  });

  test("extended v1 events: witnesses, quest level/xp, chat fields", () => {
    const witnesses = { captured_at_ms: 1, instance: 0, phase: 1, character_guids: [900], creature_guids: [5400001] };
    for (const kind of ["player.kill_creature", "player.level", "player.killed_by_creature", "player.killed_by_player", "player.quest_complete", "player.quest_accept"]) {
      const ev = AdapterEventSchema.safeParse({
        kind, player: ref, creature: { guid: 5 }, killer: ref, old_level: 1, quest_id: 7, level: 12, xp: 300, witnesses,
      });
      expect(ev.success).toBe(true);
      expect((ev.data as { witnesses?: unknown }).witnesses).toEqual(witnesses);
    }
    const tooMany = { ...witnesses, character_guids: Array.from({ length: 21 }, (_, i) => i + 1) };
    expect(AdapterEventSchema.safeParse({ kind: "player.level", player: ref, old_level: 1, witnesses: tooMany }).success).toBe(false);
    const chat = AdapterEventSchema.parse({
      kind: "player.chat", player: ref, channel: "raid", text: "hi", selected_guid: 7, speaker_is_leader: true,
      audience: [7, 8], scope: "nearby", chat_observation: { a: 1 },
    });
    expect(chat).toMatchObject({ channel: "raid", selected_guid: 7, speaker_is_leader: true });
  });

  test("new v2 events parse", () => {
    const events = [
      { kind: "duel.event", phase: "started", challenger: ref, target: ref },
      { kind: "player.loot_item", player: ref, item_guid: 1, entry: 2589, count: 1, stack_count: 1, bag: 255, slot: 23 },
      { kind: "coordination.outcome", bot: ref, speaker: ref, correlation_id: "c", intent: "attack", command: "attack", outcome: "completed", moved: true, in_combat: true, map: 0, instance: 0 },
      { kind: "coordination.witness", decision_id: "d", bot: ref, peer: ref, witness_kind: "follow", native_witness: {} },
      { kind: "native.time", player: ref, rows: [{ kind: "quest" }] },
      { kind: "chat.delivery", delivery_id: "x", outcome: "delivered" },
      { kind: "soul.observation", player: ref, observation_kind: "body", observed_at_ms: 1, data: {} },
    ];
    for (const ev of events) expect(AdapterEventSchema.safeParse(ev).success).toBe(true);
  });

  test("v2 actions parse; fences need a uuid boot", () => {
    const actions = [
      { kind: "adapter.config", soul_creature_guids: [], poll_ms: 500, snapshot_ms: 5000, cohort_guids: [900] },
      { kind: "soul.observe", guid: 900, generation: 3, kinds: ["body"] },
      { kind: "soul.lease.start", lease_id: LEASE, adapter: "wait", fence: fence(), params: { ms: 10 } },
      { kind: "soul.lease.step", lease_id: LEASE, step: "extend", expires_at_ms: 5 },
      { kind: "soul.lease.cancel", lease_id: LEASE, reason: "x" },
      { kind: "bot.directed_chat", bot: 900, to: 7, channel: "say", text: "hi", decision_id: LEASE, fence: { snapshot: "s", observed_at_ms: 1 } },
      { kind: "bot.group_chat", bot: 900, channel: "party", text: "hi" },
      { kind: "bot.coordinate", bot: 900, speaker: 7, command: "follow" },
      { kind: "group.set_leader", group_of: 900, leader: 7 },
      { kind: "group.invite", leader: 7, member: 900 },
      { kind: "group.remove", player: 900 },
      { kind: "bot.duel_challenge", bot: 900, target: 901, decision_id: LEASE },
    ];
    for (const a of actions) expect(ActionBodySchema.safeParse(a).success).toBe(true);
    expect(ActionBodySchema.parse({ kind: "adapter.config", soul_creature_guids: [], poll_ms: 500, snapshot_ms: 5000 }))
      .toMatchObject({ cohort_guids: [] });
    expect(ActionBodySchema.safeParse({ kind: "soul.lease.start", lease_id: LEASE, adapter: "wait", fence: { ...fence(), boot_id: "x" } }).success).toBe(false);
    expect(ActionBodySchema.safeParse({ kind: "soul.observe", guid: 900, generation: 3, kinds: [] }).success).toBe(false);
  });

  test("cohort guids come from the environment list", () => {
    expect(cohortGuids(undefined)).toEqual([]);
    expect(cohortGuids("900, 901,x,900,-1")).toEqual([900, 901]);
  });
});

describe("observe helper", () => {
  test("resolves from action.result data", async () => {
    const h = setup();
    const ctx = await h.ctx();
    const p = observe(ctx, 900, 3, ["body"], { range: 10 });
    const [action] = h.drain();
    expect(action!.ack).toBe(true);
    expect(action!.action).toEqual({ kind: "soul.observe", guid: 900, generation: 3, kinds: ["body"], params: { range: 10 } });
    await h.result(action!.id, true, { body: { observed_at_ms: 1, map: 0 } });
    expect(await p).toEqual({ body: { observed_at_ms: 1, map: 0 } });
  });

  test("rejects with the engine error", async () => {
    const h = setup();
    const p = observe(await h.ctx(), 900, 2, ["nope"]);
    const [action] = h.drain();
    await h.result(action!.id, false, undefined, "unknown_reader");
    await expect(p).rejects.toMatchObject({ code: "unknown_reader" });
  });

  test("rejects with timeout when no result ever comes", async () => {
    const h = setup();
    const p = observe(await h.ctx(), 900, 3, ["body"]);
    h.drain();
    h.clock.advance(60_000);
    h.drain();
    const err = await p.catch((e) => e);
    expect(err).toBeInstanceOf(AdapterActionError);
    expect(err.code).toBe("timeout");
  });
});

describe("lease helper", () => {
  test("start, phase updates across requests, one terminal", async () => {
    const h = setup();
    await h.hello();
    const ctx = await h.ctx();
    const handle = lease(ctx, { adapter: "wait", fence: fence(), params: { ms: 100 }, lease_id: LEASE });
    const [start] = h.drain();
    expect(start!.action).toMatchObject({ kind: "soul.lease.start", lease_id: LEASE, adapter: "wait", params: { ms: 100 } });
    await h.result(start!.id, true, { admitted: true, native_reason: "ok" });
    expect(await handle.admitted).toMatchObject({ ok: true, admitted: true, native_reason: "ok" });
    expect(handle.phase()).toBe("admitted");

    const seen: string[] = [];
    handle.onUpdate((u) => seen.push(u.phase));
    await h.update("waiting", false);
    let settled: LeaseTerminal | null = null;
    void handle.terminal.then((t) => (settled = t));
    await flush();
    expect(settled).toBeNull();
    await h.update("completed", true, { receipt: { waited_ms: 100 } });
    await h.update("failed", true);
    const t = await handle.terminal;
    expect(t).toMatchObject({ phase: "completed", synthetic: false, receipt: { waited_ms: 100 } });
    expect(seen).toEqual(["waiting"]);
    expect(openLeases(ctx)).toHaveLength(0);
  });

  test("steps resolve or reject; cancel is queued", async () => {
    const h = setup();
    await h.hello();
    const ctx = await h.ctx();
    const handle = lease(ctx, { adapter: "wait", fence: fence(), lease_id: LEASE });
    h.drain();
    const okStep = handle.step("extend", { ms: 50 });
    const badStep = handle.step("dispatch");
    const [s1, s2] = h.drain();
    expect(s1!.action).toMatchObject({ kind: "soul.lease.step", lease_id: LEASE, step: "extend", params: { ms: 50 } });
    await h.result(s1!.id, true, { phase: "waiting" });
    await h.result(s2!.id, false, undefined, "wrong_phase");
    expect(await okStep).toEqual({ phase: "waiting" });
    await expect(badStep).rejects.toMatchObject({ code: "wrong_phase" });
    handle.cancel("soul changed its mind");
    expect(h.drain()[0]!.action).toEqual({ kind: "soul.lease.cancel", lease_id: LEASE, reason: "soul changed its mind" });
    await h.update("cancelled", true, { reason: "soul changed its mind" });
    expect((await handle.terminal).phase).toBe("cancelled");
    handle.cancel("again");
    expect(h.drain()).toHaveLength(0);
  });

  test("a rejected start settles once, even if the engine also sends denied", async () => {
    const h = setup();
    await h.hello();
    const handle = lease(await h.ctx(), { adapter: "wait", fence: fence(), lease_id: LEASE });
    const [start] = h.drain();
    await h.result(start!.id, false, { admitted: false, native_reason: "busy" }, "native_denied");
    expect(await handle.admitted).toMatchObject({ ok: false, error: "native_denied", admitted: false, native_reason: "busy" });
    await h.update("denied", true, { reason: "busy" });
    expect(await handle.terminal).toMatchObject({ phase: "denied", reason: "native_denied", synthetic: true });
  });

  test("a new boot drops leases fenced to the old one; old-boot fences are refused locally", async () => {
    const h = setup();
    await h.hello(BOOT);
    const ctx = await h.ctx();
    const handle = lease(ctx, { adapter: "wait", fence: fence(BOOT), lease_id: LEASE });
    h.drain();
    await h.hello(BOOT2);
    expect(currentBoot(ctx)).toBe(BOOT2);
    expect(await handle.terminal).toMatchObject({ phase: "revoked", reason: "stale_boot", synthetic: true });
    // The engine's later update for it is ignored safely.
    const res = await h.update("completed", true);
    expect(res.accepted).toBe(1);

    const stale = lease(ctx, { adapter: "wait", fence: fence(BOOT) });
    expect(h.drain()).toHaveLength(0);
    expect(await stale.admitted).toMatchObject({ ok: false, error: "stale_boot" });
  });

  test("updates for unknown leases (sidecar restarted) are ignored", async () => {
    const h = setup();
    const res = await h.update("completed", true);
    expect(res).toMatchObject({ accepted: 1, rejected: 0 });
  });

  test("an unacknowledged start is cancelled and settled", async () => {
    const h = setup();
    await h.hello();
    const handle = lease(await h.ctx(), { adapter: "wait", fence: fence(), lease_id: LEASE });
    h.drain();
    h.clock.advance(60_000);
    const cancels = h.drain();
    expect(cancels.map((a) => a.action)).toEqual([{ kind: "soul.lease.cancel", lease_id: LEASE, reason: "start_unacknowledged" }]);
    expect(await handle.terminal).toMatchObject({ phase: "revoked", reason: "start_unacknowledged" });
  });

  test("a lost terminal is dropped after the fence expiry window", async () => {
    const h = setup();
    await h.hello();
    const handle = lease(await h.ctx(), { adapter: "wait", fence: fence(BOOT, 1000), lease_id: LEASE });
    const [start] = h.drain();
    await h.result(start!.id, true, { admitted: true });
    h.clock.advance(1000 + LEASE_LOST_AFTER_MS + 1);
    await h.send([{ kind: "world.snapshot", humans: [], bots: [], creatures: [] }]);
    expect(await handle.terminal).toMatchObject({ phase: "expired", reason: "terminal_lost" });
  });

  test("sessions build fences; leases are per core", async () => {
    const h = setup();
    await h.hello();
    await h.session(3, 41);
    const ctx = await h.ctx();
    expect(sessionOf(ctx, 900)).toMatchObject({ online: true, generation: 3, native_generation: 41 });
    expect(fenceFor(ctx, 900, { ttl_ms: 5000, snapshot: "s" })).toEqual({
      boot_id: BOOT, guid: 900, generation: 3, native_generation: 41, snapshot: "s", expires_at_ms: h.clock.now() + 5000,
    });
    // An older generation's late report does not win.
    await h.session(2, 40);
    expect(sessionOf(ctx, 900)!.generation).toBe(3);
    await h.session(3, 41, false);
    expect(fenceFor(ctx, 900, { ttl_ms: 5000 })).toBeNull();
    const acore = await h.ctx("acore");
    expect(currentBoot(acore)).toBeNull();
    expect(sessionOf(acore, 900)).toBeUndefined();
  });
});
