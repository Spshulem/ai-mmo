// Bounded, independently chosen Warsong participation (F18) on protocol v2: the
// Forever home of lua/scripts/07_soul_pvp.lua, ported decision for decision. No
// global refill toggle, generated chat, synthetic opponents, rewards, or deletion
// of trial evidence.
//
// Every 15 s the cohort (AI_MMO_SOUL_PVP_ALLIANCE_GUIDS / _HORDE_GUIDS, at most ten
// a side) is scanned. A body first proves native absence of any earlier attempt
// (warsong_idle -> /soul/authority/pvp-idle, which also retires durable attempts
// after a restart); only then, with a fresh native opportunity
// (warsong_opportunity), does its soul decide (/decide, channel activity). An
// accepted choice is claimed once (/claim) and dispatched once (lease
// warsong_queue: the engine's one durable attempt per decision through the normal
// battleground queue), and the dispatch receipt (/receipt) is reported. Entry and
// completion are native observations (warsong_progress, the scoreboard witness)
// posted to /pvp-progress, with the persisted battleground statistics row as the
// fallback receipt. Evidence calls can be retried; the queue never is.
//
// The engine owns the reflexes (readiness, snapshot fences, the durable marker,
// the queue call, the PlayerbotV2 queue gate). 3.3.5 keeps its Lua orchestration:
// its adapter never hands "warsong" to the sidecar, so this controller stays idle there.

import { activityDescriber } from "../soul-activity.ts";
import { capture, currentPlayer, resolve, type ActorRef } from "../chat-runtime.ts";
import { lifeHub, hubBoot } from "../continuous-life.ts";
import { featureRoutes } from "../feature-routes.ts";
import type { PlayerRef } from "../protocol.ts";
import { callRoute, type AdapterContext, type Controller } from "../runtime.ts";
import { AdapterActionError, fenceFor, lease, observe } from "../v2.ts";
import { worldView } from "../world-state.ts";

export const WARSONG_POLL_S = 15;
export const WARSONG_MAX_PENDING = 2;
export const WARSONG_JOB_S = 60;
const MAX_PLAYERS = 3200;
const CONTEXT_LIMIT = 4000;
const QUEUE_FENCE_MS = 10_000;

export const WARSONG_MESSAGE =
  "A native Warsong queue opportunity is available. Decide whether you want to play one match or continue your current work.";

/** Forever's Warsong pilot bracket as the engine read it from PVPDifficulty / BattlemasterList. */
export interface WarsongBracket {
  map_id: number;
  bracket_id: number;
  min_level: number;
  max_level: number;
  min_players_per_team: number;
  max_players_per_team: number;
}

export interface WarsongOpportunity {
  snapshot: string;
  bracket: WarsongBracket;
}

export interface WarsongProgress {
  instance_id: number;
  phase: "entered" | "completed";
  native_score?: Record<string, unknown>;
}

/** The engine's readers and the one-shot queue (AiSoulWarsong.cpp); tests replace it. */
export interface WarsongNative {
  /** ReadSoulWarsongIdle: the snapshot, or null (not idle, body gone, reader refused). */
  idle(ctx: AdapterContext, actor: ActorRef): Promise<string | null>;
  /** ReadSoulWarsongOpportunity. */
  opportunity(ctx: AdapterContext, actor: ActorRef): Promise<WarsongOpportunity | null>;
  /** ReadSoulWarsongProgress(snapshot): the body's Warsong battleground, or null. */
  progress(ctx: AdapterContext, actor: ActorRef, snapshot: string): Promise<WarsongProgress | null>;
  /** QueueSoulWarsong(id, snapshot): true issued, false rejected; throws when the outcome is unknown. */
  queue(ctx: AdapterContext, actor: ActorRef, id: string, snapshot: string): Promise<boolean>;
}

export type WarsongPost = (path: string, body: Record<string, unknown>) => Promise<{ status: number; json: any }>;

const integer = (v: unknown, min: number, max: number): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;

