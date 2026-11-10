import { afterEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import {
  commissionCost,
  copperToString,
  parseShopCommand,
  rotateOrientation,
} from "./controllers/economy.ts";
import { createAdapterRuntime } from "./controllers/index.ts";
import { featureRoutes } from "./feature-routes.ts";
import type { ActionBody } from "./protocol.ts";
import type { AdapterRuntime } from "./runtime.ts";

const original = { ...featureRoutes };
const originalFlag = process.env.AI_MMO_ECONOMY_ENABLED;
afterEach(() => {
  Object.assign(featureRoutes, original);
  if (originalFlag === undefined) delete process.env.AI_MMO_ECONOMY_ENABLED;
  else process.env.AI_MMO_ECONOMY_ENABLED = originalFlag;
});

type Calls = Array<{ method: string; path: string; body: Record<string, unknown> | null }>;

function economyStub(calls: Calls, replies: Record<string, (body: Record<string, unknown> | null) => [number, unknown]>) {
  const route = new Hono();
  route.all("/*", async (c) => {
    const body = c.req.method === "POST" ? ((await c.req.json()) as Record<string, unknown>) : null;
    const key = `${c.req.method} ${c.req.path}`;
    calls.push({ method: c.req.method, path: c.req.url.replace(/^https?:\/\/[^/]+/, ""), body });
    const reply = replies[key];
    if (!reply) return c.json({ error: "not stubbed" }, 404);
    const [status, json] = reply(body);
    return c.json(json as object, status as 200);
  });
  featureRoutes.economy = route;
  const quiet = new Hono();
  quiet.post("/*", (c) => c.json({}));
  featureRoutes.soulObserve = quiet;
}

const player = { guid: 7, name: "Blah", level: 20, map: 0, x: 100, y: 100, z: 50, o: 1 };

async function command(runtime: AdapterRuntime, text: string) {
  const res = await runtime.dispatch("acore", [{ kind: "player.command", player, text }]);
  return res.actions;
}

const messages = (actions: Array<{ action: ActionBody }>) =>
  actions.filter((a) => a.action.kind === "player.message").map((a) => (a.action as { text: string }).text);

describe("shop command parsing", () => {
  test("matches the Lua dispatcher", () => {
    expect(parseShopCommand(".shop")).toEqual({ kind: "help" });
    expect(parseShopCommand(".econ list properties")).toEqual({ kind: "list_properties" });
    expect(parseShopCommand(".shop buy property #5")).toEqual({ kind: "buy_property", id: 5 });
    expect(parseShopCommand("shop goto property 3")).toEqual({ kind: "goto_property", id: 3 });
    expect(parseShopCommand(".shop catalog decor")).toEqual({ kind: "catalog", category: "decor" });
    expect(parseShopCommand(".shop catalog")).toEqual({ kind: "catalog", category: "" });
    expect(parseShopCommand(".shop buy item #12")).toEqual({ kind: "buy_item", id: 12 });
    expect(parseShopCommand(".shop place #4")).toEqual({ kind: "place_item", id: 4 });
    expect(parseShopCommand(".shop rotate #4 Left")).toEqual({ kind: "rotate", id: 4, direction: "left" });
    expect(parseShopCommand(".shop commission a fine hat")).toEqual({ kind: "commission", request: "a fine hat" });
    expect(parseShopCommand(".gm on")).toBeNull();
  });

  test("helpers keep the Lua math", () => {
    expect(copperToString(123456)).toBe("12g 34s");
    expect(copperToString(250)).toBe("2s 50c");
    expect(copperToString(7)).toBe("7c");
    expect(commissionCost("a hat")).toBe(50_000);
    expect(commissionCost(Array.from({ length: 80 }, () => "w").join(" "))).toBe(80_000);
    expect(commissionCost(Array.from({ length: 900 }, () => "w").join(" "))).toBe(500_000);
    expect(rotateOrientation(0, "right")).toBeCloseTo(2 * Math.PI - Math.PI / 6);
    expect(rotateOrientation(0, "90")).toBeCloseTo(Math.PI / 2);
  });
});

describe("economy controller", () => {
  test("is off unless AI_MMO_ECONOMY_ENABLED=1", async () => {
    const calls: Calls = [];
    economyStub(calls, {});
    const runtime = createAdapterRuntime();
    expect(messages(await command(runtime, ".shop"))).toEqual(["[Shop] The player economy is turned off on this realm."]);
  });

  test("buying property debits first, records the sale, and refunds on failure", async () => {
    process.env.AI_MMO_ECONOMY_ENABLED = "1";
    const calls: Calls = [];
    let saleOk = true;
    economyStub(calls, {
      "GET /properties": () => [200, { properties: [{ id: 5, name: "Mill", kind: "farm", zone: "Elwynn", price_copper: 20_000 }] }],
      "POST /property/buy": () => (saleOk ? [200, { ok: true, property: { name: "Mill" } }] : [400, { error: "not for sale" }]),
    });
    const runtime = createAdapterRuntime();
    const [debit] = await command(runtime, ".shop buy property #5");
    expect(debit!.action).toEqual({ kind: "player.money", player: 7, delta_copper: -20_000 });
    expect(debit!.ack).toBe(true);

    const short = await runtime.dispatch("acore", [{ kind: "action.result", action_id: debit!.id, ok: false, error: "insufficient_funds", data: { coinage: 500 } }]);
    expect(messages(short.actions)).toEqual(["[Realtor] You don't have enough. Asking 2g 0s, you have 5s 0c."]);

    const [paid] = await command(runtime, ".shop buy property #5");
    const done = await runtime.dispatch("acore", [{ kind: "action.result", action_id: paid!.id, ok: true }]);
    expect(messages(done.actions)).toEqual(["[Realtor] Congratulations! 'Mill' is yours. Yield will be mailed each day."]);
    expect(calls.find((c) => c.path === "/property/buy")!.body).toEqual({ property_id: 5, player_guid: 7, player_name: "Blah" });

    saleOk = false;
    const [again] = await command(runtime, ".shop buy property #5");
    const failed = await runtime.dispatch("acore", [{ kind: "action.result", action_id: again!.id, ok: true }]);
    expect(failed.actions.map((a) => a.action)).toEqual([
      { kind: "player.money", player: 7, delta_copper: 20_000 },
      { kind: "player.message", player: 7, text: "[Realtor] Sale failed. Coin refunded." },
    ]);
  });

  test("placing an item on owned land spawns it and records the engine handle", async () => {
    process.env.AI_MMO_ECONOMY_ENABLED = "1";
    const calls: Calls = [];
    economyStub(calls, {
      "GET /owned": () => [200, { properties: [{ id: 2, map: 0, x: 110, y: 100, z: 50, name: "Lot", kind: "plot", zone: "Elwynn" }] }],
      "POST /object/place": () => [200, { ok: true, placement_id: 31, gobj_entry: 180_000, name: "Bench" }],
      "POST /object/record-guid": () => [200, { ok: true }],
    });
    const runtime = createAdapterRuntime();
    const [spawn] = await command(runtime, ".shop place item #4");
    expect(spawn!.action).toEqual({ kind: "world.spawn_object", near_player: 7, entry: 180_000, map: 0, x: 100, y: 100, z: 50, o: 1 });
    expect(calls.find((c) => c.path === "/object/place")!.body).toMatchObject({ catalog_id: 4, property_id: 2 });

    const done = await runtime.dispatch("acore", [{ kind: "action.result", action_id: spawn!.id, ok: true, data: { guid: 9001 } }]);
    expect(calls.find((c) => c.path === "/object/record-guid")!.body).toEqual({ placement_id: 31, gobj_db_guid: 9001 });
    expect(messages(done.actions)).toEqual(["[Foreman] Placed 'Bench' (#31). 'rotate #31 left/right', 'move #31', or 'pickup #31'."]);
  });

  test("placing away from owned land is refused", async () => {
    process.env.AI_MMO_ECONOMY_ENABLED = "1";
    economyStub([], { "GET /owned": () => [200, { properties: [{ id: 2, map: 0, x: 500, y: 500, z: 0 }] }] });
    const runtime = createAdapterRuntime();
    expect(messages(await command(runtime, ".shop place item #4"))).toEqual(["[Foreman] Stand within 25y of property you own to place items."]);
  });

  test("owed yield is mailed on login and acknowledged once sent", async () => {
    process.env.AI_MMO_ECONOMY_ENABLED = "1";
    const calls: Calls = [];
    economyStub(calls, {
      "GET /yield/pending": () => [200, { yields: [{ log_id: 1, property_name: "Mill", gold_earned: 300 }, { log_id: 2, property_name: "Inn", gold_earned: 200 }] }],
      "POST /yield/ack": () => [200, { ok: true }],
    });
    const runtime = createAdapterRuntime();
    await runtime.dispatch("acore", [{ kind: "player.login", player }]);
    await runtime.settle();
    const [mail] = runtime.drain("acore", 10);
    expect(mail!.action).toMatchObject({ kind: "player.mail", player: 7, subject: "Property Yield", copper: 500 });
    expect(calls.some((c) => c.path === "/yield/ack")).toBe(false);
    await runtime.dispatch("acore", [{ kind: "action.result", action_id: mail!.id, ok: true }]);
    expect(calls.find((c) => c.path === "/yield/ack")!.body).toEqual({ log_ids: [1, 2] });
  });
});
