// Port of lua/tests/soul_pvp_test.lua, soul_pvp_admission_test.lua and soul_pvp_recovery_test.lua:
// independent Warsong choices on protocol v2 (idle reconciliation, consent, one claim, one native
// queue, receipts, entry/completion evidence) plus the engine wiring of the warsong readers and lease.

import { afterEach, describe, expect, test } from "bun:test";
import { lifeHub } from "./continuous-life.ts";
import {
  claimDeadline,
  engineNative,
  observeJob,
  parseCohort,
  request,
  setWarsongIo,
  teamSizes,
  tick,
  warsongGuard,
  warsongState,
  type WarsongBracket,
  type WarsongNative,
  type WarsongProgress,
} from "./controllers/warsong.ts";
import { currentPlayer } from "./chat-runtime.ts";
import { sessionCohort } from "./controllers/native-sessions.ts";
import { featureRoutes } from "./feature-routes.ts";
import { setPoolForTests } from "../db.ts";
import { BOOT, FakeEngine } from "./test-engine.ts";
import { authorityPrompt, AUTHORITY_PROMPT } from "../soul-runtime/authority.ts";

const original = { ...featureRoutes };
const originalCohort = sessionCohort.souls;
const originalEnv = { ...process.env };
let restore: (() => void) | null = null;
afterEach(() => {
  restore?.();
  restore = null;
  setPoolForTests(null);
  Object.assign(featureRoutes, original);
  sessionCohort.souls = originalCohort;
  for (const k of ["AI_MMO_SOUL_PVP_ALLIANCE_GUIDS", "AI_MMO_SOUL_PVP_HORDE_GUIDS"]) {
    if (originalEnv[k] === undefined) delete process.env[k];
    else process.env[k] = originalEnv[k];
  }
});

const BRACKET: WarsongBracket = { map_id: 489, bracket_id: 0, min_level: 10, max_level: 19, min_players_per_team: 1, max_players_per_team: 10 };

interface Deferred<T> { promise: Promise<T>; resolve(v: T): void }
function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}
type Reply = { status: number; json: any };

interface Body {
  guid: number;
  generation: number;
  ready: boolean;
  idle: boolean;
  packetPending: boolean;
  snapshot?: string;
  progress: WarsongProgress | null;
}