function bracketOf(row: Record<string, unknown> | undefined): WarsongBracket | null {
  const b = row?.bracket as Record<string, unknown> | undefined;
  if (!b || !integer(b.map_id, 1, 0xffffffff) || !integer(b.min_level, 1, 255) || !integer(b.max_level, 1, 255) ||
      b.min_level > b.max_level) return null;
  return {
    map_id: b.map_id, bracket_id: integer(b.bracket_id, 0, 255) ? b.bracket_id : 0,
    min_level: b.min_level, max_level: b.max_level,
    min_players_per_team: integer(b.min_players_per_team, 0, 255) ? b.min_players_per_team : 0,
    max_players_per_team: integer(b.max_players_per_team, 0, 255) ? b.max_players_per_team : 0,
  };
}

async function read(ctx: AdapterContext, actor: ActorRef, kind: string, params?: Record<string, unknown>) {
  try {
    return (await observe(ctx, actor.guid, actor.generation, [kind], params))[kind] ?? null;
  } catch (err) {
    if (!(err instanceof AdapterActionError)) console.error("[warsong] observe failed:", err);
    return null;
  }
}

export const engineNative: WarsongNative = {
  async idle(ctx, actor) {
    const row = await read(ctx, actor, "warsong_idle");
    return row && row.idle === true && typeof row.snapshot === "string" ? row.snapshot : null;
  },
  async opportunity(ctx, actor) {
    const row = await read(ctx, actor, "warsong_opportunity");
    const bracket = bracketOf(row ?? undefined);
    return row && row.available === true && typeof row.snapshot === "string" && bracket
      ? { snapshot: row.snapshot, bracket } : null;
  },
  async progress(ctx, actor, snapshot) {
    const row = await read(ctx, actor, "warsong_progress", { snapshot });
    if (!row || row.in_battleground !== true || !integer(row.instance_id, 1, 0xffffffff) ||
        (row.phase !== "entered" && row.phase !== "completed")) return null;
    const score = row.native_score;
    return {
      instance_id: row.instance_id, phase: row.phase,
      ...(score && typeof score === "object" ? { native_score: score as Record<string, unknown> } : {}),
    };
  },
  async queue(ctx, actor, id, snapshot) {
    const fence = fenceFor(ctx, actor.guid, { ttl_ms: QUEUE_FENCE_MS, snapshot });
    // QueueSoulWarsong refuses a changed body; no fence means no native attempt.
    if (!fence || fence.generation !== actor.generation) return false;
    const handle = lease(ctx, { adapter: "warsong_queue", fence, params: { decision_id: id }, lease_id: id });
    const admission = await handle.admitted;
    if (!admission.ok) {
      // The start may have reached the engine: the attempt is uncertain, never retried.
      if (admission.error === "timeout") throw new Error("warsong_queue_unacknowledged");
      return false;
    }
    return admission.native_reason === "native_queue_joined";
  },
};

const enginePost: WarsongPost = (path, body) => callRoute(featureRoutes.soulAuthority, path, body);

let native: WarsongNative = engineNative;
let post: WarsongPost = enginePost;

/** Tests: replace the engine readers/queue and the authority transport. */
export function setWarsongIo(next: { native?: WarsongNative; post?: WarsongPost }): () => void {
  const prior = { native, post };
  if (next.native) native = next.native;
  if (next.post) post = next.post;
  return () => {
    native = prior.native;
    post = prior.post;
  };
}

// ---------- cohort -----------------------------------------------------------

/** 07_soul_pvp.lua parse(): both lists or neither; at most ten distinct ids a side. */
export function parseCohort(alliance: string | undefined, horde: string | undefined): Map<number, number> {
  const cohort = new Map<number, number>();
  const parse = (value: string | undefined, team: number): boolean => {
    if (!value) return true;
    let n = 0;
    for (const term of `${value},`.split(",").slice(0, -1)) {
      const id = /^\d+$/.test(term) ? Number(term) : null;
      if (id === null || id < 1 || id > 4294967295 || cohort.has(id)) return false;
      n += 1;
      if (n > 10) return false;
      cohort.set(id, team);
    }
    return true;
  };
  if (!parse(alliance, 0) || !parse(horde, 1)) return new Map();
  return cohort;
}

