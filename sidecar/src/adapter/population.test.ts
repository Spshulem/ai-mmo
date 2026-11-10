// The live living_population.lua deltas: first pass at 5 s, a 32-body scan cap with
// lookups costing dispatch budget, a login report with no humans considered, and
// coalescing a changed report behind one in flight.

import { afterEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { setPoolForTests } from "../db.ts";
import { createAdapterRuntime } from "./controllers/index.ts";
import { featureRoutes } from "./feature-routes.ts";

const original = { ...featureRoutes };
afterEach(() => {
  setPoolForTests(null);
  Object.assign(featureRoutes, original);
});

const bot = (guid: number, f: Record<string, unknown> = {}) => ({ guid, name: `B${guid}`, level: 10, is_bot: true, map: 0, x: 0, y: 0, z: 0,
  hp_pct: 100, mana_pct: 100, in_combat: false, in_group: false, in_lfg: false, in_instance: false, in_dungeon: false, moving: false,
  role: "unknown", ...f });
const human = { guid: 7, name: "H", level: 10, map: 0, x: 10, y: 0, z: 0 };

function harness(mapped: (guid: number) => number | null, hold?: Promise<void>) {
  let t = 1_000_000;
  const admissions: Array<Record<string, any>> = [];
  const lookups: number[] = [];
  const population = new Hono();
  population.post("/admission", async (c) => {
    admissions.push(await c.req.json());
    if (hold) await hold;
    return c.json({ tier: "hot" });
  });
  population.post("/reconcile", (c) => c.json({}));
  featureRoutes.population = population;
  const playerbot = new Hono();
  playerbot.post("/lookup", async (c) => {
    const g = Number((await c.req.json()).character_guid);
    lookups.push(g);
    return c.json({ soul_id: mapped(g) });
  });
  featureRoutes.playerbot = playerbot;
  setPoolForTests({ async execute() { return [[], []]; } } as never);
  const runtime = createAdapterRuntime({ clock: () => t });
  const snap = async (bots: object[], humans: object[] = [human]) => {
    await runtime.dispatch("acore", [{ kind: "world.snapshot", humans, bots, creatures: [] }], ["population"]);
    await runtime.settle();
  };
  return { runtime, admissions, lookups, snap, advance: (ms: number) => { t += ms; } };
}

describe("living population admission", () => {
  test("first pass after 5 s; at most 32 bodies examined; a lookup costs the same budget as a report", async () => {
    const h = harness(() => null);
    const bots = Array.from({ length: 100 }, (_, i) => bot(1000 + i));
    await h.snap(bots);
    expect(h.lookups).toHaveLength(0);
    h.advance(5_000);
    await h.snap(bots);
    expect(h.lookups).toHaveLength(4); // four unmapped lookups spend the pass's four dispatches
    h.advance(10_000);
    await h.snap(bots);
    expect(h.lookups.slice(4)).toEqual([1004, 1005, 1006, 1007]); // the cursor advances by what was examined
  });

  test("a bot reports 3 s (+ guid stagger) after login without humans; logout reports all-false", async () => {
    const h = harness(() => 40);
    await h.runtime.dispatch("acore", [{ kind: "player.login", player: bot(900) }], ["population"]);
    h.advance(2_999);
    await h.snap([bot(900)]);
    expect(h.admissions).toHaveLength(0);
    h.advance(1);
    await h.snap([bot(900)]); // a human stands 10 yd away, but the login report does not consider humans
    expect(h.admissions[0]).toEqual({ soul_id: 40, signals: { nearHuman: false, inCombat: false, inGroup: false, inLfg: false,
      inInstance: false, scheduledNow: true } });
    await h.runtime.dispatch("acore", [{ kind: "player.logout", player: bot(900) }], ["population"]);
    await h.runtime.settle();
    expect(h.admissions.at(-1)!.signals.scheduledNow).toBe(false);
  });

  test("a battleground is not a dungeon instance", async () => {
    const h = harness(() => 40);
    h.advance(5_000);
    await h.snap([bot(900, { in_instance: true, in_dungeon: false })]);
    h.advance(10_000);
    await h.snap([bot(900, { in_instance: true, in_dungeon: false })]);
    expect(h.admissions[0]!.signals.inInstance).toBe(false);
  });
});
