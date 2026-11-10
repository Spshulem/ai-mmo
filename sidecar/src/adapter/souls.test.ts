import { afterEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { createAdapterRuntime } from "./controllers/index.ts";
import { executeIntent } from "./controllers/decide.ts";
import { animPoolFor, linePoolFor } from "./controllers/jobs.ts";
import { parseTradeMessage, soulActionToEngine } from "./controllers/npc-chat.ts";
import { featureRoutes } from "./feature-routes.ts";
import type { ActionBody } from "./protocol.ts";
import type { AdapterContext, AdapterRuntime } from "./runtime.ts";

const original = { ...featureRoutes };
afterEach(() => Object.assign(featureRoutes, original));

type Calls = Array<{ route: string; body: Record<string, unknown> }>;

function stub(name: keyof typeof featureRoutes, calls: Calls, reply: (body: Record<string, unknown>) => unknown, status = 200) {
  const route = new Hono();
  route.post("/", async (c) => {
    const body = (await c.req.json()) as Record<string, unknown>;
    calls.push({ route: name, body });
    return c.json(reply(body) as object, status as 200);
  });
  featureRoutes[name] = route;
}

function clock(start = 1_000_000) {
  let t = start;
  return { now: () => t, advance: (ms: number) => { t += ms; } };
}

/** Deterministic sequence for ctx.random(). */
function sequence(...values: number[]) {
  let i = 0;
  return () => values[i++ % values.length]!;
}

const human = { guid: 7, name: "Blah", level: 20, map: 0, x: 100, y: 100, z: 50 };
const elsa = { guid: 5400001, name: "Elsa", subname: "Egg-seller", map: 0, x: 110, y: 100, z: 50, home_x: 110, home_y: 100, home_z: 50 };
const tom = { guid: 5400002, name: "Tom", subname: "Blacksmith", map: 0, x: 120, y: 100, z: 50, home_x: 120, home_y: 100, home_z: 50 };

async function seed(runtime: AdapterRuntime, creatures = [elsa, tom]) {
  const res = await runtime.dispatch("acore", [{ kind: "world.snapshot", humans: [human], bots: [], creatures }]);
  return res.actions.map((q) => q.action);
}

function polled(runtime: AdapterRuntime, core: "acore" | "forever" = "acore") {
  return runtime.drain(core, 64).map((q) => ({ ...q.action, ...(q.delay_ms ? { delay_ms: q.delay_ms } : {}) }));
}

describe("npc chat and trade", () => {
  test("parses trade messages like the Lua parser did", () => {
    expect(parseTradeMessage("buy fresh eggs for 5s")).toEqual({ direction: "buy_from_soul", item: "fresh eggs", copper: 500 });
    expect(parseTradeMessage("  SELL a sword for 2g ")).toEqual({ direction: "sell_to_soul", item: "a sword", copper: 20_000 });
    expect(parseTradeMessage("sell bread for 30")).toEqual({ direction: "sell_to_soul", item: "bread", copper: 30 });
    expect(parseTradeMessage("buying stuff")).toBeNull();
  });

  test("maps soul actions to engine actions", () => {
    expect(soulActionToEngine(1, "follow", 7)).toEqual([
      { kind: "unit.move", unit: { type: "creature", guid: 1 }, mode: "follow", target: { type: "player", guid: 7 }, dist: 3, angle: 0 },
    ]);
    expect(soulActionToEngine(1, "sit", 7).map((a) => a.kind)).toEqual(["unit.stand", "unit.move"]);
    expect(soulActionToEngine(1, "bow", 7)).toEqual([{ kind: "unit.emote", unit: { type: "creature", guid: 1 }, emote_id: 4 }]);
    expect(soulActionToEngine(1, "none", 7)).toEqual([]);
  });

  test("/say near a soul talks to the nearest one, then cools down for 5 s", async () => {
    const calls: Calls = [];
    stub("npcTalk", calls, () => ({ say: "Fresh eggs, love?", action: "bow" }));
    const c = clock();
    const runtime = createAdapterRuntime({ clock: c.now });
    await seed(runtime);
    await runtime.dispatch("acore", [{ kind: "player.chat", player: human, channel: "say", text: "hello there" }]);
    await runtime.settle();
    expect(calls).toEqual([{ route: "npcTalk", body: { creature_guid: 5400001, player_guid: 7, player_name: "Blah", player_message: "hello there" } }]);
    expect(polled(runtime)).toEqual([
      { kind: "unit.say", unit: { type: "creature", guid: 5400001 }, text: "Fresh eggs, love?" },
      { kind: "unit.emote", unit: { type: "creature", guid: 5400001 }, emote_id: 4 },
    ]);

    await runtime.dispatch("acore", [{ kind: "player.chat", player: human, channel: "say", text: "again" }]);
    await runtime.settle();
    expect(calls).toHaveLength(1);
    c.advance(5_001);
    await runtime.dispatch("acore", [{ kind: "player.chat", player: human, channel: "say", text: "again" }]);
    await runtime.settle();
    expect(calls).toHaveLength(2);
  });

  test("a trade message trades instead of talking, and closes with a system line", async () => {
    const calls: Calls = [];
    stub("npcTalk", calls, () => ({ say: "unused" }));
    stub("npcTrade", calls, () => ({ say: "Deal.", applied: true }));
    const runtime = createAdapterRuntime();
    await seed(runtime);
    await runtime.dispatch("acore", [{ kind: "player.chat", player: human, channel: "say", text: "buy eggs for 5s" }]);
    await runtime.settle();
    expect(calls.map((c) => c.route)).toEqual(["npcTrade"]);
    expect(calls[0]!.body).toMatchObject({ creature_guid: 5400001, item_description: "eggs", gold_offered_copper: 500, direction: "buy_from_soul" });
    expect(polled(runtime)).toEqual([
      { kind: "unit.say", unit: { type: "creature", guid: 5400001 }, text: "Deal." },
      { kind: "player.message", player: 7, text: "[trade closed with Elsa]" },
    ]);
  });

  test("trade with nobody nearby answers immediately", async () => {
    const runtime = createAdapterRuntime();
    await seed(runtime, []);
    const res = await runtime.dispatch("acore", [{ kind: "player.chat", player: human, channel: "say", text: "sell bread for 3" }]);
    expect(res.actions.map((a) => a.action)).toEqual([{ kind: "player.message", player: 7, text: "No one nearby to trade with." }]);
  });
});

describe("ambient chatter", () => {
  test("plays a two-soul exchange with timed turns after the first tick", async () => {
    const calls: Calls = [];
    stub("soulInteraction", calls, () => ({
      soul_a: { id: 11 },
      soul_b: { id: 12 },
      lines: [{ soul_id: 11, text: "Morning." }, { soul_id: 12, text: "Is it?" }, { soul_id: 11, text: "Aye." }],
    }));
    const c = clock();
    // 0.1: player roll passes; 0.0 / 0.0: pick souls 0 then 1; 0.0 jitter.
    const runtime = createAdapterRuntime({ clock: c.now, random: sequence(0.1, 0, 0, 0) });
    await seed(runtime);
    await runtime.settle();
    expect(calls).toHaveLength(0);
    c.advance(15_000);
    await seed(runtime);
    await runtime.settle();
    expect(calls[0]!.body).toEqual({ soul_a_creature_guid: 5400001, soul_b_creature_guid: 5400002 });
    expect(polled(runtime).filter((a) => a.kind === "unit.say")).toEqual([
      { kind: "unit.say", unit: { type: "creature", guid: 5400001 }, text: "Morning." },
      { kind: "unit.say", unit: { type: "creature", guid: 5400002 }, text: "Is it?", delay_ms: 3500 },
      { kind: "unit.say", unit: { type: "creature", guid: 5400001 }, text: "Aye.", delay_ms: 7000 },
    ]);
  });
});

describe("soul decisions", () => {
  function runIntent(decision: Record<string, unknown>, random = sequence(0)) {
    const runtime = createAdapterRuntime({ random });
    const actions: ActionBody[] = [];
    const ctx: AdapterContext = {
      core: "acore" as const,
      emit: (a: ActionBody) => { actions.push(a); return "id"; },
      background: () => undefined,
      state: <T>(key: string, init: () => T) => {
        const store = ((runtime as unknown as { __s?: Map<string, unknown> }).__s ??= new Map());
        if (!store.has(key)) store.set(key, init());
        return store.get(key) as T;
      },
      now: () => 1_000_000,
      random,
      sleep: async () => undefined,
      has: () => true,
      queued: () => ctx,
    };
    executeIntent(ctx, elsa as never, decision, [human as never], [tom as never]);
    return actions;
  }

  test("return_home clears wander, walks home, and restores wander later", () => {
    expect(runIntent({ intent: "return_home" }).map((a) => a.kind)).toEqual(["unit.wander", "unit.stand", "unit.move", "unit.wander"]);
  });

  test("go_to_work walks to the target and announces it", () => {
    const actions = runIntent({ intent: "go_to_work", target_x: 1, target_y: 2, target_z: 3 });
    expect(actions).toContainEqual({ kind: "unit.move", unit: { type: "creature", guid: 5400001 }, mode: "point", x: 1, y: 2, z: 3 });
    expect(actions).toContainEqual({ kind: "unit.say", unit: { type: "creature", guid: 5400001 }, text: "*off to work*" });
  });

  test("walk_to_soul follows the target soul; unknown targets do nothing", () => {
    expect(runIntent({ intent: "walk_to_soul", target_creature_guid: 5400002 })).toContainEqual({
      kind: "unit.move", unit: { type: "creature", guid: 5400001 }, mode: "follow", target: { type: "creature", guid: 5400002 }, dist: 2.5, angle: 0,
    });
    expect(runIntent({ intent: "walk_to_soul", target_creature_guid: 1 })).toEqual([]);
  });

  test("the decide tick asks the closest souls, at most once per 20 s each", async () => {
    const calls: Calls = [];
    stub("soulDecide", calls, () => ({ intent: "rest" }));
    const c = clock();
    const runtime = createAdapterRuntime({ clock: c.now, random: sequence(0.99) });
    await seed(runtime);
    c.advance(10_000);
    await seed(runtime);
    await runtime.settle();
    expect(calls.map((x) => x.body.creature_guid)).toEqual([5400001, 5400002]);
    expect(calls[0]!.body).toMatchObject({ players: [{ player_guid: 7, name: "Blah", distance: 10 }], current_x: 110 });
    expect(polled(runtime).filter((a) => a.kind === "unit.stand")).toHaveLength(2);

    c.advance(15_000);
    await seed(runtime);
    await runtime.settle();
    expect(calls).toHaveLength(2);
    c.advance(15_000);
    await seed(runtime);
    await runtime.settle();
    expect(calls).toHaveLength(4);
  });
});

describe("job emotes", () => {
  test("pools match the Lua keyword table and distance from home", () => {
    expect(linePoolFor("Egg-seller")[0]).toBe("counts the eggs in her basket again");
    expect(linePoolFor("")[0]).toBe("shakes their head at something only they can see");
    expect(animPoolFor({ ...elsa, x: 200 } as never)).toContain(71);
    expect(animPoolFor(elsa as never)).toContain(131);
  });

  test("visible souls gesture, then speak a model-written line once fetched", async () => {
    const calls: Calls = [];
    stub("soulEmotes", calls, () => ({ emotes: ["sorts eggs by size"] }));
    const c = clock();
    const runtime = createAdapterRuntime({ clock: c.now, random: sequence(0) });
    expect(await seed(runtime, [elsa])).toEqual([]);
    c.advance(5_000);
    expect((await seed(runtime, [elsa])).map((a) => a.kind)).toEqual(["unit.emote"]);
    c.advance(10_000);
    const first = await seed(runtime, [elsa]);
    await runtime.settle();
    expect(calls).toHaveLength(1);
    expect(first.filter((a) => a.kind === "unit.say")).toEqual([
      { kind: "unit.say", unit: { type: "creature", guid: 5400001 }, text: "*counts the eggs in her basket again*" },
    ]);
    c.advance(90_000);
    expect((await seed(runtime, [elsa])).filter((a) => a.kind === "unit.say")).toEqual([
      { kind: "unit.say", unit: { type: "creature", guid: 5400001 }, text: "*sorts eggs by size*" },
    ]);
  });
});
