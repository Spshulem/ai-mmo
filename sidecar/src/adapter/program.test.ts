// Port of lua/tests/playerbot_program_test.lua and living_world_test.lua decision
// assertions: verified application grounds the goal, relogin fencing, the
// progress_stalled replan and its freshness, and the login reapply switch.

import { afterEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { setPoolForTests } from "../db.ts";
import { createAdapterRuntime } from "./controllers/index.ts";
import { reapplyOnLogin } from "./controllers/program.ts";
import { featureRoutes } from "./feature-routes.ts";
import type { AdapterRuntime } from "./runtime.ts";
import * as P from "./soul-progress.ts";

const original = { ...featureRoutes };
const originalEnv = { ...process.env };
afterEach(() => {
  setPoolForTests(null);
  Object.assign(featureRoutes, original);
  for (const k of ["AI_MMO_PLAYERBOT_PROGRAM_REAPPLY_ON_LOGIN", "AI_MMO_CORE_DIALECT"]) {
    if (originalEnv[k] === undefined) delete process.env[k];
    else process.env[k] = originalEnv[k];
  }
});

type Calls = Array<{ path: string; body: Record<string, any> }>;

function stub(name: keyof typeof featureRoutes, calls: Calls, replies: Record<string, (b: Record<string, any>) => unknown>) {
  const route = new Hono();
  route.post("/*", async (c) => {
    const body = await c.req.json();
    calls.push({ path: c.req.path, body });
    const r = replies[c.req.path];
    return r ? c.json(r(body) as object) : c.json({ error: "not stubbed" }, 404);
  });
  featureRoutes[name] = route;
}

const bot = { guid: 900, name: "Kaelen", level: 20, is_bot: true, map: 0, x: 1, y: 1, z: 1, generation: 1 };
const botState = (f: Record<string, unknown> = {}) => ({ ...bot, xp: 5, hp_pct: 100, mana_pct: 100, in_combat: false, in_group: false,
  in_lfg: false, in_instance: false, in_dungeon: false, in_bg_queue: false, moving: false, role: "unknown", ...f });

function harness(state: () => { non_combat_state: string; combat_state: string }) {
  let t = 1_000_000;
  const calls: Calls = [];
  stub("playerbot", calls, { "/lookup": () => ({ soul_id: 40 }), "/strategy-state": () => state() });
  stub("population", calls, { "/admission": () => ({}), "/reconcile": () => ({}) });
  setPoolForTests({ async execute() { return [[], []]; } } as never);
  const runtime = createAdapterRuntime({ clock: () => t, sleep: async (ms) => { t += ms; } });
  return {
    runtime, calls,
    advance: (ms: number) => { t += ms; },
    now: () => t,
    ctx: () => (runtime as unknown as { context(core: string, sink: null): never }).context("acore", null),
    snapshot: async (f: Record<string, unknown> = {}) => {
      await runtime.dispatch("acore", [{ kind: "world.snapshot", humans: [], bots: [botState(f)], creatures: [] }]);
      await runtime.settle();
    },
  };
}

const strategies = (r: AdapterRuntime) => r.drain("acore", 64).map((q) => q.action).filter((a) => a.kind === "bot.strategy");

describe("soul program application", () => {
  test("a verified application acknowledges the objective; dispatch alone does not", async () => {
    const h = harness(() => ({ non_combat_state: "", combat_state: "" }));
    stub("soulProgram", h.calls, { "/current": () => ({ status: "ready", compiled_at: "v1", objective_kind: "level_up",
      strategy_plan: { non_combat_command: "nc +travel,+quest", combat_command: "co +flee" } }) });
    await h.runtime.dispatch("acore", [{ kind: "player.login", player: bot }]);
    h.advance(5_000);
    let seen = 0;
    const r = h.runtime;
    // Each verification read after a command reports it applied.
    stub("playerbot", h.calls, { "/lookup": () => ({ soul_id: 40 }), "/strategy-state": () => {
      seen += 1;
      return seen === 1 ? { non_combat_state: "", combat_state: "" } : seen === 2 ? { non_combat_state: "travel", combat_state: "" }
        : seen === 3 ? { non_combat_state: "travel,quest", combat_state: "" } : { non_combat_state: "travel,quest", combat_state: "flee" };
    } });
    await h.snapshot();
    expect(strategies(r).map((a) => (a as any).acore_commands[0])).toEqual(["nc +travel", "nc +quest", "co +flee"]);
    expect(P.taskOf(h.ctx(), 900)?.target).toBe(21); // verified native strategies ground the goal
  });

  test("a response for an earlier login is never applied to the relogged body", async () => {
    const h = harness(() => ({ non_combat_state: "", combat_state: "" }));
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const route = new Hono();
    route.post("/current", async (c) => {
      await gate;
      return c.json({ status: "ready", compiled_at: "v1", strategy_plan: { non_combat_command: "nc +travel", combat_command: "" } });
    });
    featureRoutes.soulProgram = route;
    await h.runtime.dispatch("acore", [{ kind: "player.login", player: bot }]);
    h.advance(5_000);
    await h.runtime.dispatch("acore", [{ kind: "world.snapshot", humans: [], bots: [botState()], creatures: [] }]);
    await h.runtime.dispatch("acore", [{ kind: "player.logout", player: bot }, { kind: "player.login", player: { ...bot, generation: 2 } }]);
    release();
    await h.runtime.settle();
    expect(strategies(h.runtime)).toHaveLength(0);
  });

  test("a 15-minute stall replans with progress_stalled; a bot that changed before the answer gets nothing", async () => {
    const h = harness(() => ({ non_combat_state: "", combat_state: "" }));
    let answer: () => void = () => {};
    const route = new Hono();
    const compiles: Calls = [];
    route.post("/", async (c) => {
      compiles.push({ path: "/", body: await c.req.json() });
      await new Promise<void>((r) => (answer = r));
      return c.json({ status: "ready", compiled_at: "replan", objective_kind: "level_up",
        strategy_plan: { non_combat_command: "nc +travel", combat_command: "" } });
    });
    route.post("/current", (c) => c.json({ status: "ready", compiled_at: "v1", objective_kind: "level_up",
      strategy_plan: { non_combat_command: "nc +travel", combat_command: "" } }));
    featureRoutes.soulProgram = route;
    stub("playerbot", h.calls, { "/lookup": () => ({ soul_id: 40 }), "/strategy-state": () => ({ non_combat_state: "travel", combat_state: "" }) });
    await h.runtime.dispatch("acore", [{ kind: "player.login", player: bot }]);
    h.advance(5_000);
    await h.snapshot();
    expect(P.taskOf(h.ctx(), 900)?.state).toBe("active");
    // Minute samples with no xp: the stall lands after 15 minutes.
    for (let i = 0; i < 16 && compiles.length === 0; i++) {
      h.advance(60_000);
      await h.runtime.dispatch("acore", [{ kind: "world.snapshot", humans: [], bots: [botState()], creatures: [] }]);
      await new Promise((r) => setTimeout(r, 5));
    }
    expect(compiles).toHaveLength(1);
    expect(compiles[0]!.body).toMatchObject({ trigger: "progress_stalled", recent_events: [P.STALL_REASON] });
    expect(P.taskOf(h.ctx(), 900)?.state).toBe("replan_pending");
    // The bot enters combat while the model answers: the late plan is discarded and the replan fails.
    await h.runtime.dispatch("acore", [{ kind: "world.snapshot", humans: [], bots: [botState({ in_combat: true })], creatures: [] }]);
    answer();
    await h.runtime.settle();
    expect(strategies(h.runtime).filter((a) => (a as any).acore_commands[0] === "nc +travel")).toHaveLength(0);
    expect(P.taskOf(h.ctx(), 900)?.state).toBe("replan_failed");
  });

  test("AI_MMO_PLAYERBOT_PROGRAM_REAPPLY_ON_LOGIN=0 skips login application", async () => {
    expect(reapplyOnLogin({})).toBe(true);
    expect(reapplyOnLogin({ AI_MMO_PLAYERBOT_PROGRAM_REAPPLY_ON_LOGIN: "0" })).toBe(false);
    process.env.AI_MMO_PLAYERBOT_PROGRAM_REAPPLY_ON_LOGIN = "0";
    const h = harness(() => ({ non_combat_state: "", combat_state: "" }));
    stub("soulProgram", h.calls, { "/current": () => ({ status: "ready", compiled_at: "v1",
      strategy_plan: { non_combat_command: "nc +travel", combat_command: "" } }) });
    await h.runtime.dispatch("acore", [{ kind: "player.login", player: bot }]);
    h.advance(70_000);
    await h.snapshot();
    expect(h.calls.filter((c) => c.path === "/current")).toHaveLength(0);
  });

  test("Forever: the personality/stance application also acknowledges the objective", async () => {
    process.env.AI_MMO_CORE_DIALECT = "forever";
    let t = 1_000_000;
    const calls: Calls = [];
    stub("playerbot", calls, { "/lookup": () => ({ soul_id: 40 }) });
    stub("population", calls, { "/admission": () => ({}), "/reconcile": () => ({}) });
    stub("soulProgram", calls, { "/current": () => ({ status: "ready", compiled_at: "v1", objective_kind: "level_up",
      v2_plan: { personality: { aggression: 3 }, stance_order: "passive" } }) });
    setPoolForTests({ async execute() { return [{ affectedRows: 1 }, []]; } } as never);
    const runtime = createAdapterRuntime({ clock: () => t });
    await runtime.dispatch("forever", [{ kind: "player.login", player: bot }]);
    t += 5_000;
    await runtime.dispatch("forever", [{ kind: "world.snapshot", humans: [], bots: [botState()], creatures: [] }]);
    await runtime.settle();
    const ctx = (runtime as unknown as { context(core: string, sink: null): never }).context("forever", null);
    expect(P.taskOf(ctx, 900)).toMatchObject({ kind: "level_up", tracked: true, target: 21 });
    expect(runtime.drain("forever", 10).map((q) => q.action)).toContainEqual({ kind: "bot.strategy", bot: 900, stance_order: "passive" });
  });
});
