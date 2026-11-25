// Port of lua/tests/continuous_social_callout_test.lua (09_continuous_social_callout.lua).

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type mysql from "mysql2/promise";
import { setPoolForTests } from "../db.ts";
import { attending } from "./chat-runtime.ts";
import {
  calloutDecisionId,
  calloutState,
  calloutTick,
  CALLOUT_TICK_MS,
  fixedCohortSize,
  parseCohort,
  resetCalloutHooks,
  SAY_LINE,
  setCalloutHooks,
  WHISPER_LINE,
  type CalloutCoordination,
} from "./controllers/social-callout.ts";
import { featureRoutes } from "./feature-routes.ts";
import type { PlayerRef } from "./protocol.ts";
import type { AuthorityRequest } from "./soul-authority.ts";
import { SocialEngine } from "./social-test-engine.ts";

const original = { ...featureRoutes };
const ENV = [
  "AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED", "AI_MMO_SOUL_DUNGEON_MOTOR_ENABLED",
  "AI_MMO_SOUL_AUTONOMOUS_DUEL_GUIDS", "AI_MMO_FIXED_COHORT_SIZE", "AI_MMO_SOUL_AUTHORITY_CHAT_GUIDS",
] as const;
const savedEnv = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
const ids = Array.from({ length: 100 }, (_, i) => i + 1).join(",");