export function warsongCohort(env: Record<string, string | undefined> = process.env): Map<number, number> {
  return parseCohort(env.AI_MMO_SOUL_PVP_ALLIANCE_GUIDS, env.AI_MMO_SOUL_PVP_HORDE_GUIDS);
}

// ---------- state ------------------------------------------------------------

type Stage = "checking" | "checked" | "deciding" | "decided" | "accepted" | "claiming" | "claimed";
type Outcome = "issued" | "rejected" | "unknown";

export interface WarsongJob {
  stage: Stage;
  id: string;
  actor: ActorRef;
  snapshot: string;
  /** Absolute job deadline (seconds). */
  deadline: number;
  boot: string;
  generation: number;
  claimDeadline?: number | null;
  outcome?: Outcome;
  receiptPending?: boolean;
  reporting?: { deadline: number } | undefined;
  entered?: boolean;
  instanceId?: number;
  nextReconcile?: number;
  finish(): void;
}

export interface WarsongState {
  pending: number;
  jobs: Map<number, WarsongJob>;
  active: Map<number, WarsongJob>;
  cooldown: Map<number, number>;
  recoveryCooldown: Map<number, number>;
  reconciledBoot: Map<number, string>;
  sequence: number;
  cursor: number;
  nextPoll: number;
  nextAdvance: number;
  ticking: boolean;
  bracket: WarsongBracket | null;
  announced: boolean;
}

export function warsongState(ctx: AdapterContext): WarsongState {
  return ctx.state<WarsongState>("warsong", () => ({
    pending: 0, jobs: new Map(), active: new Map(), cooldown: new Map(), recoveryCooldown: new Map(),
    reconciledBoot: new Map(), sequence: 0, cursor: 0, nextPoll: 0, nextAdvance: 0, ticking: false, bracket: null,
    announced: false,
  }));
}

const nowS = (ctx: AdapterContext) => Math.floor(ctx.now() / 1000);
const hex = (n: number, width: number) => Math.floor(n).toString(16).padStart(width, "0").slice(-width);

/** soul_pvp.active[guid].entered (09_continuous_social_callout.lua's PvP job pass). */
export function inPvpJob(ctx: AdapterContext, guid: number): boolean {
  return warsongState(ctx).active.get(guid)?.entered === true;
}

// 07_soul_pvp.lua claim_deadline(): the sidecar's existing ready deadline, never a new or renewed consent.
export function claimDeadline(body: Record<string, unknown> | null, jobDeadlineS: number, now: number): number | null {
  const deadline = body?.claim_expires_at_ms;
  if (!integer(deadline, 0, Number.MAX_SAFE_INTEGER) || deadline <= now * 1000 || deadline > (now + 16) * 1000) return null;
  return Math.min(deadline, jobDeadlineS * 1000);
}

// ---------- evidence ---------------------------------------------------------

// Evidence calls can be retried, but a delayed callback must not settle a
// replacement call or revive an expired decision. Never retry queue packets.
function report(ctx: AdapterContext, guid: number, job: WarsongJob, path: string, payload: Record<string, unknown>,
  success: () => void): void {
  const P = warsongState(ctx);
  const token = { deadline: nowS(ctx) + 60 };
  job.reporting = token;
  ctx.background("warsong-report", async (bg) => {
    let status = 0;
    try {
      status = (await post(path, payload)).status;
    } catch {
      status = 0;
    }
    if (P.active.get(guid) !== job || job.reporting !== token) return;
    job.reporting = undefined;
    if (nowS(bg) < token.deadline && status === 200) success();
  });
}

function receipt(ctx: AdapterContext, guid: number, job: WarsongJob, outcome: Outcome): void {
  job.outcome = outcome;
  job.receiptPending = true;
  report(ctx, guid, job, "/receipt", { decision_id: job.id, character_guid: guid, player_guid: guid, outcome },
    () => { job.receiptPending = false; });
}

// ---------- request ----------------------------------------------------------