/** A Forever core with the controller's engine readers and authority transport replaced, like the Lua tests' stubs. */
async function harness(start = 100) {
  const e = new FakeEngine(start * 1000);
  let sleepers: Array<() => void> = [];
  (e.runtime as unknown as { wait: (ms: number) => Promise<void> }).wait = () => new Promise<void>((r) => sleepers.push(r));
  const bodies = new Map<number, Body>();
  const counts = { queued: 0, claims: 0, receipts: 0, decides: 0, idles: 0, progress: 0, opportunityReads: 0 };
  const posts: Array<{ path: string; body: any }> = [];
  // A held path parks every call on its own deferred (the Lua tests' delayed callbacks), in call order.
  const holding = new Set<string>();
  const held: Record<string, Deferred<Reply>[]> = {};
  const replies: Record<string, (body: any) => Reply> = {
    "/pvp-idle": () => ({ status: 200, json: { reconciled: 1, completion_certified: false } }),
    "/decide": () => ({ status: 200, json: { choice: "accept", action: "queue_warsong" } }),
    "/claim": () => ({ status: 200, json: { action: "queue_warsong" } }),
    "/receipt": () => ({ status: 200, json: { recorded: true } }),
    "/pvp-progress": (b) => ({ status: b.source === "native_pvpstats" ? 409 : 200, json: {} }),
  };
  const snap = (b: Body) => b.snapshot ?? `7:${b.guid}:0:15:0:0:0:1:${b.generation}`;
  const native: WarsongNative = {
    async idle(_ctx, actor) {
      const b = bodies.get(actor.guid);
      return b && b.generation === actor.generation && b.idle && !b.packetPending && !b.progress ? snap(b) : null;
    },
    async opportunity(_ctx, actor) {
      counts.opportunityReads += 1;
      const b = bodies.get(actor.guid);
      return b && b.generation === actor.generation && b.ready && b.idle && !b.packetPending && !b.progress
        ? { snapshot: snap(b), bracket: BRACKET } : null;
    },
    async progress(_ctx, actor) {
      const b = bodies.get(actor.guid);
      return b && b.generation === actor.generation ? b.progress : null;
    },
    async queue(_ctx, actor, _id, snapshot) {
      const b = bodies.get(actor.guid)!;
      expect(snapshot).toBe(snap(b));
      counts.queued += 1;
      return true;
    },
  };
  restore = setWarsongIo({
    native,
    post: async (path, body) => {
      posts.push({ path, body });
      if (path === "/claim") counts.claims += 1;
      if (path === "/receipt") counts.receipts += 1;
      if (path === "/decide") counts.decides += 1;
      if (path === "/pvp-idle") counts.idles += 1;
      if (path === "/pvp-progress") counts.progress += 1;
      if (holding.has(path)) {
        const d = deferred<Reply>();
        (held[path] ??= []).push(d);
        return d.promise;
      }
      return replies[path]!(body);
    },
  });
  await e.boot([]);
  const online = async (guid: number, generation: number, team = 0) => {
    await e.send([{ kind: "actor.session", player: { guid, name: `Body${guid}`, is_bot: true, generation, team, level: 15 },
      online: true, generation, native_generation: 7, observed_ms: e.now() }]);
  };
  const add = async (guid: number, team = 0) => {
    const b: Body = { guid, generation: 1, ready: true, idle: true, packetPending: false, progress: null };
    bodies.set(guid, b);
    await online(guid, 1, team);
    return b;
  };
  const relog = async (b: Body) => {
    b.generation += 1;
    await online(b.guid, b.generation);
  };
  const ctx = e.ctx;
  return {
    e, ctx, bodies, counts, posts, replies, add, relog,
    P: () => warsongState(ctx),
    at: (s: number) => { (e as unknown as { t: number }).t = s * 1000; },
    wake: () => { const s = sleepers; sleepers = []; for (const r of s) r(); },
    settle: () => e.pump(),
    player: (guid: number) => currentPlayer(ctx, guid)!,
    /** Hold `path`; the handle resolves the next call made from now on. */
    delay: (path: string) => {
      holding.add(path);
      const index = held[path]?.length ?? 0;
      return { resolve: (v: Reply) => held[path]![index]!.resolve(v) };
    },
    undelay: (path: string) => { holding.delete(path); },
  };
}

describe("warsong cohort", () => {
  test("07_soul_pvp.lua parse: both lists or nobody", () => {
    expect([...parseCohort("9,10", "11")]).toEqual([[9, 0], [10, 0], [11, 1]]);
    expect(parseCohort("1,", "2").size).toBe(0);
    expect(parseCohort("1, 2", "3").size).toBe(0);
    expect(parseCohort("1", "1").size).toBe(0);
    expect(parseCohort("0", "").size).toBe(0);
    expect(parseCohort("4294967296", "").size).toBe(0);
    expect(parseCohort("1,2,3,4,5,6,7,8,9,10,11", "").size).toBe(0);
    expect(parseCohort("1,2,3,4,5,6,7,8,9,10", "11").size).toBe(11);
    expect(parseCohort(undefined, undefined).size).toBe(0);
  });

  test("claim deadline: the sidecar's own deadline only, never extended", () => {
    expect(claimDeadline({ claim_expires_at_ms: 115_000 }, 160, 103)).toBe(115_000);
    expect(claimDeadline({ claim_expires_at_ms: 165_000 }, 160, 150)).toBe(160_000);
    for (const bad of [114_999.5, 1e15, "115000", 0, 99_999, 999_999_999_999_999]) {
      expect(claimDeadline({ claim_expires_at_ms: bad }, 160, 103)).toBeNull();
    }
    expect(claimDeadline({}, 160, 103)).toBeNull();
  });

  test("Forever states its derived team sizes; 3.3.5 keeps its 5v5 prompt", () => {
    expect(teamSizes(BRACKET)).toBe("A match starts once each team has at least 1 players (at most 10 per team). ");
    expect(authorityPrompt("acore")).toBe(AUTHORITY_PROMPT);
    expect(authorityPrompt("acore")).toContain("5v5 match starts");
    expect(authorityPrompt("forever")).not.toContain("5v5");
    expect(authorityPrompt("forever")).toContain("until a\nmatch starts");
  });
});

