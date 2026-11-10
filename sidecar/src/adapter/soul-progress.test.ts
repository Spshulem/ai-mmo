// Port of lua/tests/soul_progress_test.lua: measured goals, stall detection, fair
// bounded replan admission, and native quest-reward milestones.

import { afterEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { setPoolForTests } from "../db.ts";
import { createAdapterRuntime } from "./controllers/index.ts";
import { featureRoutes } from "./feature-routes.ts";
import { lifeEventStatus } from "./life-events.ts";
import type { AdapterRuntime } from "./runtime.ts";
import * as P from "./soul-progress.ts";

const original = { ...featureRoutes };
const originalAttending = P.progressHooks.attending;
afterEach(() => {
  setPoolForTests(null);
  Object.assign(featureRoutes, original);
  P.progressHooks.attending = originalAttending;
});

interface Fixture {
  level: number;
  xp: number;
  dead?: boolean;
  combat?: boolean;
  group?: boolean;
  queue?: boolean;
  instance?: boolean;
  attention?: boolean;
}

function botState(guid: number, f: Fixture) {
  return {
    guid, name: `Bot${guid}`, level: f.level, xp: f.xp, is_bot: true, map: 0, x: 0, y: 0, z: 0, generation: 1,
    hp_pct: f.dead ? 0 : 100, mana_pct: 100, in_combat: !!f.combat, in_group: !!f.group, in_lfg: false,
    in_instance: !!f.instance, in_dungeon: !!f.instance, in_bg_queue: !!f.queue, moving: true, role: "unknown",
  };
}

class World {
  readonly runtime: AdapterRuntime;
  readonly bots = new Map<number, Fixture>();
  constructor() {
    setPoolForTests({ async execute() { return [[], []]; } } as never);
    const population = new Hono();
    population.post("/*", (c) => c.json({ tier: "hot" }));
    featureRoutes.population = population;
    this.runtime = createAdapterRuntime({ clock: () => 1_000_000 });
    P.progressHooks.attending = (_ctx, guid) => !!this.bots.get(guid)?.attention;
  }
  get ctx() {
    return (this.runtime as unknown as { context(core: string, sink: null): never }).context("forever", null);
  }
  bot(guid: number, f: Partial<Fixture> = {}): Fixture {
    const b = { level: 10, xp: 0, ...f };
    this.bots.set(guid, b);
    return b;
  }
  async publish() {
    await this.runtime.dispatch("forever", [{ kind: "world.snapshot", humans: [],
      bots: [...this.bots].map(([g, f]) => botState(g, f)), creatures: [] }]);
  }
  async sample(guid: number, now: number) {
    await this.publish();
    return P.sample(this.ctx, guid, now);
  }
  async acknowledge(guid: number, kind: string, now: number) {
    await this.publish();
    P.acknowledge(this.ctx, guid, kind, now);
  }
  describe(guid: number) {
    return P.describe(this.ctx, guid);
  }
  async reward(guid: number, quest: number) {
    const b = this.bots.get(guid)!;
    await this.runtime.dispatch("forever", [{ kind: "player.quest_complete", quest_id: quest,
      player: { guid, name: `Bot${guid}`, level: b.level, is_bot: true, generation: 1 }, level: b.level, xp: b.xp }]);
  }
}

function quiet<T>(fn: () => T): T {
  const log = console.log;
  console.log = () => {};
  try { return fn(); } finally { console.log = log; }
}

describe("soul progress", () => {
  test("circling, truthful goals, completion, failure/backoff, protections and budget bounds", async () => {
    const lifeRoute = new Hono();
    lifeRoute.post("/events", (c) => c.json({ accepted: true }, 202));
    featureRoutes.continuousLife = lifeRoute;
    const lookup = new Hono();
    lookup.post("/lookup", (c) => c.json({ soul_id: 41 }));
    featureRoutes.playerbot = lookup;
    const w = new World();
    await w.runtime.dispatch("forever", [{ kind: "adapter.hello", adapter_version: 1, protocol: 2,
      boot_id: "11111111-1111-4111-8111-111111111111" }]);
    const p = w.bot(1);
    await w.publish();
    expect(w.describe(1)).toContain("no confirmed measurable goal");
    await quiet(() => w.acknowledge(1, "level_up", 0));
    expect(w.describe(1)).toContain("level 11");
    expect(w.describe(1)).toContain("0 XP");
    expect(await quiet(() => w.sample(1, 899))).toBeNull();
    expect(await quiet(() => w.sample(1, 901))).toBe(P.STALL_REASON); // circling must not defeat the progress timeout
    expect(P.taskOf(w.ctx, 1)!.state).toBe("replan_pending");
    expect(await w.sample(1, 1000)).toBeNull(); // no duplicate pending replans
    quiet(() => P.failed(w.ctx, 1));
    expect(w.describe(1)).toContain("replan failed");
    expect(await w.sample(1, 2000)).toBeNull(); // backoff survives failure
    expect(w.describe(1)).toContain("replan failed");
    p.xp = 50;
    await quiet(() => w.sample(1, 2001));
    expect(w.describe(1)).toContain("50 XP");
    expect(P.taskOf(w.ctx, 1)!.state).toBe("active");
    await quiet(async () => { await w.reward(1, 99); await w.reward(1, 99); });
    await quiet(() => w.sample(1, 2002));
    expect(w.describe(1)).toContain("1 quest completions"); // native completion callback deduplicated
    p.level = 11; p.xp = 0;
    await quiet(() => w.sample(1, 2003));
    expect(P.taskOf(w.ctx, 1)!.target).toBe(12);
    for (const flag of ["combat", "dead", "group", "queue", "instance", "attention"] as const) {
      const b = w.bot(2);
      b[flag] = true;
      await quiet(() => w.acknowledge(2, "level_up", 0));
      expect(await quiet(() => w.sample(2, 4000))).toBeNull(); // never replan over protected native activity
    }
    w.bot(3, { level: 80 });
    await quiet(() => w.acknowledge(3, "explore", 0));
    expect(await w.sample(3, 10000)).toBeNull();
    expect(w.describe(3)).toContain("no confirmed measurable goal");
    await w.runtime.dispatch("forever", [{ kind: "player.logout", player: { guid: 1, name: "Bot1", is_bot: true } }]);
    expect(P.taskOf(w.ctx, 1)).toBeUndefined();
    await w.runtime.settle();
    expect(lifeEventStatus(w.ctx).accepted).toBe(1); // one quest.completed life event
  });

  test("six replans an hour for a small cohort; a lost replan times out", async () => {
    const w = new World();
    for (let i = 10; i <= 16; i++) w.bot(i);
    await w.publish();
    for (let i = 10; i <= 16; i++) quiet(() => P.acknowledge(w.ctx, i, "level_up", 0));
    for (let i = 10; i <= 15; i++) expect(await quiet(() => w.sample(i, 10000 + i * 61))).toBe(P.STALL_REASON);
    expect(await quiet(() => w.sample(16, 11000))).toBeNull(); // six/hour global replan cap
    await quiet(() => w.sample(15, 11100));
    expect(P.taskOf(w.ctx, 15)!.state).toBe("replan_failed"); // lost callback must time out, not hang forever
  });

  test("fair recovery at 1000 bodies: FIFO, two in flight, expiry, progress and protections", async () => {
    const w = new World();
    for (let id = 1; id <= 1000; id++) w.bot(id);
    await w.publish();
    quiet(() => { for (let id = 1; id <= 1000; id++) P.acknowledge(w.ctx, id, "level_up", 0); });
    const s = (id: number, now: number) => quiet(() => P.sample(w.ctx, id, now));
    expect(P.progressMetrics(w.ctx, 901).hourly_limit).toBe(120);
    expect(s(1, 901)).toBe(P.STALL_REASON);
    expect(s(2, 902)).toBeNull();
    expect(s(3, 932)).toBeNull(); // a newer timer cannot overtake a queued bot
    expect(s(2, 932)).toBe(P.STALL_REASON);
    expect(s(3, 963)).toBeNull(); // two in-flight requests cap
    quiet(() => P.failed(w.ctx, 1));
    expect(s(3, 964)).toBe(P.STALL_REASON);
    expect(s(4, 965)).toBeNull();
    w.bots.get(4)!.combat = true;
    await w.publish();
    expect(s(4, 966)).toBeNull(); // a protected actor releases its queue position
    quiet(() => P.failed(w.ctx, 2));
    expect(s(5, 995)).toBe(P.STALL_REASON);
    expect(s(6, 996)).toBeNull();
    await w.runtime.dispatch("forever", [{ kind: "player.logout", player: { guid: 6, name: "Bot6", is_bot: true } }]);
    quiet(() => P.failed(w.ctx, 3));
    expect(s(7, 1026)).toBe(P.STALL_REASON); // a logout cannot block the queue
    expect(s(8, 1027)).toBeNull();
    w.bots.get(8)!.xp = 1;
    await w.publish();
    s(8, 1028); // actual progress removes obsolete work
    expect(s(9, 1029)).toBeNull();
    expect(s(10, 1210)).toBe(P.STALL_REASON); // a stale head expires and timed-out work releases concurrency
    const metrics = P.progressMetrics(w.ctx, 1250);
    expect(metrics.pending).toBeLessThanOrEqual(2);
  });
});

describe("soul progress wiring", () => {
  test("chat families read describe() only where soul_progress is handed to the sidecar", async () => {
    const { activityDescriber } = await import("./soul-activity.ts");
    const w = new World();
    w.bot(7);
    await w.runtime.dispatch("forever", [{ kind: "world.snapshot", humans: [],
      bots: [botState(7, { level: 10, xp: 0 })], creatures: [] }], ["soul_progress", "bot_chat"]);
    const ref = { guid: 7, name: "Bot7", level: 10, is_bot: true, generation: 1 };
    const owned = activityDescriber(w.ctx);
    expect(owned).not.toBeNull();
    expect(await owned!(w.ctx, ref as never)).toBe(P.describe(w.ctx, 7));
    await w.runtime.dispatch("forever", [], ["bot_chat"]);
    expect(activityDescriber(w.ctx)).toBeNull(); // 3.3.5 fallback: observable state only
  });

  test("a bot attending a human in chat is protected (chat_runtime.attending)", async () => {
    const { attend } = await import("./chat-runtime.ts");
    const w = new World();
    P.progressHooks.attending = originalAttending;
    expect(P.progressHooks.attending(w.ctx, 9)).toBe(false);
    attend(w.ctx, 9, 60);
    expect(P.progressHooks.attending(w.ctx, 9)).toBe(true);
  });
});