/** P.request: start one bounded job for a cohort body. True when a job started. */
export async function request(ctx: AdapterContext, p: PlayerRef, now: number): Promise<boolean> {
  const P = warsongState(ctx);
  const guid = p.guid;
  const blocked = () => P.pending >= WARSONG_MAX_PENDING || P.jobs.has(guid) || !!P.active.get(guid)?.reporting ||
    (P.recoveryCooldown.get(guid) ?? 0) > now;
  if (blocked()) return false;
  const boot = hubBoot(ctx);
  if (!boot) return false;
  const actor = capture(p);
  const snapshot = await native.idle(ctx, actor);
  if (!snapshot || blocked() || hubBoot(ctx) !== boot || !resolve(ctx, actor)) return false;
  P.sequence += 1;
  const id = `${hex(now, 8)}-${hex(P.sequence % 65536, 4)}-4000-8000-${hex(guid, 12)}`;
  const job: WarsongJob = {
    stage: "checking", id, actor, snapshot, deadline: now + WARSONG_JOB_S, boot, generation: actor.generation,
    finish: () => {
      if (P.jobs.get(guid) === job) {
        P.jobs.delete(guid);
        P.pending -= 1;
      }
    },
  };
  const prior = P.active.get(guid);
  P.jobs.set(guid, job);
  P.pending += 1;
  P.recoveryCooldown.set(guid, now + 30);
  ctx.background("warsong-job", (bg) => run(bg, guid, job, prior));
  return true;
}

function live(ctx: AdapterContext, guid: number, job: WarsongJob): boolean {
  if (nowS(ctx) >= job.deadline) {
    job.finish();
    return false;
  }
  return warsongState(ctx).jobs.get(guid) === job;
}

function sameNative(ctx: AdapterContext, job: WarsongJob): boolean {
  return hubBoot(ctx) === job.boot;
}

/** current(): the live body whose native opportunity still equals the job's snapshot. */
async function current(ctx: AdapterContext, guid: number, job: WarsongJob): Promise<{ body: PlayerRef; bracket: WarsongBracket } | null> {
  if (!live(ctx, guid, job) || !resolve(ctx, job.actor) || !sameNative(ctx, job)) return null;
  const observed = await native.opportunity(ctx, job.actor);
  const body = resolve(ctx, job.actor);
  if (!live(ctx, guid, job) || !body || !sameNative(ctx, job) || !observed || observed.snapshot !== job.snapshot) return null;
  warsongState(ctx).bracket = observed.bracket;
  return { body, bracket: observed.bracket };
}

async function currentIdle(ctx: AdapterContext, guid: number, job: WarsongJob): Promise<boolean> {
  if (!live(ctx, guid, job) || !resolve(ctx, job.actor) || !sameNative(ctx, job)) return false;
  const observed = await native.idle(ctx, job.actor);
  return live(ctx, guid, job) && !!resolve(ctx, job.actor) && sameNative(ctx, job) && observed === job.snapshot;
}

async function send(path: string, body: Record<string, unknown>): Promise<{ status: number; json: any }> {
  try {
    return await post(path, body);
  } catch {
    return { status: 0, json: null };
  }
}

async function run(ctx: AdapterContext, guid: number, job: WarsongJob, prior: WarsongJob | undefined): Promise<void> {
  const P = warsongState(ctx);
  // Reconcile the native absence before asking for another choice. This also
  // recovers durable attempts after the sidecar lost its in-memory active table.
  // The independent native idle reader excludes queued and active matches,
  // without requiring a new-match opportunity. Never infer absence from elapsed
  // time alone or spend model budget here.
  const idle = await send("/pvp-idle", {
    character_guid: guid, boot_id: job.boot, observed_ms: nowS(ctx) * 1000,
    snapshot: job.snapshot, source: "native_warsong_idle",
  });
  if (!live(ctx, guid, job) || job.stage !== "checking") return;
  job.stage = "checked";
  if (idle.status !== 200 || !(await currentIdle(ctx, guid, job))) return job.finish();
  if (P.active.get(guid) !== prior) return job.finish();
  P.active.delete(guid);
  P.reconciledBoot.set(guid, job.boot);
  // Reconciliation is not consent: normal model backoff and every native
  // opportunity/claim/dispatch gate still govern any new match.
  if ((P.cooldown.get(guid) ?? 0) > nowS(ctx)) return job.finish();
  const fresh = await current(ctx, guid, job);
  if (!fresh) return job.finish();
  await decide(ctx, guid, job, fresh.body, fresh.bracket);
}