describe("soul_pvp_test", () => {
  test("refusals and errors never queue and back off", async () => {
    for (const choice of ["decline", "clarify", "continue", "error"]) {
      const h = await harness();
      await h.add(9);
      h.replies["/decide"] = () => choice === "error" ? { status: 503, json: {} } : { status: 200, json: { choice } };
      expect(await request(h.ctx, h.player(9), 100)).toBe(true);
      await h.settle();
      expect(h.counts.queued + h.counts.claims + h.P().pending).toBe(0);
      expect(await request(h.ctx, h.player(9), 101)).toBe(false);
    }
  });

  test("decide asks one independent activity choice for the native bracket", async () => {
    const h = await harness();
    await h.add(9);
    await request(h.ctx, h.player(9), 100);
    await h.settle();
    const decide = h.posts.find((p) => p.path === "/decide")!.body;
    expect(decide.channel).toBe("activity");
    expect(decide.player_guid).toBe(decide.character_guid);
    expect(decide.options).toHaveLength(1);
    expect(decide.options[0].action).toBe("queue_warsong");
    expect(decide.options[0].description).toContain("level 10-19 bracket");
    expect(decide.options[0].description).not.toContain("50-59");
    expect(decide.context).toContain("Current activity: ");
    expect(decide.decision_id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4000-8000-[0-9a-f]{12}$/);
    const idle = h.posts.find((p) => p.path === "/pvp-idle")!.body;
    expect(idle).toMatchObject({ source: "native_warsong_idle", boot_id: BOOT, character_guid: 9, observed_ms: 100_000 });
  });

  test("no native opportunity: no decision", async () => {
    const h = await harness();
    const b = await h.add(9);
    b.ready = false;
    expect(await request(h.ctx, h.player(9), 100)).toBe(true);
    await h.settle();
    expect(h.counts.decides + h.counts.queued + h.counts.claims + h.P().pending).toBe(0);
  });

  test("changed eligibility or a relog while deciding cannot queue", async () => {
    for (const change of ["unready", "relog"] as const) {
      const h = await harness();
      const b = await h.add(9);
      const d = h.delay("/decide");
      await request(h.ctx, h.player(9), 100);
      await h.settle();
      if (change === "unready") b.ready = false;
      else await h.relog(b);
      d.resolve({ status: 200, json: { choice: "accept", action: "queue_warsong" } });
      await h.settle();
      expect(h.counts.queued + h.counts.claims).toBe(0);
      expect(h.P().pending).toBe(0);
    }
  });

  test("a failed claim never queues", async () => {
    const h = await harness();
    await h.add(9);
    h.replies["/claim"] = () => ({ status: 409, json: {} });
    await request(h.ctx, h.player(9), 100);
    await h.settle();
    expect(h.counts.claims).toBe(1);
    expect(h.counts.queued).toBe(0);
  });

  test("one queue, its receipt, entry and the durable match receipt; a new cycle needs a fresh choice", async () => {
    const h = await harness();
    const b = await h.add(9);
    await request(h.ctx, h.player(9), 100);
    await h.settle();
    expect(h.counts.queued).toBe(1);
    expect(h.counts.receipts).toBe(1);
    expect(h.P().pending).toBe(0);
    expect(h.posts.find((p) => p.path === "/receipt")!.body.outcome).toBe("issued");
    const job = h.P().active.get(9)!;
    expect(job).toBeTruthy();
    // A rejected idle proof cannot repeat the queue.
    h.replies["/pvp-idle"] = () => ({ status: 409, json: {} });
    h.at(2000);
    b.idle = true;
    expect(await request(h.ctx, h.player(9), 2000)).toBe(true);
    await h.settle();
    expect(h.P().active.get(9)).toBe(job);
    expect(h.counts.queued).toBe(1);
    await observeJob(h.ctx, 9, job);
    await h.settle();
    expect(h.P().active.get(9)).toBe(job);
    b.progress = { phase: "entered", instance_id: 17 };
    await observeJob(h.ctx, 9, job);
    await h.settle();
    expect(job.entered).toBe(true);
    expect(job.instanceId).toBe(17);
    b.progress = null;
    await observeJob(h.ctx, 9, job);
    await h.settle();
    expect(h.P().active.get(9)).toBe(job);
    h.at(2031);
    h.replies["/pvp-progress"] = () => ({ status: 200, json: { recorded: true } });
    await observeJob(h.ctx, 9, job);
    await h.settle();
    expect(h.P().active.has(9)).toBe(false);
    const last = h.posts.filter((p) => p.path === "/pvp-progress").at(-1)!.body;
    expect(last).toMatchObject({ source: "native_pvpstats", instance_id: 17, phase: "completed" });
    h.replies["/pvp-idle"] = () => ({ status: 200, json: {} });
    h.at(4000);
    expect(await request(h.ctx, h.player(9), 4000)).toBe(true);
    await h.settle();
    expect(h.counts.decides).toBe(2);
    expect(h.counts.queued).toBe(2);
  });

  test("the job deadline fences a late acceptance", async () => {
    const h = await harness();
    await h.add(9);
    const d = h.delay("/decide");
    await request(h.ctx, h.player(9), 100);
    await h.settle();
    h.at(160);
    d.resolve({ status: 200, json: { choice: "accept", action: "queue_warsong" } });
    await h.settle();
    expect(h.counts.queued + h.counts.claims).toBe(0);
    expect(h.P().pending).toBe(0);
  });

  test("a late claim past the absolute deadline cannot queue", async () => {
    const h = await harness();
    await h.add(9);
    const d = h.delay("/claim");
    await request(h.ctx, h.player(9), 100);
    await h.settle();
    h.at(160);
    d.resolve({ status: 200, json: { action: "queue_warsong" } });
    await h.settle();
    expect(h.counts.queued).toBe(0);
    expect(h.P().pending).toBe(0);
  });

  test("pending native work or an unregistered boot is never reconciled", async () => {
    const h = await harness();
    const b = await h.add(9);
    b.packetPending = true;
    expect(await request(h.ctx, h.player(9), 100)).toBe(false);
    b.packetPending = false;
    h.ctx.state<{ ready: boolean }>("native-sessions", () => ({ ready: false })).ready = false;
    expect(await request(h.ctx, h.player(9), 100)).toBe(false);
    expect(h.counts.idles).toBe(0);
  });

  test("idle proof cannot cross a session change or outlive its job", async () => {
    for (const change of ["relog", "timeout"] as const) {
      const h = await harness();
      const b = await h.add(9);
      const d = h.delay("/pvp-idle");
      await request(h.ctx, h.player(9), 100);
      await h.settle();
      if (change === "relog") await h.relog(b);
      else h.at(160);
      d.resolve({ status: 200, json: {} });
      await h.settle();
      expect(h.counts.decides + h.counts.queued).toBe(0);
      expect(h.P().pending).toBe(0);
    }
  });

  test("idle reconciliation retires uncertainty but does not grant consent", async () => {
    const h = await harness();
    await h.add(9);
    const old = { id: "old-attempt", actor: { guid: 9, name: "Body9", generation: 1 }, snapshot: "old", outcome: "unknown" };
    h.P().active.set(9, old as never);
    h.replies["/decide"] = () => ({ status: 200, json: { choice: "decline" } });
    expect(await request(h.ctx, h.player(9), 100)).toBe(true);
    await h.settle();
    expect(h.P().active.has(9)).toBe(false);
    expect(h.counts.queued).toBe(0);
  });

  test("world updates scan a capped cohort at the 15 s cadence; lost jobs expire; replacements need fresh choices", async () => {
    process.env.AI_MMO_SOUL_PVP_ALLIANCE_GUIDS = "9,10";
    const h = await harness();
    await h.add(9);
    await h.add(10);
    const first = h.delay("/pvp-idle");
    const snapshot = async () => {
      await h.e.send([{ kind: "world.snapshot", humans: [], creatures: [], bots: [9, 10].map((guid) =>
        ({ guid, name: `Body${guid}`, is_bot: true, generation: 1, team: 0, level: 15 })) }]);
      await h.settle();
    };
    await snapshot();
    expect(h.P().pending).toBe(2);
    const reads = h.counts.idles;
    h.at(114);
    await snapshot();
    expect(h.counts.idles).toBe(reads);
    h.at(160);
    await snapshot();
    expect(h.P().pending).toBe(2);
    expect(h.P().jobs.get(9)!.deadline).toBe(220);
    first.resolve({ status: 200, json: {} });
    await h.settle();
    expect(h.counts.queued).toBe(0);
    expect(h.P().pending).toBe(2);
    // Recovered slots require fresh independent model choices.
    h.undelay("/pvp-idle");
    h.replies["/decide"] = () => ({ status: 200, json: { choice: "decline" } });
    h.at(220);
    await snapshot();
    expect(h.P().pending).toBe(0);
    expect(h.counts.queued).toBe(0);
    expect(h.counts.decides).toBe(2);
  });

  test("evidence retries are fenced by tokens and never replay the queue", async () => {
    const h = await harness();
    const b = await h.add(9);
    const oldReceipt = h.delay("/receipt");
    await request(h.ctx, h.player(9), 100);
    await h.settle();
    const job = h.P().active.get(9)!;
    expect(job.receiptPending && job.reporting && h.counts.queued === 1).toBe(true);
    h.at(159);
    await observeJob(h.ctx, 9, job);
    expect(h.counts.receipts).toBe(1);
    h.at(160);
    const newReceipt = h.delay("/receipt");
    await observeJob(h.ctx, 9, job);
    await h.settle();
    expect(h.counts.receipts).toBe(2);
    const token = job.reporting;
    oldReceipt.resolve({ status: 200, json: {} });
    await h.settle();
    expect(job.reporting).toBe(token);
    expect(job.receiptPending).toBe(true);
    newReceipt.resolve({ status: 200, json: {} });
    await h.settle();
    expect(job.reporting).toBeUndefined();
    expect(job.receiptPending).toBe(false);
    b.progress = { phase: "entered", instance_id: 17 };
    const oldEntry = h.delay("/pvp-progress");
    await observeJob(h.ctx, 9, job);
    h.at(220);
    const newEntry = h.delay("/pvp-progress");
    await observeJob(h.ctx, 9, job);
    await h.settle();
    const entryToken = job.reporting;
    oldEntry.resolve({ status: 200, json: {} });
    await h.settle();
    expect(job.reporting).toBe(entryToken);
    expect(job.entered).toBeUndefined();
    newEntry.resolve({ status: 200, json: {} });
    await h.settle();
    expect(job.entered).toBe(true);
    b.progress = { phase: "completed", instance_id: 17 };
    const oldEnd = h.delay("/pvp-progress");
    await observeJob(h.ctx, 9, job);
    h.at(280);
    const newEnd = h.delay("/pvp-progress");
    await observeJob(h.ctx, 9, job);
    oldEnd.resolve({ status: 200, json: {} });
    await h.settle();
    expect(h.P().active.get(9)).toBe(job);
    newEnd.resolve({ status: 200, json: {} });
    await h.settle();
    expect(h.P().active.has(9)).toBe(false);
    expect(h.counts.queued).toBe(1);
  });

  test("the native score witness carries the original boot and login, copied", async () => {
    const h = await harness();
    const b = await h.add(9);
    await request(h.ctx, h.player(9), 100);
    await h.settle();
    const job = h.P().active.get(9)!;
    const score = { format: "native-warsong-score-v1", phase: "entered", character_guid: 9, instance_id: 17, damage_done: 10 };
    b.progress = { phase: "entered", instance_id: 17, native_score: score };
    await observeJob(h.ctx, 9, job);
    await h.settle();
    const entry = h.posts.filter((p) => p.path === "/pvp-progress").at(-1)!.body;
    expect(entry.native_witness.boot_id).toBe(BOOT);
    expect(entry.native_witness.actor_generation).toBe(1);
    expect((score as Record<string, unknown>).boot_id).toBeUndefined();
    b.progress = { phase: "completed", instance_id: 17, native_score: { ...score, phase: "completed", winner_pvp_team_id: 1 } };
    job.boot = "22222222-2222-4222-8222-222222222222";
    await observeJob(h.ctx, 9, job);
    await h.settle();
    const end = h.posts.filter((p) => p.path === "/pvp-progress").at(-1)!.body;
    expect(end.phase).toBe("completed");
    expect(end.native_witness).toBeUndefined();
  });
});

