import { afterEach, describe, expect, test } from "bun:test";
import type mysql from "mysql2/promise";
import { setPoolForTests } from "../db.ts";
import { onlinePlayers } from "../routes/world-presence.ts";
import { Hono } from "hono";
import { createAdapterRuntime } from "./controllers/index.ts";
import { featureRoutes } from "./feature-routes.ts";
import { createAdapterRoute } from "./route.ts";
import { AdapterRuntime } from "./runtime.ts";

interface CapturedQuery {
  sql: string;
  params: unknown[];
}

function installMockPool(responder: (sql: string, params: unknown[]) => unknown = () => []): CapturedQuery[] {
  const queries: CapturedQuery[] = [];
  const fake = {
    async execute(sql: string, params: unknown[] = []) {
      queries.push({ sql, params });
      return [responder(sql, params), []];
    },
    async query(sql: string, params: unknown[] = []) {
      queries.push({ sql, params });
      return [responder(sql, params), []];
    },
  } as unknown as mysql.Pool;
  setPoolForTests(fake);
  return queries;
}

const originalRoutes = { ...featureRoutes };
afterEach(() => {
  setPoolForTests(null);
  Object.assign(featureRoutes, originalRoutes);
});

const human = { guid: 7, name: "Blah", level: 20, map: 0, zone: 12, x: 100, y: 100, z: 50 };
const bot = { ...human, guid: 900, name: "Kaelen", is_bot: true };

function clock(start = 1_000_000) {
  let t = start;
  return { now: () => t, advance: (ms: number) => { t += ms; } };
}

describe("adapter runtime", () => {
  test("adapter.hello returns adapter.config with soul creature guids", async () => {
    installMockPool((sql) => (sql.includes("creature_guid FROM soul") ? [{ creature_guid: 5400001 }, { creature_guid: 5400002 }] : []));
    const runtime = createAdapterRuntime();
    const res = await runtime.dispatch("acore", [{ kind: "adapter.hello", adapter_version: 1, features: ["observe"] }]);
    expect(res.accepted).toBe(1);
    expect(res.actions).toHaveLength(1);
    expect(res.actions[0]!.action).toEqual({
      kind: "adapter.config",
      soul_creature_guids: [5400001, 5400002],
      poll_ms: 500,
      snapshot_ms: 5000,
      cohort_guids: [],
    });
  });

  test("invalid events are counted, not fatal", async () => {
    installMockPool();
    const runtime = createAdapterRuntime();
    const res = await runtime.dispatch("acore", [{ kind: "nope" }, { kind: "player.login", player: human }]);
    expect(res).toMatchObject({ accepted: 1, rejected: 1 });
  });

  test("human login/logout drives the presence counter; bots do not", async () => {
    installMockPool();
    const runtime = createAdapterRuntime();
    const before = onlinePlayers();
    await runtime.dispatch("forever", [{ kind: "player.login", player: human }, { kind: "player.login", player: bot }]);
    expect(onlinePlayers()).toBe(before + 1);
    await runtime.dispatch("forever", [{ kind: "player.logout", player: human }]);
    expect(onlinePlayers()).toBe(before);
  });

  test("elite kills and tenth levels become world events", async () => {
    const queries = installMockPool((sql) => (sql.trimStart().startsWith("INSERT") ? { insertId: 1 } : []));
    const runtime = createAdapterRuntime();
    await runtime.dispatch("acore", [
      { kind: "player.kill_creature", player: human, creature: { guid: 55, name: "Hogger", level: 11 }, rank: 1 },
      { kind: "player.kill_creature", player: human, creature: { guid: 56, name: "Wolf" }, rank: 0 },
      { kind: "player.level", player: { ...human, level: 30 }, old_level: 29 },
      { kind: "player.level", player: { ...human, level: 31 }, old_level: 30 },
    ]);
    const inserts = queries.filter((q) => q.sql.includes("INSERT INTO world_event"));
    expect(inserts.map((q) => q.params)).toEqual([
      ["elite_kill", "Blah slew Hogger (level 20)"],
      ["milestone", "Blah reached level 30"],
    ]);
  });

  test("observe emotes nearby soul creatures, records the observation, and throttles per kind", async () => {
    const observed: unknown[] = [];
    const observeRoute = new Hono();
    observeRoute.post("/", async (c) => {
      observed.push(await c.req.json());
      return c.json({ observers_notified: 1 });
    });
    featureRoutes.soulObserve = observeRoute;
    const c = clock();
    const runtime = createAdapterRuntime({ clock: c.now });
    await runtime.dispatch("acore", [{
      kind: "world.snapshot",
      humans: [human],
      bots: [],
      creatures: [
        { guid: 5400001, map: 0, x: 110, y: 100, z: 50 },
        { guid: 5400002, map: 0, x: 300, y: 300, z: 50 },
        { guid: 5400003, map: 1, x: 100, y: 100, z: 50 },
      ],
    }]);
    const first = await runtime.dispatch("acore", [
      { kind: "player.kill_creature", player: human, creature: { guid: 77, name: "Kobold", level: 5 } },
    ]);
    expect(first.actions.map((a) => a.action)).toEqual([
      { kind: "unit.emote", unit: { type: "creature", guid: 5400001 }, emote_id: 11 },
    ]);
    expect(observed).toEqual([{
      player_guid: 7, player_name: "Blah", map: 0, x: 100, y: 100,
      event_kind: "combat", observation: "killed Kobold (level 5) in combat nearby",
    }]);

    const repeat = await runtime.dispatch("acore", [
      { kind: "player.kill_creature", player: human, creature: { guid: 78, name: "Kobold" } },
    ]);
    expect(repeat.actions).toHaveLength(0);

    c.advance(10_001);
    const later = await runtime.dispatch("acore", [
      { kind: "player.kill_creature", player: human, creature: { guid: 79, name: "Kobold" } },
    ]);
    expect(later.actions).toHaveLength(1);
  });

  test("bots are not observed", async () => {
    let calls = 0;
    const observeRoute = new Hono();
    observeRoute.post("/", (c) => {
      calls += 1;
      return c.json({ observers_notified: 0 });
    });
    featureRoutes.soulObserve = observeRoute;
    installMockPool();
    const runtime = createAdapterRuntime();
    await runtime.dispatch("acore", [{ kind: "player.level", player: { ...bot, level: 12 }, old_level: 11 }]);
    expect(calls).toBe(0);
  });
});