/** Forever's match size from the battleground template (3.3.5's prompt names its configured 5v5). */
export function teamSizes(b: WarsongBracket): string {
  if (b.min_players_per_team < 1 || b.max_players_per_team < b.min_players_per_team) return "";
  return `A match starts once each team has at least ${b.min_players_per_team} players (at most ${b.max_players_per_team} per team). `;
}

async function decide(ctx: AdapterContext, guid: number, job: WarsongJob, body: PlayerRef, bracket: WarsongBracket): Promise<void> {
  const P = warsongState(ctx);
  job.stage = "deciding";
  P.cooldown.set(guid, nowS(ctx) + 900);
  const describe = activityDescriber(ctx);
  let activity = "unavailable";
  if (describe) {
    try {
      activity = await describe(ctx, body);
    } catch {
      activity = "unavailable";
    }
  }
  const res = await send("/decide", {
    decision_id: job.id, character_guid: guid, player_guid: guid, channel: "activity", snapshot: job.snapshot,
    message: WARSONG_MESSAGE,
    context: ("Source: native eligibility, not player demand or an invitation. Queue time, opponents and completion are unknown. " +
      teamSizes(bracket) + "Current activity: " + activity).slice(0, CONTEXT_LIMIT),
    options: [{
      action: "queue_warsong",
      description: `Attempt a solo queue for one Warsong Gulch match in the level ${bracket.min_level}-${bracket.max_level} bracket. ` +
        "Native Playerbots executes queue/entry and combat; this is not consent to subsequent matches.",
    }],
  });
  if (!live(ctx, guid, job) || job.stage !== "deciding") return;
  job.stage = "decided";
  const json = res.json && typeof res.json === "object" ? res.json as Record<string, unknown> : null;
  if (res.status !== 200 || json?.choice !== "accept" || json?.action !== "queue_warsong") {
    if (res.status === 0) P.cooldown.set(guid, nowS(ctx) + 60);
    return job.finish();
  }
  job.claimDeadline = claimDeadline(json, job.deadline, nowS(ctx));
  if (json && "claim_expires_at_ms" in json && !job.claimDeadline) return job.finish();
  job.stage = "accepted";
  // P.advance: an accepted job retries readiness once a second until claimed, finished or out of its window.
  while ((await advance(ctx, guid, job)) === "wait") await ctx.sleep(1000);
}

/** job.advance(): one readiness check of an accepted job, then at most one claim and one native dispatch. */
async function advance(ctx: AdapterContext, guid: number, job: WarsongJob): Promise<"wait" | "done"> {
  const P = warsongState(ctx);
  if (!live(ctx, guid, job) || job.stage !== "accepted") return "done";
  if (job.claimDeadline && ctx.now() >= job.claimDeadline) {
    job.finish();
    return "done";
  }
  if (!resolve(ctx, job.actor) || !sameNative(ctx, job)) {
    job.finish();
    return "done";
  }
  const observed = await native.opportunity(ctx, job.actor);
  if (!live(ctx, guid, job) || job.stage !== "accepted") return "done";
  if (!resolve(ctx, job.actor) || !sameNative(ctx, job)) {
    job.finish();
    return "done";
  }
  if (observed?.snapshot !== job.snapshot) {
    // No authority exists yet. A transient busy/load condition may recover
    // inside this original window, but changed scope ends the attempt and a
    // missing deadline cannot authorize waiting.
    if (observed !== null || !job.claimDeadline) {
      job.finish();
      return "done";
    }
    return "wait";
  }
  job.stage = "claiming"; // one attempt; never retry a failed/uncertain claim
  const claim = await send("/claim", { decision_id: job.id, character_guid: guid, player_guid: guid, snapshot: job.snapshot });
  if (!live(ctx, guid, job) || job.stage !== "claiming") return "done";
  job.stage = "claimed";
  const fresh = await current(ctx, guid, job);
  if (claim.status !== 200 || claim.json?.action !== "queue_warsong") {
    job.finish();
    return "done";
  }
  if (!fresh) {
    P.active.set(guid, job);
    P.reconciledBoot.delete(guid);
    receipt(ctx, guid, job, "rejected");
    job.finish();
    return "done";
  }
  let outcome: Outcome;
  try {
    outcome = (await native.queue(ctx, job.actor, job.id, job.snapshot)) ? "issued" : "rejected";
  } catch {
    outcome = "unknown";
  }
  P.active.set(guid, job);
  P.reconciledBoot.delete(guid);
  receipt(ctx, guid, job, outcome);
  console.log(`[ai-mmo] soul_pvp queue_dispatch=${outcome}`);
  job.finish();
  return "done";
}