describe("soul_pvp_admission_test", () => {
  const NONE = Symbol("no deadline");
  async function accepted(deadline: unknown = 115_000) {
    const h = await harness();
    const b = await h.add(9);
    const d = h.delay("/decide");
    await request(h.ctx, h.player(9), 100);
    await h.settle();
    return {
      h, b,
      accept: async (now = 103) => {
        h.at(now);
        d.resolve({ status: 200, json: { choice: "accept", action: "queue_warsong",
          ...(deadline === NONE ? {} : { claim_expires_at_ms: deadline }) } });
        await h.settle();
      },
    };
  }

  test("an accepted choice survives transient readiness loss inside its claim window, then one claim and one queue", async () => {
    const { h, b, accept } = await accepted();
    const claim = h.delay("/claim");
    b.ready = false;
    await accept();
    expect(h.P().pending).toBe(1);
    expect(h.counts.claims + h.counts.queued).toBe(0);
    h.at(104);
    h.wake();
    await h.settle();
    expect(h.counts.claims).toBe(0);
    b.ready = true;
    h.at(105);
    h.wake();
    await h.settle();
    expect(h.counts.decides).toBe(1);
    expect(h.counts.claims).toBe(1);
    expect(h.counts.queued).toBe(0);
    claim.resolve({ status: 200, json: { action: "queue_warsong" } });
    await h.settle();
    expect(h.counts.queued).toBe(1);
    expect(h.P().pending).toBe(0);
  });

  for (const change of ["expired", "snapshot", "body", "boot", "unready"] as const) {
    test(`${change} retires the accepted job without authority`, async () => {
      const { h, b, accept } = await accepted();
      b.ready = false;
      await accept();
      if (change === "expired") { h.at(115); b.ready = true; }
      else if (change === "snapshot") { h.at(104); b.ready = true; b.snapshot = "7:9:0:15:1:0:0:1:1"; }
      else if (change === "body") { h.at(104); b.ready = true; await h.relog(b); }
      else if (change === "boot") { h.at(104); b.ready = true; h.P().jobs.get(9)!.boot = "22222222-2222-4222-8222-222222222222"; }
      else h.at(115);
      h.wake();
      await h.settle();
      expect(h.counts.claims + h.counts.queued).toBe(0);
      expect(h.P().pending).toBe(0);
    });
  }

  test("failed claims are not retried; a rejected post-claim dispatch is not rearmed", async () => {
    let s = await accepted();
    s.h.replies["/claim"] = () => ({ status: 409, json: {} });
    s.b.ready = false;
    await s.accept();
    s.b.ready = true;
    s.h.at(104);
    s.h.wake();
    await s.h.settle();
    s.h.at(105);
    s.h.wake();
    await s.h.settle();
    expect(s.h.counts.claims).toBe(1);
    expect(s.h.counts.queued + s.h.P().pending).toBe(0);

    s = await accepted();
    const claim = s.h.delay("/claim");
    await s.accept();
    s.b.ready = false;
    claim.resolve({ status: 200, json: { action: "queue_warsong" } });
    await s.h.settle();
    s.b.ready = true;
    s.h.at(104);
    s.h.wake();
    await s.h.settle();
    expect(s.h.counts.claims).toBe(1);
    expect(s.h.counts.queued + s.h.P().pending).toBe(0);
    expect(s.h.posts.find((p) => p.path === "/receipt")!.body.outcome).toBe("rejected");
  });

  test("no server deadline means immediate-only; an unbounded or invalid deadline fails closed", async () => {
    for (const deadline of [NONE, 999_999_999_999_999, 114_999.5, 1e15, "115000", 0, 99_999]) {
      const { h, b, accept } = await accepted(deadline);
      if (deadline === NONE || deadline === 999_999_999_999_999) b.ready = false;
      await accept();
      expect(h.P().pending).toBe(0);
      expect(h.counts.claims).toBe(0);
    }
  });

  test("the earlier of the server deadline and the job deadline", async () => {
    const { h, b, accept } = await accepted(165_000);
    b.ready = false;
    await accept(150);
    expect(h.P().jobs.get(9)!.claimDeadline).toBe(160_000);
    h.at(160);
    b.ready = true;
    h.wake();
    await h.settle();
    expect(h.P().pending).toBe(0);
    expect(h.counts.claims).toBe(0);
  });
});