describe("feature ownership", () => {
  test("controllers run only for features the core reports", async () => {
    const queries = installMockPool((sql) => (sql.trimStart().startsWith("INSERT") ? { insertId: 1 } : []));
    const runtime = createAdapterRuntime();
    const level = { kind: "player.level", player: { ...human, level: 30 }, old_level: 29 };
    await runtime.dispatch("acore", [level], ["observe"]);
    expect(queries.some((q) => q.sql.includes("INSERT INTO world_event"))).toBe(false);
    await runtime.dispatch("acore", [level], ["world_events"]);
    expect(queries.filter((q) => q.sql.includes("INSERT INTO world_event"))).toHaveLength(1);
    await runtime.dispatch("forever", [level]);
    expect(queries.filter((q) => q.sql.includes("INSERT INTO world_event"))).toHaveLength(2);
  });
});

describe("action queue", () => {
  test("background actions are polled, expire, and acks resolve once", async () => {
    const c = clock();
    const runtime = new AdapterRuntime({ clock: c.now });
    const results: unknown[] = [];
    runtime.register({
      name: "probe",
      kinds: ["player.login"],
      handle(ctx) {
        ctx.background("slow", async (bg) => {
          bg.emit({ kind: "player.message", player: 7, text: "hello" }, { onResult: (r) => { results.push(r); } });
          bg.emit({ kind: "player.message", player: 7, text: "stale" }, { ttl_ms: 1_000 });
        });
      },
    });
    const res = await runtime.dispatch("acore", [{ kind: "player.login", player: human }]);
    expect(res.actions).toHaveLength(0);
    await runtime.settle();
    c.advance(5_000);
    const polled = runtime.drain("acore", 10);
    expect(polled.map((q) => q.action)).toEqual([{ kind: "player.message", player: 7, text: "hello" }]);
    expect(polled[0]!.ack).toBe(true);
    expect(runtime.drain("forever", 10)).toHaveLength(0);

    await runtime.dispatch("acore", [{ kind: "action.result", action_id: polled[0]!.id, ok: true }]);
    await runtime.dispatch("acore", [{ kind: "action.result", action_id: polled[0]!.id, ok: false }]);
    expect(results).toEqual([{ ok: true, error: undefined, data: undefined }]);
  });

  test("acks from the other core are ignored", async () => {
    const runtime = new AdapterRuntime();
    let calls = 0;
    runtime.register({
      name: "probe",
      kinds: ["player.login"],
      handle(ctx) {
        ctx.emit({ kind: "player.message", player: 7, text: "x" }, { onResult: () => { calls += 1; } });
      },
    });
    const res = await runtime.dispatch("acore", [{ kind: "player.login", player: human }]);
    await runtime.dispatch("forever", [{ kind: "action.result", action_id: res.actions[0]!.id, ok: true }]);
    expect(calls).toBe(0);
  });
});

describe("/adapter/v1 route", () => {
  test("events answer with flattened wire actions and poll drains the queue", async () => {
    installMockPool(() => [{ creature_guid: 5400001 }]);
    const route = createAdapterRoute(createAdapterRuntime());
    const res = await route.request("/events", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ core: "forever", events: [{ kind: "adapter.hello", adapter_version: 1 }] }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { accepted: number; actions: Array<Record<string, unknown>> };
    expect(body.accepted).toBe(1);
    expect(body.actions[0]).toMatchObject({ kind: "adapter.config", soul_creature_guids: [5400001] });
    expect(typeof body.actions[0]!.id).toBe("string");

    const poll = await route.request("/poll", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ core: "forever" }),
    });
    expect(await poll.json()).toEqual({ actions: [] });
  });

  test("rejects unknown cores and oversized batches", async () => {
    const route = createAdapterRoute(new AdapterRuntime());
    const bad = await route.request("/events", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ core: "mangos", events: [{}] }),
    });
    expect(bad.status).toBe(400);
    const big = await route.request("/events", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ core: "acore", events: Array.from({ length: 33 }, () => ({})) }),
    });
    expect(big.status).toBe(400);
  });
});