let authority: AuthorityRequest[];
beforeEach(() => {
  setPoolForTests({ async execute() { return [[], []]; } } as unknown as mysql.Pool);
  process.env.AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED = "1";
  process.env.AI_MMO_SOUL_DUNGEON_MOTOR_ENABLED = "0";
  process.env.AI_MMO_SOUL_AUTONOMOUS_DUEL_GUIDS = ids;
  delete process.env.AI_MMO_FIXED_COHORT_SIZE;
  authority = [];
  setCalloutHooks({
    // Freshness is the F6 quest family's (quest-execution.ts installs it on import); these cases are about the callouts.
    freshSnapshot: null,
    // soul authority stub: decide, deliver through the witnessed path, report the witness.
    authority: async (_ctx, req) => {
      authority.push(req);
      req.on_delivery?.({ delivered: true, witness: { decision_id: req.decision_id, channel: req.channel } });
      return true;
    },
  });
});
afterEach(() => {
  Object.assign(featureRoutes, original);
  setPoolForTests(null);
  resetCalloutHooks();
  for (const k of ENV) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

const base = { race: 1, class: 1, level: 20, zone: 12, z: 0, team: 0, phase: 1, is_bot: true };
const bot = (guid: number, extra: object = {}) => ({ ...base, guid, name: `Bot${guid}`, map: 0, instance: 0, x: 0, y: 0, ...extra });
const a = bot(1);
const b = bot(2, { x: 18 });
const wsgBot = bot(3, { map: 489, instance: 7, in_battleground: true, in_instance: true });
const wsgLeader = bot(200, { map: 489, instance: 7, in_battleground: true, in_instance: true });
const followBot = bot(4, { x: 500 });
const partyLeader = bot(5, { x: 520 });

function coordination(calls: Array<{ bot: number; leader: number; channel: string; msg: string }>): CalloutCoordination {
  const leaders: Record<number, PlayerRef> = { 3: wsgLeader as PlayerRef, 4: partyLeader as PlayerRef, 5: partyLeader as PlayerRef };
  return {
    async leaderOf(_ctx, b) { return leaders[b.guid] ? { leader: leaders[b.guid]!, alive: true } : null; },
    async readContext() { return true; },
    async proposeToBot(_ctx, b, leader, channel, msg) {
      calls.push({ bot: b.guid, leader: leader.guid, channel, msg });
      return true;
    },
    inPvpJob: (_ctx, guid) => guid === 3,
  };
}

async function setup(bots: object[]) {
  // Ticks are driven directly; the registered controller stays idle.
  const engine = new SocialEngine(["none"]);
  engine.readers.chat_context = (guid, params) => ({
    ready: true, observed_at_ms: engine.now(), channel: params.channel,
    snapshot: `boot:${params.channel}:${guid}:${params.peer}`,
  });
  await engine.hello();
  await engine.snapshot([], bots);
  const ctx = await engine.ctx();
  const tick = async () => {
    const p = calloutTick(ctx);
    await engine.pump();
    return p;
  };
  return { engine, ctx, tick };
}

describe("continuous social callout (09_continuous_social_callout.lua)", () => {
  test("stage-2 gate, WSG attack priority, single whisper/say caps, follow callout", async () => {
    const calls: Array<{ bot: number; leader: number; channel: string; msg: string }> = [];
    setCalloutHooks({ coordination: coordination(calls) });
    const { engine, ctx, tick } = await setup([a, b, wsgBot, wsgLeader, followBot, partyLeader]);

    // Stage 1 (motor=0): completely inactive.
    expect(await tick()).toBeNull();

    process.env.AI_MMO_SOUL_DUNGEON_MOTOR_ENABLED = "1";
    expect(await tick()).toBe("wsg_attack");
    expect(calls).toEqual([{ bot: 3, leader: 200, channel: "battleground", msg: "attack my target" }]);

    engine.advance(1_000);
    expect(await tick()).toBe("whisper");
    const st = calloutState(ctx);
    expect(st.whispersDelivered).toBe(1);
    expect(authority[0]).toMatchObject({ channel: "whisper", message: WHISPER_LINE, witnessed_only: true });
    expect(authority[0]!.player.guid).toBe(1); // the sender speaks to the deciding receiver
    expect(authority[0]!.bot.guid).toBe(2);
    const nowS = Math.floor((engine.now()) / 1000);
    expect(authority[0]!.decision_id).toBe(calloutDecisionId(nowS, 1, 2, "4002"));
    expect(authority[0]!.decision_id).toMatch(/^[0-9a-f]{8}-0001-4002-8000-000000000002$/);
    expect(attending(ctx, 1) && attending(ctx, 2)).toBe(true);

    engine.advance(1_000);
    expect(await tick()).toBe("say");
    expect(st.saysDelivered).toBe(1);
    expect(engine.of("bot.select_peer")).toEqual([{ kind: "bot.select_peer", bot: 1, peer: 2 }]);
    expect(authority[1]).toMatchObject({ channel: "say", message: SAY_LINE, witnessed_only: true });
    expect(authority[1]!.decision_id).toMatch(/^[0-9a-f]{8}-0002-4003-8000-000000000002$/);

    engine.advance(1_000);
    expect(await tick()).toBe("follow");
    expect(calls[1]).toEqual({ bot: 4, leader: 5, channel: "party", msg: "follow me" });

    // One whisper and one say delivered, WSG and follow on cooldown: a no-op.
    engine.advance(1_000);
    expect(await tick()).toBeNull();
  });

  test("without F4 coordination only the soul authority greetings run", async () => {
    process.env.AI_MMO_SOUL_DUNGEON_MOTOR_ENABLED = "1";
    const { tick } = await setup([a, b, wsgBot, wsgLeader, followBot, partyLeader]);
    expect(await tick()).toBe("whisper");
    expect(await tick()).toBe("say");
    expect(await tick()).toBeNull();
  });

  test("the say pass tries 15-22 yd pairs before nearer ones; a moving bot never says", async () => {
    process.env.AI_MMO_SOUL_DUNGEON_MOTOR_ENABLED = "1";
    const near = bot(6, { x: 10 });
    const mid = bot(7, { x: 18 });
    const moving = bot(8, { x: 17, moving: true });
    const { engine, ctx, tick } = await setup([a, near, mid, moving]);
    calloutState(ctx).whispersDelivered = 1; // whisper capped
    expect(await tick()).toBe("say");
    expect(engine.of("bot.select_peer")[0]).toEqual({ kind: "bot.select_peer", bot: 1, peer: 7 });
    expect(authority[0]!.bot.guid).toBe(7);
  });

  test("a refused peer selection or an unready context leaves the pair untried", async () => {
    process.env.AI_MMO_SOUL_DUNGEON_MOTOR_ENABLED = "1";
    const { engine, ctx, tick } = await setup([a, b]);
    calloutState(ctx).whispersDelivered = 1;
    engine.responders["bot.select_peer"] = () => ({ ok: false, error: "peer_ineligible" });
    expect(await tick()).toBeNull();
    expect(calloutState(ctx).sayAttempts).toBe(0);
    engine.responders["bot.select_peer"] = () => ({ ok: true });
    engine.readers.chat_context = () => ({ ready: false, observed_at_ms: engine.now() });
    expect(await tick()).toBeNull();
    expect(calloutState(ctx).sayPairTried.size).toBe(0);
  });

  test("whisper pairs are tried once; attempts back off 180 s; team and enrollment gate pairs", async () => {
    process.env.AI_MMO_SOUL_DUNGEON_MOTOR_ENABLED = "1";
    setCalloutHooks({ authority: async (_ctx, req) => { authority.push(req); return true; } }); // never delivered
    const horde = bot(9, { team: 1 });
    const { engine, ctx, tick } = await setup([a, b, horde]);
    calloutState(ctx).saysDelivered = 1; // say capped
    expect(await tick()).toBe("whisper");
    expect(await tick()).toBeNull(); // 180 s between attempts
    engine.advance(180_000);
    expect(await tick()).toBe("whisper");
    expect(authority.map((r) => `${r.player.guid}:${r.bot.guid}`)).toEqual(["1:2", "2:1"]);
    engine.advance(180_000);
    expect(await tick()).toBeNull(); // the only same-team pairs were both tried

    process.env.AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED = "0";
    process.env.AI_MMO_SOUL_AUTHORITY_CHAT_GUIDS = "2";
    expect(await tick()).toBeNull(); // stage 2 is off entirely without continuous execution
  });

  test("the freshness hook (F6) gates receivers; in-flight authority calls hold the tick at six", async () => {
    process.env.AI_MMO_SOUL_DUNGEON_MOTOR_ENABLED = "1";
    setCalloutHooks({ freshSnapshot: (_ctx, receiver) => receiver.guid === 1 });
    const { ctx, tick } = await setup([a, b]);
    calloutState(ctx).saysDelivered = 1;
    expect(await tick()).toBe("whisper");
    expect(authority[0]!.bot.guid).toBe(1);
    calloutState(ctx).inflight = 6;
    calloutState(ctx).whispersDelivered = 0;
    calloutState(ctx).nextWhisperAt = 0;
    expect(await tick()).toBeNull();
  });

  test("cohort: exactly AI_MMO_FIXED_COHORT_SIZE unique ids", () => {
    expect(fixedCohortSize(undefined)).toBe(100);
    expect(fixedCohortSize("3")).toBe(3);
    expect(fixedCohortSize("0")).toBeNull();
    expect(fixedCohortSize("101")).toBeNull();
    expect(fixedCohortSize(" 3")).toBeNull();
    expect([...parseCohort("4,5,6", 3)]).toEqual([4, 5, 6]);
    expect(parseCohort("4,5", 3).size).toBe(0);
    expect(parseCohort("4,5,5", 3).size).toBe(0);
    expect(parseCohort("4, 5,6", 3).size).toBe(0);
    expect(parseCohort("4,5,6,", 3).size).toBe(0);
    expect(parseCohort("", 3).size).toBe(0);
    expect(parseCohort("4,5,6", null).size).toBe(0);
  });

  test("the controller ticks every 15 s, needs a v2 boot, and is idle without the feature", async () => {
    process.env.AI_MMO_SOUL_DUNGEON_MOTOR_ENABLED = "1";
    const engine = new SocialEngine(["social_callout"]);
    engine.readers.chat_context = (guid, params) => ({ ready: true, observed_at_ms: 0, snapshot: `s:${guid}:${params.peer}` });
    await engine.snapshot([], [a, b]);
    expect(authority).toHaveLength(0); // no boot yet
    await engine.hello();
    engine.advance(CALLOUT_TICK_MS);
    await engine.snapshot([], [a, b]);
    expect(authority).toHaveLength(1);
    engine.advance(5_000);
    await engine.snapshot([], [a, b]);
    engine.advance(CALLOUT_TICK_MS);
    await engine.snapshot([], [a, b]);
    expect(authority).toHaveLength(2); // the say callout, one tick later

    const idle = new SocialEngine(["social"]);
    await idle.hello();
    await idle.snapshot([], [a, b]);
    expect(idle.of("soul.observe").filter((o) => o.kinds.includes("chat_context"))).toHaveLength(0);
  });
});