describe("soul_pvp_recovery_test", () => {
  async function recovering() {
    const h = await harness();
    const b = await h.add(9);
    b.ready = false;
    const old = { id: "previous-attempt", actor: { guid: 9, name: "Body9", generation: 1 }, snapshot: "old", outcome: "unknown" };
    h.P().active.set(9, old as never);
    h.P().cooldown.set(9, 1000);
    return { h, b, old };
  }

  test("idle recovery runs without new-match readiness or model budget", async () => {
    const { h } = await recovering();
    const d = h.delay("/pvp-idle");
    expect(await request(h.ctx, h.player(9), 100)).toBe(true);
    expect(h.counts.idles).toBe(1);
    d.resolve({ status: 200, json: {} });
    await h.settle();
    expect(h.P().active.has(9)).toBe(false);
    expect(h.P().pending + h.counts.decides + h.counts.claims + h.counts.queued).toBe(0);
    expect(h.P().cooldown.get(9)).toBe(1000);
    expect(await request(h.ctx, h.player(9), 101)).toBe(false);
    h.at(131);
    expect(await request(h.ctx, h.player(9), 131)).toBe(true);
    await h.settle();
    expect(h.counts.idles).toBe(2);
    expect(h.counts.decides).toBe(0);
  });

  test("only a fresh eligible opportunity asks for consent", async () => {
    for (const reason of ["unready", "model_backoff", "eligible"] as const) {
      const { h, b } = await recovering();
      h.P().cooldown.set(9, reason === "model_backoff" ? 1000 : 0);
      b.ready = reason !== "unready";
      expect(await request(h.ctx, h.player(9), 100)).toBe(true);
      await h.settle();
      expect(h.P().active.has(9)).toBe(reason === "eligible");
      expect(h.counts.decides).toBe(reason === "eligible" ? 1 : 0);
      expect(h.counts.claims).toBe(reason === "eligible" ? 1 : 0);
    }
  });

  for (const change of ["failed", "timeout", "body", "boot", "publisher", "snapshot", "busy", "replacement"] as const) {
    test(`${change} cannot settle a different actor or job`, async () => {
      const { h, b } = await recovering();
      const d = h.delay("/pvp-idle");
      expect(await request(h.ctx, h.player(9), 100)).toBe(true);
      if (change === "timeout") h.at(160);
      else if (change === "body") await h.relog(b);
      else if (change === "boot") h.P().jobs.get(9)!.boot = "22222222-2222-4222-8222-222222222222";
      else if (change === "publisher") h.ctx.state<{ ready: boolean }>("native-sessions", () => ({ ready: false })).ready = false;
      else if (change === "snapshot") b.snapshot = "7:9:0:15:0:18:0:1:1";
      else if (change === "busy") b.idle = false;
      else if (change === "replacement") h.P().active.set(9, { id: "replacement" } as never);
      const expected = h.P().active.get(9);
      d.resolve({ status: change === "failed" ? 409 : 200, json: {} });
      await h.settle();
      expect(h.P().active.get(9)).toBe(expected);
      expect(h.P().pending + h.counts.decides + h.counts.queued).toBe(0);
    });
  }

  test("queued, active or pending bodies are never idle; concurrency and outstanding reports are bounded", async () => {
    let s = await recovering();
    s.b.idle = false;
    expect(await request(s.h.ctx, s.h.player(9), 100)).toBe(false);
    expect(s.h.counts.idles).toBe(0);
    s = await recovering();
    s.h.P().pending = 2;
    expect(await request(s.h.ctx, s.h.player(9), 100)).toBe(false);
    s = await recovering();
    (s.h.P().active.get(9) as unknown as { reporting: object }).reporting = { deadline: 1e9 };
    expect(await request(s.h.ctx, s.h.player(9), 100)).toBe(false);
  });
});