/** P.advance: retire jobs past their absolute deadline (accepted jobs drive their own retries). */
export function advanceJobs(ctx: AdapterContext, now: number): void {
  for (const job of [...warsongState(ctx).jobs.values()]) if (now >= job.deadline) job.finish();
}

// ---------- observation ------------------------------------------------------

/** P.observe: retry evidence only, never the native queue operation. */
export async function observeJob(ctx: AdapterContext, guid: number, job: WarsongJob): Promise<void> {
  const P = warsongState(ctx);
  if (job.reporting) {
    if (nowS(ctx) < job.reporting.deadline) return;
    job.reporting = undefined;
  }
  if (job.receiptPending) {
    report(ctx, guid, job, "/receipt", { decision_id: job.id, character_guid: guid, player_guid: guid, outcome: job.outcome },
      () => { job.receiptPending = false; });
    return;
  }
  if (job.outcome === "rejected") {
    P.active.delete(guid);
    return;
  }
  const body = resolve(ctx, job.actor);
  const progress = body ? await native.progress(ctx, job.actor, job.snapshot) : null;
  if (P.active.get(guid) !== job || job.reporting) return;
  if (!progress) {
    // WAIT_LEAVE can be shorter than the observation interval. Once exact native
    // entry is recorded, let the sidecar verify the durable native PvP
    // participant receipt. A missing receipt remains unresolved.
    const now = nowS(ctx);
    if (job.entered && job.instanceId && (job.nextReconcile ?? 0) <= now) {
      job.nextReconcile = now + 30;
      report(ctx, guid, job, "/pvp-progress", {
        decision_id: job.id, character_guid: guid, player_guid: guid, snapshot: job.snapshot,
        source: "native_pvpstats", instance_id: job.instanceId, phase: "completed",
      }, () => {
        P.active.delete(guid);
        P.cooldown.set(guid, nowS(ctx) + 900);
        console.log("[ai-mmo] soul_pvp native_match_receipt_observed=1");
      });
    }
    return;
  }
  const phase = job.entered ? progress.phase : "entered";
  if (phase === "entered" && job.entered) return;
  let witness: Record<string, unknown> | undefined;
  const score = progress.native_score;
  const fresh = body ? resolve(ctx, job.actor) : null;
  if (score && score.phase === phase && score.character_guid === guid && hubBoot(ctx) === job.boot &&
      fresh && (fresh.generation ?? 0) === job.generation) {
    // Copy: never mutate the cached native evidence. Nonterminal observations
    // omit a winner; the schema requires a real winner/draw value at completion.
    witness = { ...score, boot_id: job.boot, actor_generation: job.generation };
  }
  report(ctx, guid, job, "/pvp-progress", {
    decision_id: job.id, character_guid: guid, player_guid: guid, snapshot: job.snapshot,
    source: "native_bg_snapshot", instance_id: progress.instance_id, phase,
    ...(witness ? { native_witness: witness } : {}),
  }, () => {
    if (phase === "entered") {
      job.entered = true;
      job.instanceId = progress.instance_id;
    } else {
      P.active.delete(guid);
      P.cooldown.set(guid, nowS(ctx) + 900);
      console.log("[ai-mmo] soul_pvp native_match_end_observed=1");
    }
  });
}

