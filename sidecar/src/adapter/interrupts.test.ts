// soul_interrupts.lua and bot_zone_assist.lua as the `interrupts` and `zone_assist`
// controllers: the same check-in bodies, cooldown and cadence, the same bot pull
// decision, and both idle unless switched on and on a core that hands them over.

import { afterEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { setPoolForTests } from "../db.ts";
import { createAdapterRuntime } from "./controllers/index.ts";
import { checkinBody, pollInterrupts } from "./controllers/interrupts.ts";
import { gameDistance, planZoneAssist } from "./controllers/zone-assist.ts";
import { featureRoutes } from "./feature-routes.ts";
import { ActionBodySchema, AdapterEventSchema } from "./protocol.ts";

const BOOT = "22222222-2222-4222-8222-222222222222";
const original = { ...featureRoutes };
const ENV = ["AI_MMO_LEGACY_INTERRUPTS", "AI_MMO_LEGACY_PLAYERBOT_ZONE_ASSIST"] as const;
afterEach(() => {
  setPoolForTests(null);
  Object.assign(featureRoutes, original);
  for (const k of ENV) delete process.env[k];
});

const player = (guid: number, f: Record<string, unknown> = {}) =>
  ({ guid, name: `P${guid}`, level: 10, map: 0, x: 0, y: 0, z: 0, ...f });
const bot = (guid: number, f: Record<string, unknown> = {}) => ({
  ...player(guid), is_bot: true, hp_pct: 100, mana_pct: 100, in_combat: false, in_group: false, in_lfg: false,
  in_instance: false, moving: false, role: "unknown", ...f,
});

function harness(opts: { mapped?: (guid: number) => number | null; random?: () => number } = {}) {
  let t = 1_000_000_000;
  const checkins: Array<Record<string, unknown>> = [];
  const lookups: number[] = [];
  const checkin = new Hono();
  checkin.post("/", async (c) => {
    checkins.push(await c.req.json());
    return c.json({ error: "soul not found" }, 404);
  });
  featureRoutes.soulCheckin = checkin;
  const playerbot = new Hono();
  playerbot.post("/lookup", async (c) => {
    const g = Number((await c.req.json()).character_guid);
    lookups.push(g);
    return c.json({ soul_id: opts.mapped?.(g) ?? null });
  });
  featureRoutes.playerbot = playerbot;
  setPoolForTests({ async execute() { return [[], []]; } } as never);
  const runtime = createAdapterRuntime({ clock: () => t, random: opts.random, sleep: async (ms) => { t += ms; } });
  // Forever hands every feature over; the other controllers are kept out of these tests.
  const OURS = ["interrupts", "zone_assist"];
  const send = async (events: object[], core: "forever" | "acore" = "forever", features: string[] = OURS) => {
    const res = await runtime.dispatch(core, events, features);
    await runtime.settle();
    return [...res.actions, ...runtime.drain(core, 64)].map((q) => q.action);
  };
  const snap = (humans: object[], bots: object[], core: "forever" | "acore" = "forever", features: string[] = OURS) =>
    send([{ kind: "world.snapshot", humans, bots, creatures: [] }], core, features);
  const hello = (core: "forever" | "acore" = "forever", features: string[] = OURS) =>
    send([{ kind: "adapter.hello", adapter_version: 1, boot_id: BOOT, protocol: 2, features }], core, features);
  return { checkins, lookups, send, snap, hello, advance: (ms: number) => { t += ms; } };
}

describe("interrupts (soul_interrupts.lua)", () => {
  test("the check-in body: character guid, level, hp, mana only when above 0", () => {
    expect(checkinBody({ guid: 5, level: 12, hp_pct: 30, mana_pct: 0 }, "low_hp", "HP at 30%")).toEqual({
      interrupt: "low_hp", interrupt_context: "HP at 30%", character_guid: 5, level: 12, hp_pct: 30,
    });
    expect(checkinBody({ guid: 5, level: 12, hp_pct: 90, mana_pct: 15.5 }, "low_mana", "mana at 15%").mana_pct).toBe(15.5);
  });

  test("the poll: HP < 35 (floored), mana strictly between 0 and 20, low_hp first", () => {
    expect(pollInterrupts({ guid: 1, level: 1, hp_pct: 34.9, mana_pct: 10 })).toEqual([
      { kind: "low_hp", context: "HP at 34%" }, { kind: "low_mana", context: "mana at 10%" },
    ]);
    expect(pollInterrupts({ guid: 1, level: 1, hp_pct: 35, mana_pct: 20 })).toEqual([]);
    expect(pollInterrupts({ guid: 1, level: 1, hp_pct: 100, mana_pct: 0 })).toEqual([]); // no mana pool
    expect(pollInterrupts({ guid: 1, level: 1, hp_pct: 0, mana_pct: 50 })).toEqual([{ kind: "low_hp", context: "HP at 0%" }]);
  });

  test("off by default: no check-ins, and the engine is told not to report XP", async () => {
    const h = harness();
    expect(await h.hello()).toContainEqual({ kind: "interrupts.config", give_xp: false });
    await h.send([{ kind: "player.level", player: player(5, { level: 11 }), old_level: 10 }]);
    h.advance(30_000);
    await h.snap([player(5, { hp_pct: 10 })], []);
    expect(h.checkins).toHaveLength(0);
  });

  test("poll every 30 s from engine start over humans and bots; one interrupt per player per 30 s", async () => {
    process.env.AI_MMO_LEGACY_INTERRUPTS = "1";
    const h = harness();
    expect(await h.hello()).toContainEqual({ kind: "interrupts.config", give_xp: true });
    const humans = [player(5, { hp_pct: 20, mana_pct: 10 })];
    const bots = [bot(900, { hp_pct: 80, mana_pct: 12.7 }), bot(901, { mana_pct: 0 })];
    h.advance(25_000);
    await h.snap(humans, bots);
    expect(h.checkins).toHaveLength(0);
    h.advance(5_000);
    await h.snap(humans, bots);
    expect(h.checkins).toEqual([
      { interrupt: "low_hp", interrupt_context: "HP at 20%", character_guid: 5, level: 10, hp_pct: 20, mana_pct: 10 },
      { interrupt: "low_mana", interrupt_context: "mana at 12%", character_guid: 900, level: 10, hp_pct: 80, mana_pct: 12.7 },
    ]);
    h.advance(5_000);
    await h.snap(humans, bots); // not due
    expect(h.checkins).toHaveLength(2);
    // An event inside the cooldown is dropped; at 30 s it is allowed again.
    await h.send([{ kind: "player.level", player: player(5, { level: 11 }), old_level: 10, hp_pct: 100, mana_pct: 100 }]);
    expect(h.checkins).toHaveLength(2);
    h.advance(25_000);
    await h.snap(humans, bots);
    expect(h.checkins.slice(2).map((c) => [c.interrupt, c.character_guid])).toEqual([["low_hp", 5], ["low_mana", 900]]);
  });

  test("death, level and XP events (ALE 8, 13, 12)", async () => {
    process.env.AI_MMO_LEGACY_INTERRUPTS = "1";
    const h = harness();
    await h.hello();
    await h.send([{ kind: "player.killed_by_creature", player: player(1), creature: { guid: 77, name: "Hogger" }, hp_pct: 0, mana_pct: 40 }]);
    await h.send([{ kind: "player.killed_by_creature", player: player(2), hp_pct: 0 }]);
    await h.send([{ kind: "player.level", player: player(3, { level: 12 }), old_level: 11, hp_pct: 100, mana_pct: 100 }]);
    await h.send([{ kind: "player.give_xp", player: player(4), amount: 450, hp_pct: 70, mana_pct: 0 }]);
    expect(h.checkins).toEqual([
      { interrupt: "died", interrupt_context: "killed by Hogger", character_guid: 1, level: 10, hp_pct: 0, mana_pct: 40 },
      { interrupt: "died", interrupt_context: "killed by something", character_guid: 2, level: 10, hp_pct: 0 },
      { interrupt: "level_up", interrupt_context: "now level 12", character_guid: 3, level: 12, hp_pct: 100, mana_pct: 100 },
      { interrupt: "quest_done", interrupt_context: "quest #450", character_guid: 4, level: 10, hp_pct: 70 },
    ]);
  });

  test("idle on a core that keeps its Lua (the feature is not handed over)", async () => {
    process.env.AI_MMO_LEGACY_INTERRUPTS = "1";
    const h = harness();
    const features = ["presence", "world_events", "npc_chat", "trade", "chatter", "decide", "jobs", "economy"];
    const actions = await h.hello("acore", features);
    expect(actions.some((a) => a.kind === "interrupts.config")).toBe(false);
    await h.send([{ kind: "player.level", player: player(3, { level: 12 }), old_level: 11 }], "acore", features);
    h.advance(60_000);
    await h.snap([player(5, { hp_pct: 10 })], [], "acore", features);
    expect(h.checkins).toHaveLength(0);
  });
});

describe("zone assist (bot_zone_assist.lua)", () => {
  const human = (guid: number, f: Record<string, unknown> = {}) => player(guid, { level: 20, x: 0, y: 0, z: 0, ...f });

  test("GetDistance less both combat reaches, never negative", () => {
    expect(gameDistance({ guid: 1, level: 1, map: 0, x: 0, y: 0, z: 0 }, { guid: 2, level: 1, map: 0, x: 3, y: 4, z: 12 })).toBe(10);
    expect(gameDistance({ guid: 1, level: 1, map: 0, x: 0, y: 0, z: 0, combat_reach: 3 },
      { guid: 2, level: 1, map: 0, x: 1, y: 0, z: 0 })).toBe(0);
  });

  test("pull until 8 are near: within 5 levels, not already near, jittered +-15 yd, in world order", () => {
    const near = Array.from({ length: 5 }, (_, i) => player(100 + i, { level: 20, x: 50 }));
    const candidates = [
      player(200, { level: 26, map: 1 }),           // 6 levels apart
      player(201, { level: 15, map: 1 }),           // in band, other map
      player(202, { level: 25, x: 210 }),           // in band, 207 yd after reach
      player(203, { level: 20, x: 203 }),           // 200 yd after reach: already near
      player(204, { level: 21, map: 1 }),
      player(205, { level: 22, map: 1 }),           // shortfall already covered
    ];
    let r = 0;
    const seq = [0, 1, 0.25, 0.75, 0.5, 0.5];
    const out = planZoneAssist([human(1)], [...near, ...candidates], () => seq[r++ % seq.length]!);
    // Five at 47 yd plus bot 203 at exactly 200 yd are near: two short.
    expect(out).toEqual([
      { kind: "bot.teleport", bot: 201, near: 1, dx: -15, dy: 15 },
      { kind: "bot.teleport", bot: 202, near: 1, dx: -7.5, dy: 7.5 },
    ]);
  });

  test("nothing when 8 are near, or without humans or bots; each human is planned against the same positions", () => {
    const near = Array.from({ length: 8 }, (_, i) => player(100 + i, { level: 20 }));
    expect(planZoneAssist([human(1)], [...near, player(300, { level: 20, map: 1 })], () => 0.5)).toEqual([]);
    expect(planZoneAssist([], near, () => 0.5)).toEqual([]);
    expect(planZoneAssist([human(1)], [], () => 0.5)).toEqual([]);
    const far = [player(300, { level: 20, map: 1 })];
    expect(planZoneAssist([human(1), human(2, { map: 2 })], far, () => 0.5).map((a) => [a.bot, a.near])).toEqual([[300, 1], [300, 2]]);
  });

  test("off by default; when on, ticks 30 s after start and every 3 min, soul-mapped bots only", async () => {
    const h = harness({ mapped: (g) => (g === 300 || g === 301 ? 40 : null), random: () => 0.5 });
    await h.hello();
    h.advance(30_000);
    const bots = [bot(300, { level: 20, map: 1 }), bot(301, { level: 22, map: 1 }), bot(302, { level: 20, map: 1 })];
    expect(await h.snap([human(1)], bots)).toEqual([]);

    process.env.AI_MMO_LEGACY_PLAYERBOT_ZONE_ASSIST = "1";
    const h2 = harness({ mapped: (g) => (g === 300 || g === 301 ? 40 : null), random: () => 0.5 });
    await h2.hello();
    h2.advance(25_000);
    expect(await h2.snap([human(1)], bots)).toEqual([]);
    h2.advance(5_000);
    expect(await h2.snap([human(1)], bots)).toEqual([
      { kind: "bot.teleport", bot: 300, near: 1, dx: 0, dy: 0 },
      { kind: "bot.teleport", bot: 301, near: 1, dx: 0, dy: 0 },
    ]);
    h2.advance(5_000);
    expect(await h2.snap([human(1)], bots)).toEqual([]);
    h2.advance(145_000); // 180 s after start
    expect((await h2.snap([human(1)], bots)).map((a) => a.kind)).toEqual(["bot.teleport", "bot.teleport"]);
    // The engine's hello refresh (same boot) keeps the schedule.
    await h2.hello();
    h2.advance(5_000);
    expect(await h2.snap([human(1)], bots)).toEqual([]);
  });

  test("idle on a core that keeps its Lua", async () => {
    process.env.AI_MMO_LEGACY_PLAYERBOT_ZONE_ASSIST = "1";
    const h = harness({ mapped: () => 40 });
    const features = ["presence", "world_events", "npc_chat", "trade", "chatter", "decide", "jobs", "economy"];
    await h.hello("acore", features);
    h.advance(30_000);
    expect(await h.snap([human(1)], [bot(300, { level: 20, map: 1 })], "acore", features)).toEqual([]);
    expect(h.lookups).toHaveLength(0);
  });
});

describe("protocol", () => {
  test("bot.teleport offsets are bounded to the Lua's +-15 yd jitter", () => {
    expect(ActionBodySchema.safeParse({ kind: "bot.teleport", bot: 1, near: 2, dx: 15, dy: -15 }).success).toBe(true);
    expect(ActionBodySchema.safeParse({ kind: "bot.teleport", bot: 1, near: 2, dx: 15.1, dy: 0 }).success).toBe(false);
  });

  test("snapshot humans carry vitals and combat reach; player.give_xp parses", () => {
    const snap = AdapterEventSchema.parse({ kind: "world.snapshot", creatures: [],
      humans: [player(1, { hp_pct: 50, mana_pct: 0, combat_reach: 1.5 })], bots: [bot(2, { combat_reach: 1.5 })] });
    expect(snap.kind === "world.snapshot" && snap.humans[0]!.hp_pct).toBe(50);
    expect(AdapterEventSchema.safeParse({ kind: "player.give_xp", player: player(1), amount: 12, hp_pct: 1, mana_pct: 2 }).success).toBe(true);
  });
});