describe("warsong on the engine", () => {
  test("readers parse the engine's rows; the lease is the decision, fenced by the opportunity snapshot", async () => {
    const e = new FakeEngine(100_000);
    const opportunity = { available: true, snapshot: "7:9:0:15:0:0:0:1:44", bracket: BRACKET };
    e.readers.warsong_opportunity = () => opportunity;
    e.readers.warsong_idle = () => ({ idle: true, snapshot: "7:9:0:15:0:0:0:1:44", bracket: BRACKET });
    e.readers.warsong_progress = (params) => params?.snapshot === "7:9:0:15:0:0:0:1:44"
      ? { in_battleground: true, instance_id: 17, phase: "entered", native_score: { character_guid: 9 } } : { in_battleground: false };
    e.startResult = () => ({ ok: true, data: { admitted: true, native_reason: "native_queue_joined", immediate: true } });
    await e.boot([{ guid: 9, generation: 2, native: 7 }]);
    const actor = { guid: 9, name: "Body9", generation: 2 };
    const ctx = e.ctx;
    const run = async <T>(p: Promise<T>) => { await e.pump(); return p; };
    expect(await run(engineNative.idle(ctx, actor))).toBe("7:9:0:15:0:0:0:1:44");
    expect(await run(engineNative.opportunity(ctx, actor))).toEqual({ snapshot: "7:9:0:15:0:0:0:1:44", bracket: BRACKET });
    expect(await run(engineNative.progress(ctx, actor, "7:9:0:15:0:0:0:1:44")))
      .toEqual({ instance_id: 17, phase: "entered", native_score: { character_guid: 9 } });
    expect(await run(engineNative.progress(ctx, actor, "other"))).toBeNull();
    expect(e.observes.at(-1)).toEqual({ kinds: ["warsong_progress"], params: { snapshot: "other" } });
    const id = "00000064-0001-4000-8000-000000000009";
    expect(await run(engineNative.queue(ctx, actor, id, "7:9:0:15:0:0:0:1:44"))).toBe(true);
    const started = e.started.at(-1)!;
    expect(started).toMatchObject({ lease_id: id, adapter: "warsong_queue", params: { decision_id: id } });
    expect(started.fence).toMatchObject({ boot_id: BOOT, guid: 9, generation: 2, native_generation: 7, snapshot: "7:9:0:15:0:0:0:1:44" });
    // Absent opportunity, refused queue, a denied start and a changed login are rejections.
    e.readers.warsong_opportunity = () => ({ available: false, bracket: BRACKET });
    expect(await run(engineNative.opportunity(ctx, actor))).toBeNull();
    e.startResult = () => ({ ok: true, data: { admitted: true, native_reason: "native_queue_refused", immediate: true } });
    expect(await run(engineNative.queue(ctx, actor, "00000064-0002-4000-8000-000000000009", "s"))).toBe(false);
    e.startResult = () => ({ ok: false, error: "snapshot_mismatch" });
    expect(await run(engineNative.queue(ctx, actor, "00000064-0003-4000-8000-000000000009", "s"))).toBe(false);
    const before = e.started.length;
    expect(await run(engineNative.queue(ctx, { ...actor, generation: 3 }, "00000064-0004-4000-8000-000000000009", "s"))).toBe(false);
    expect(e.started.length).toBe(before);
  });

  test("continuous life: no quest lease for a protected or due pilot body", async () => {
    const h = await harness();
    await h.add(9);
    await h.add(12);
    const cohort = parseCohort("9", "");
    expect(warsongGuard(h.ctx, 12, cohort)).toBe(false);
    // Due inside the bracket (the bracket is unknown until the engine reports it, so it is assumed).
    expect(warsongGuard(h.ctx, 9, cohort)).toBe(true);
    h.P().bracket = { ...BRACKET, min_level: 20, max_level: 29 };
    expect(warsongGuard(h.ctx, 9, cohort)).toBe(false);
    h.P().bracket = BRACKET;
    h.P().cooldown.set(9, 1000);
    expect(warsongGuard(h.ctx, 9, cohort)).toBe(false);
    h.P().active.set(9, {} as never);
    expect(warsongGuard(h.ctx, 9, cohort)).toBe(true);
    h.P().active.clear();
    await h.e.send([{ kind: "world.snapshot", bots: [
      { guid: 9, name: "Body9", is_bot: true, generation: 1, team: 0, level: 15 },
      { guid: 12, name: "Body12", is_bot: true, generation: 1, team: 0, level: 15, in_bg_queue: true }],
      humans: [], creatures: [] }]);
    expect(warsongGuard(h.ctx, 12, cohort)).toBe(true);
    // The registered hub guard reads the same environment (set only now, so no world update started a job).
    process.env.AI_MMO_SOUL_PVP_ALLIANCE_GUIDS = "9";
    const guard = lifeHub.questGuards.at(-1)!;
    expect(guard(h.ctx, { player: h.player(9), online: true, generation: 1, native_generation: 7, observed_ms: 0 })).toBe(false);
    h.P().jobs.set(9, {} as never);
    expect(guard(h.ctx, { player: h.player(9), online: true, generation: 1, native_generation: 7, observed_ms: 0 })).toBe(true);
    h.P().jobs.clear();
  });

  test("tick scans online cohort bodies of their own team only", async () => {
    const h = await harness();
    await h.add(9, 0);
    await h.add(11, 1);
    await tick(h.ctx, 100, parseCohort("9,11", ""));
    await h.settle();
    expect(h.posts.filter((p) => p.path === "/pvp-idle").map((p) => p.body.character_guid)).toEqual([9]);
  });
});