// ---------- tick -------------------------------------------------------------

/** P.tick: observe active attempts, then scan the cohort for at most two new jobs. */
export async function tick(ctx: AdapterContext, now: number, cohort: Map<number, number> = warsongCohort()): Promise<void> {
  const P = warsongState(ctx);
  advanceJobs(ctx, now);
  for (const [guid, job] of [...P.active]) {
    try {
      await observeJob(ctx, guid, job);
    } catch (err) {
      console.error("[warsong] observe failed:", err);
    }
  }
  const guids = [...cohort.keys()];
  const total = Math.min(guids.length, MAX_PLAYERS);
  for (let i = 0; i < total; i++) {
    P.cursor = (P.cursor % total) + 1;
    const guid = guids[P.cursor - 1]!;
    try {
      const p = currentPlayer(ctx, guid);
      if (!p || !p.is_bot || p.team !== cohort.get(guid)) continue;
      const boot = hubBoot(ctx);
      const wanted = P.active.has(guid) || P.reconciledBoot.get(guid) !== (boot ?? undefined) ||
        ((P.cooldown.get(guid) ?? 0) <= now && (await native.opportunity(ctx, capture(p))) !== null);
      if (wanted) await request(ctx, p, now);
    } catch {
      console.log("[ai-mmo] soul_pvp candidate_unavailable=1");
    }
    if (P.pending >= WARSONG_MAX_PENDING) break;
  }
}

// ---------- continuous-life guard ---------------------------------------------

/**
 * 13_continuous_quest_execution.lua pvp_protected / pvp_ready_pilot: a quest lease is not claimed for a body
 * with a PvP job, a battleground queue, or a cohort body whose next Warsong choice is due inside the pilot bracket.
 */
export function warsongGuard(ctx: AdapterContext, guid: number, cohort: Map<number, number> = warsongCohort()): boolean {
  const P = warsongState(ctx);
  if (P.jobs.has(guid) || P.active.has(guid)) return true;
  const bot = worldView(ctx).current.bots.find((b) => b.guid === guid);
  if (bot && (bot.in_bg_queue === true || bot.bg_queued === true)) return true;
  const p = currentPlayer(ctx, guid);
  if (!p || cohort.get(guid) !== p.team) return false;
  // Until the engine has reported its bracket, every cohort body counts as inside it (fail closed for the pilot).
  const b = P.bracket;
  const inBracket = !b || (p.level >= b.min_level && p.level <= b.max_level);
  return inBracket && (P.cooldown.get(guid) ?? 0) <= nowS(ctx);
}

lifeHub.questGuards.push((ctx, body) => ctx.has("warsong") && warsongCohort().size > 0 && warsongGuard(ctx, body.player.guid));

// ---------- controller ---------------------------------------------------------

export const warsongController: Controller<"world.snapshot"> = {
  name: "warsong",
  feature: "warsong",
  kinds: ["world.snapshot"],
  handle(ctx) {
    const cohort = warsongCohort();
    if (cohort.size === 0) return;
    const P = warsongState(ctx);
    if (!P.announced) {
      P.announced = true;
      console.log("[ai-mmo] soul_pvp loaded; independent_queue_choices=true; cohort_cap=20; world_update_recovery=true");
    }
    const now = nowS(ctx);
    // At most two accepted jobs; do not scan the population every update.
    if (now >= P.nextAdvance) {
      P.nextAdvance = now + 1;
      advanceJobs(ctx, now);
    }
    if (now < P.nextPoll || P.ticking) return;
    P.nextPoll = now + WARSONG_POLL_S;
    P.ticking = true;
    ctx.background("warsong-tick", async (bg) => {
      try {
        await tick(bg, now, cohort);
      } finally {
        P.ticking = false;
      }
    });
  },
};
