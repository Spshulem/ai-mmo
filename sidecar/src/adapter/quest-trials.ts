// The quest operator trials on protocol v2 (feature `quest_trials`; the 3.3.5 realm keeps its Lua):
//
//   03_quest_pair_trial.lua     AI_MMO_QUEST_PAIR_TRIAL=1: one persisted native invitation of a shared-quest pair
//   10_quest_opportunities.lua  LIVING_WORLD_QUEST_OPPORTUNITIES_ENABLED=1: one shared-quest proposal per boot
//   11_quest_commitments.lua    LIVING_WORLD_QUEST_COOPERATION_ENABLED=1: accept, accept, dispatch, invite, start
//   12_quest_execution.lua      LIVING_WORLD_QUEST_EXECUTION_TRIAL_ENABLED=1: the pair's quest focus and its evidence
//   13_quest_recovery.lua       LIVING_WORLD_NATIVE_EVIDENCE_ENABLED=1: resume observation of one reservation
//   14_quest_abandonment.lua    LIVING_WORLD_QUEST_ABANDON_TRIAL_ID: release one overdue unfocused reservation
//   15_quest_cancellation.lua   LIVING_WORLD_QUEST_CANCELLATION_TRIAL_ID: cancel the owned focus, acknowledge, release
//
// Native facts come from the engine's quest_pair / quest_counters readers; the native actions are group.invite,
// group.remove and the quest_pair_focus / quest_cancel leases (AiSoulQuest.cpp). Every durable step goes to the same
// living-world routes the 3.3.5 Lua posts to (in-process). One-shot claims are atomic directories on the persistent
// runtime-data volume (AI_MMO_TRIAL_MARKER_DIR, the 3.3.5 realm's /azerothcore/env/dist/logs).

import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { livingWorldCohortSouls } from "./cohort.ts";
import { knownSoulForBot, soulForBot } from "./bot-souls.ts";
import { capture, currentPlayer, resolve, type ActorRef } from "./chat-runtime.ts";
import { featureRoutes } from "./feature-routes.ts";
import { nativeSessionConfirmed, nativeSessionsReady } from "./controllers/native-sessions.ts";
import type { PlayerRef } from "./protocol.ts";
import { callRoute, type AdapterContext, type Controller } from "./runtime.ts";
import { activityPair, focusCatalog, inspectPair, revalidatePair, type PairCandidate } from "./quest-pairing.ts";
import { AdapterActionError, fenceFor, lease, observe } from "./v2.ts";
import { distance, worldView } from "./world-state.ts";

const env = (key: string) => process.env[key] ?? "";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** A `@commitment` focus has no native deadline on 3.3.5; on Forever its lease outlives the reservation's deadline by this. */
export const FOCUS_RETENTION_MS = 2 * 60 * 60 * 1000;

const nowS = (ctx: AdapterContext) => Math.floor(ctx.now() / 1000);

// ---------- shared pieces -----------------------------------------------------

/** The persistent marker directory (3.3.5: /azerothcore/env/dist/logs). */
export function markerRoot(): string {
  return env("AI_MMO_TRIAL_MARKER_DIR") || "/runtime-data/trial-markers";
}

/** Atomic one-shot claim: mkdir -m 700 (never deleted or rearmed). */
export const markers = {
  claim(name: string): boolean {
    try {
      mkdirSync(markerRoot(), { recursive: true, mode: 0o700 });
      mkdirSync(join(markerRoot(), name), { mode: 0o700 });
      return true;
    } catch {
      return false;
    }
  },
  /** Only ENOENT is absence; permission or I/O failures never authorize work. */
  absent(name: string): boolean {
    try {
      statSync(markerRoot());
    } catch {
      return false;
    }
    try {
      statSync(join(markerRoot(), name));
      return false;
    } catch (err) {
      return (err as { code?: string }).code === "ENOENT";
    }
  },
  append(path: string, line: string): boolean {
    try {
      appendFileSync(path, line);
      return true;
    } catch {
      return false;
    }
  },
  read(name: string): string | null {
    try {
      return readFileSync(join(markerRoot(), name), "utf8").slice(0, 65);
    } catch {
      return null;
    }
  },
};

/** The body facts of 12/14/15's snapshot functions (quest_counters). */
export interface Facts {
  character_guid: number;
  is_playerbot: boolean;
  in_world: boolean;
  alive: boolean;
  in_combat: boolean;
  team: number;
  map: number;
  instance: number;
  phase: number;
  x: number;
  y: number;
  z: number;
  group_id: number;
  group_members: number;
  group_leader: number;
  pending_group_invite: boolean;
  in_battleground: boolean;
  in_bg_queue: boolean;
  using_lfg: boolean;
  in_dungeon: boolean;
  quest_id?: number;
  quest_status?: "rewarded" | "complete" | "incomplete" | "absent";
  objective_counts?: Array<{ entry: number; count: number }>;
}

export async function factsOf(ctx: AdapterContext, p: PlayerRef, quest?: number): Promise<Facts | null> {
  try {
    const data = await observe(ctx, p.guid, p.generation ?? 0, ["quest_counters"], quest ? { quest_id: quest } : undefined);
    return (data.quest_counters as unknown as Facts) ?? null;
  } catch (err) {
    if (!(err instanceof AdapterActionError)) console.error("[adapter] quest trial observe failed:", err);
    return null;
  }
}

/** C.near(a, b, range): same team, map, instance and phase, within range. */
export function nearFacts(a: Facts, b: Facts, range: number): boolean {
  return a.team === b.team && a.map === b.map && a.instance === b.instance && a.phase === b.phase &&
    Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) <= range;
}

export function compatible(a: Facts, b: Facts): boolean {
  return a.team === b.team && a.map === b.map && a.instance === b.instance && a.phase === b.phase;
}

const enrolled = (soul: number | null): soul is number => !!soul && livingWorldCohortSouls().includes(soul);

async function soulOf(ctx: AdapterContext, guid: number): Promise<number | null> {
  return knownSoulForBot(ctx, guid) ?? (await soulForBot(ctx, guid));
}

/** The post() of 11/12: identical identity and payload retried on transport/service failure, three times within 14 s. */
export async function postWithRetry(ctx: AdapterContext, path: string, body: unknown): Promise<{ ok: boolean; json: any; status: number }> {
  const started = ctx.now();
  for (let attempt = 1; ; attempt++) {
    let status = 0;
    let json: any = null;
    try {
      const res = await callRoute(featureRoutes.livingWorld, path, body);
      status = res.status;
      json = res.json;
    } catch {
      status = 0;
    }
    if (status >= 200 && status < 300) return { ok: true, json, status };
    if ((status === 0 || status === 429 || status >= 500) && attempt < 3 && ctx.now() - started < 14_000) {
      await ctx.sleep(1000);
      continue;
    }
    return { ok: false, json, status };
  }
}

/** The one-attempt post() of 14/15 (status 200 only). */
async function postOnce(ctx: AdapterContext, path: string, body: unknown): Promise<{ ok: boolean; json: any }> {
  try {
    const res = await callRoute(featureRoutes.livingWorld, path, body);
    return { ok: res.status === 200, json: res.json };
  } catch {
    return { ok: false, json: null };
  }
}

/** a:GroupInvite(b) (acked). */
function groupInvite(ctx: AdapterContext, leader: number, member: number): Promise<boolean> {
  return new Promise((resolveInvite) => {
    ctx.emit({ kind: "group.invite", leader, member } as never, {
      ttl_ms: 10_000,
      onResult: (r) => resolveInvite(r.ok),
      onExpire: () => resolveInvite(false),
    });
  });
}

/** p:RemoveFromGroup() (acked). */
function groupRemove(ctx: AdapterContext, player: number): Promise<boolean> {
  return new Promise((resolveRemove) => {
    ctx.emit({ kind: "group.remove", player } as never, {
      ttl_ms: 10_000,
      onResult: (r) => resolveRemove(r.ok),
      onExpire: () => resolveRemove(false),
    });
  });
}

const n = (v: unknown) => (typeof v === "number" && Number.isSafeInteger(v) ? v : typeof v === "string" && /^\d+$/.test(v) ? Number(v) : undefined);

export interface TrialState {
  pair: { done: boolean; startAt: number; ticks: number; nextAt: number; leader?: number; member?: number; quest?: number; receipt?: string; outcomes: string[] };
  opportunities: { done: boolean; active: boolean; cursor: number; nextAt: number; commitment_id?: string };
  commitments: { done: boolean; outcome?: string };
  execution: { done: boolean; observationDone: boolean; outcome?: string };
  recovery: { busy: boolean; done: boolean; cursor: number; nextAt: number };
  abandonment: { busy: boolean; done: boolean; cursor: number; nextAt: number; outcome?: string };
  cancellation: { busy: boolean; done: boolean; cursor: number; nextAt: number; outcomes: string[] };
}

export function trials(ctx: AdapterContext): TrialState {
  return ctx.state<TrialState>("quest-trials", () => ({
    pair: { done: false, startAt: 0, ticks: 0, nextAt: 0, outcomes: [] },
    opportunities: { done: false, active: false, cursor: 0, nextAt: 0 },
    commitments: { done: false },
    execution: { done: false, observationDone: false },
    recovery: { busy: false, done: false, cursor: 0, nextAt: 0 },
    abandonment: { busy: false, done: false, cursor: 0, nextAt: 0 },
    cancellation: { busy: false, done: false, cursor: 0, nextAt: 0, outcomes: [] },
  }));
}

function log(kind: string, outcome: string): void {
  console.log(`[adapter] ${kind} outcome=${outcome}`);
}

// ---------- 03_quest_pair_trial.lua -------------------------------------------

function pairEmit(ctx: AdapterContext, outcome: string): boolean {
  const T = trials(ctx).pair;
  T.outcomes.push(outcome);
  log("quest_pair_trial", outcome);
  if (!T.receipt) return true;
  const ok = markers.append(T.receipt, JSON.stringify({ at: nowS(ctx), outcome, leader: T.leader, member: T.member, quest: T.quest }) + "\n");
  if (!ok) log("quest_pair_trial", "receipt_write_failed");
  return ok;
}

function pairClaim(ctx: AdapterContext): boolean {
  // Operator-written, separately authorized trial id; invalid control files fail closed.
  let marker = "ai-mmo-quest-pair-trial.once";
  const control = markers.read("ai-mmo-quest-pair-trial.id");
  if (control !== null) {
    const id = control.trim();
    if (id.length < 1 || id.length > 48 || /[^a-z0-9-]/.test(id)) return false;
    marker = `ai-mmo-quest-pair-${id}.once`;
  }
  if (!markers.claim(marker)) return false;
  trials(ctx).pair.receipt = join(markerRoot(), marker, "outcomes.jsonl");
  return true;
}

/** T.invite(candidate): one native invitation total, persisted across restarts; never a forced group or follow. */
export async function pairInvite(ctx: AdapterContext, candidate: PairCandidate, claimOnce: () => boolean = () => pairClaim(ctx)): Promise<boolean> {
  const T = trials(ctx).pair;
  if (T.done) return false;
  const fresh = await revalidatePair(ctx, candidate);
  if (!fresh || T.done) return false;
  const a = resolve(ctx, fresh.a), b = resolve(ctx, fresh.b);
  if (!a || !b) return false;
  T.leader = a.guid; T.member = b.guid; T.quest = fresh.quest_id;
  T.done = true;
  if (!claimOnce()) {
    pairEmit(ctx, "already_claimed_or_unwritable");
    return false;
  }
  // Persist the selected actors and quest before dispatch; an uncertain write prohibits the invitation.
  if (!pairEmit(ctx, "prepared")) return false;
  if (!(await groupInvite(ctx, a.guid, b.guid))) {
    pairEmit(ctx, "native_rejected_or_indeterminate");
    return false;
  }
  pairEmit(ctx, "invite_queued");
  ctx.background("quest-pair-observe", async (bg) => {
    let observed = false;
    for (let attempts = 1; attempts <= 180; attempts++) {
      await bg.sleep(10_000);
      const ra = resolve(bg, fresh.a), rb = resolve(bg, fresh.b);
      if (!ra || !rb) return void pairEmit(bg, "actor_unavailable");
      const [fa, fb] = [await factsOf(bg, ra, fresh.quest_id), await factsOf(bg, rb, fresh.quest_id)];
      const grouped = !!fa && !!fb && fa.group_id !== 0 && fa.group_id === fb.group_id && fa.group_members === 2 && fa.group_leader === ra.guid;
      if (grouped) {
        if (!observed) {
          observed = true;
          pairEmit(bg, "native_group_observed");
        }
        const complete = (f: Facts) => f.quest_status === "complete" || f.quest_status === "rewarded";
        if (nearFacts(fa!, fb!, 60) && complete(fa!) && complete(fb!)) return void pairEmit(bg, "shared_quest_complete_observed");
      } else if (observed) return void pairEmit(bg, "group_lost_or_changed");
      else if (attempts >= 12) return void pairEmit(bg, "acceptance_unconfirmed");
      if (attempts === 180) return void pairEmit(bg, "shared_progress_unconfirmed");
    }
  });
  return true;
}

function nearbyPlayers(ctx: AdapterContext, a: PlayerRef, range: number, max: number): PlayerRef[] {
  const w = worldView(ctx).current;
  const all: PlayerRef[] = [...w.bots, ...w.humans];
  return all.filter((p) => p.guid !== a.guid && distance(a, p) <= range).slice(0, max);
}

async function pairTick(ctx: AdapterContext): Promise<void> {
  const T = trials(ctx).pair;
  if (T.done) return;
  T.ticks += 1;
  const w = worldView(ctx).current;
  const players: PlayerRef[] = [...w.bots, ...w.humans].slice(0, 400);
  if (players.length > 0) {
    const a = players[(T.ticks - 1) % players.length]!;
    for (const b of nearbyPlayers(ctx, a, 60, 12)) {
      const candidate = await inspectPair(ctx, a, b);
      if (candidate && (await pairInvite(ctx, candidate))) return;
      if (T.done) return;
    }
  }
  if (T.ticks === 30 && !T.done) {
    T.done = true;
    pairEmit(ctx, "no_eligible_pair");
  }
}

// ---------- 10_quest_opportunities.lua ----------------------------------------

export interface OpportunityMember {
  soul_id: number; character_guid: number; generation: number; team?: number; is_bot: true; in_world: true; map: number;
  instance: number; phase: number; x: number; y: number; z: number; group_id: number; quest_status: string; decision: string;
  objective_counts?: Array<{ entry: number; count: number }>; pending_group_invite?: boolean;
}

export interface Opportunity {
  opportunity_id: string; boot_id: string; observed_ms: number; quest_id: number; members: OpportunityMember[];
  rendezvous?: "quest_objective";
}

function member(soul: number, p: PlayerRef, f: Facts, extra: Partial<OpportunityMember>, team: boolean): OpportunityMember {
  return { soul_id: soul, character_guid: p.guid, generation: p.generation ?? 0, ...(team ? { team: f.team } : {}), is_bot: true,
    in_world: true, map: f.map, instance: f.instance, phase: f.phase, x: f.x, y: f.y, z: f.z, group_id: 0,
    quest_status: "incomplete", decision: "none", ...extra };
}

/** O.propose(candidate): at most one shared-quest proposal per boot. No consent or command follows from observation. */
export async function propose(ctx: AdapterContext, candidate: PairCandidate): Promise<boolean> {
  const O = trials(ctx).opportunities;
  const boot = nativeSessionsReady(ctx);
  if (env("LIVING_WORLD_QUEST_OPPORTUNITIES_ENABLED") !== "1" || O.done || O.active || !boot) return false;
  const fresh = await revalidatePair(ctx, candidate);
  if (!fresh) return false;
  const members: OpportunityMember[] = [];
  for (const ref of [fresh.a, fresh.b]) {
    const p = resolve(ctx, ref);
    if (!p) return false;
    // Boot readiness does not mean both body registrations reached durable storage: wait without consuming the slot.
    if (!nativeSessionConfirmed(ctx, p.guid)) return false;
    const soul = await soulOf(ctx, p.guid);
    if (!enrolled(soul)) return false;
    const f = await factsOf(ctx, p);
    if (!f) return false;
    members.push(member(soul, p, f, {}, fresh.rendezvous === true));
  }
  if (O.done || O.active) return false;
  const id = randomUUID();
  const body: Opportunity = { opportunity_id: id, boot_id: boot, observed_ms: Math.floor(ctx.now() / 1000) * 1000, quest_id: fresh.quest_id,
    members, ...(fresh.rendezvous ? { rendezvous: "quest_objective" as const } : {}) };
  O.active = true;
  O.done = true;   // uncertainty must not mint another proposal id
  ctx.background("quest-opportunity", async (bg) => {
    for (let tries = 1; ; tries++) {
      let status = 0;
      let json: any = null;
      try {
        const res = await callRoute(featureRoutes.livingWorld, "/native/quest-opportunity", body);
        status = res.status;
        json = res.json;
      } catch {
        status = 0;
      }
      if (status >= 200 && status < 300 && json && json.commitment_id === id) {
        O.active = false;
        O.commitment_id = id;
        log("quest_opportunity", "proposal_recorded");
        await beginCommitment(bg, body, fresh, json);
        return;
      }
      if (tries < 3 && bg.now() - body.observed_ms < 20_000) {
        await bg.sleep(2000);
        continue;
      }
      O.active = false;
      log("quest_opportunity", "unconfirmed");
      return;
    }
  });
  return true;
}

async function opportunityTick(ctx: AdapterContext): Promise<void> {
  const O = trials(ctx).opportunities;
  if (O.done || !nativeSessionsReady(ctx)) return;
  const w = worldView(ctx).current;
  let players: PlayerRef[] = w.bots.slice(0, 3200);
  const remote = env("LIVING_WORLD_QUEST_RENDEZVOUS_ENABLED") === "1";
  let enrolledBodies: PlayerRef[] = [];
  if (remote) {
    // Rendezvous eligibility is cohort-scoped: consider the whole capped 50-member cohort.
    for (let i = 0; i < Math.min(players.length, 1200); i++) {
      O.cursor = (O.cursor % players.length) + 1;
      const p = players[O.cursor - 1]!;
      if (enrolled(knownSoulForBot(ctx, p.guid)) && enrolledBodies.length < 50) enrolledBodies.push(p);
    }
    players = enrolledBodies;
    if (players.length === 0) return;
  }
  for (let i = 0; i < Math.min(players.length, 32); i++) {
    O.cursor = (O.cursor % players.length) + 1;
    const a = players[O.cursor - 1]!;
    const soul = knownSoulForBot(ctx, a.guid) ?? (await soulOf(ctx, a.guid));
    if (!enrolled(soul)) continue;
    const near = remote ? enrolledBodies.slice(0, 50) : nearbyPlayers(ctx, a, 60, 12);
    for (const b of near) {
      const candidate = await inspectPair(ctx, a, b, { rendezvous: remote });
      if (candidate && (await propose(ctx, candidate))) return;
    }
  }
}

// ---------- 11_quest_commitments.lua -----------------------------------------

async function transition(ctx: AdapterContext, input: Opportunity, hash: string, version: number, kind: string, actorSoul: number,
  members: OpportunityMember[]): Promise<{ ok: boolean; reason?: string }> {
  const event = randomUUID(), op = randomUUID();
  const evidence = { format: "native-quest-commitment-v1", event_id: event, boot_id: input.boot_id, commitment_id: input.opportunity_id,
    terms_hash: hash, expected_version: version, actor_soul_id: actorSoul, occurred_at_ms: Math.floor(ctx.now() / 1000) * 1000,
    quest_id: input.quest_id, kind, members };
  const saved = await postWithRetry(ctx, "/native/quest-evidence", evidence);
  if (!saved.ok) return { ok: false, reason: `evidence_unconfirmed_status_${saved.status}` };
  const applied = await postWithRetry(ctx, "/commitments/transition", { operation_id: op, commitment_id: input.opportunity_id,
    expected_version: version, actor_soul_id: actorSoul, evidence_id: event, action: kind });
  const expected = kind === "start" ? "executing" : kind === "dispatch" ? "indeterminate" : version === 0 ? "proposed" : "accepted";
  const r = applied.json;
  if (!applied.ok || !r || r.version !== version + 1 || r.state !== expected || r.duplicate !== false) return { ok: false, reason: "transition_unconfirmed" };
  return { ok: true };
}

/** J.begin(input, candidate, response): help with an already-held common quest. Never forces acceptance or follow. */
export async function beginCommitment(ctx: AdapterContext, input: Opportunity, candidate: PairCandidate, response: any): Promise<boolean> {
  const J = trials(ctx).commitments;
  if (env("LIVING_WORLD_QUEST_COOPERATION_ENABLED") !== "1" || J.done) return false;
  const hash = response?.terms_hash;
  if (response?.commitment_id !== input.opportunity_id || response?.state !== "proposed" || response?.version !== 0 ||
      typeof hash !== "string" || !/^[0-9a-f]{64}$/.test(hash)) return false;
  const deadline = n(response.deadline_ms);
  if (!deadline || deadline <= ctx.now() || deadline !== input.observed_ms + 900_000) return false;
  J.done = true;
  // A distinct operator-provided UUID caps the entire trial across boots, before any acceptance or reservation.
  const trialId = env("LIVING_WORLD_QUEST_TRIAL_ID");
  if (!UUID.test(trialId) || !markers.claim(`ai-mmo-commitment-${trialId}.once`)) {
    J.outcome = "trial_claim_unavailable";
    return false;
  }
  let version = 0;
  const stop = (reason: string) => {
    J.outcome = reason;
    log("quest_commitment", reason);
  };
  const actors = async (grouped: boolean): Promise<{ a: PlayerRef; b: PlayerRef; groupId: number; members: OpportunityMember[] } | null> => {
    if (env("LIVING_WORLD_QUEST_COOPERATION_ENABLED") !== "1" || nativeSessionsReady(ctx) !== input.boot_id || ctx.now() >= deadline) return null;
    const a = resolve(ctx, candidate.a), b = resolve(ctx, candidate.b);
    if (!a || !b) return null;
    const [fa, fb] = [await factsOf(ctx, a, input.quest_id), await factsOf(ctx, b, input.quest_id)];
    if (!fa || !fb) return null;
    let groupId = 0;
    if (grouped) {
      if (fa.group_id === 0 || fa.group_id !== fb.group_id || fa.group_members !== 2 || fa.group_leader !== a.guid ||
          (candidate.rendezvous ? !compatible(fa, fb) : !nearFacts(fa, fb, 60))) return null;
      groupId = fa.group_id;
    } else {
      const fresh = await inspectPair(ctx, a, b, { rendezvous: candidate.rendezvous === true });
      if (!fresh || fresh.quest_id !== input.quest_id) return null;
    }
    const members: OpportunityMember[] = [];
    for (const [p, f] of [[a, fa], [b, fb]] as const) {
      if (grouped && (!f.is_playerbot || f.quest_status !== "incomplete")) return null;
      const soul = await soulOf(ctx, p.guid);
      if (!enrolled(soul) || !input.members.some((m) => m.soul_id === soul && m.character_guid === p.guid && m.generation === (p.generation ?? 0))) return null;
      members.push(member(soul, p, f, { group_id: groupId }, candidate.rendezvous === true));
    }
    return { a, b, groupId, members };
  };
  const step = async (kind: string, actorSoul: number): Promise<boolean> => {
    const current = await actors(kind === "start");
    if (!current) {
      stop("actor_or_objective_changed");
      return false;
    }
    const members = current.members.map((m) => ({ ...m, decision: kind === "accept" && m.soul_id === actorSoul ? "accept" : "none" }));
    const r = await transition(ctx, input, hash, version, kind, actorSoul, members);
    if (!r.ok) {
      stop(r.reason!);
      return false;
    }
    version += 1;
    return true;
  };
  const first = input.members[0]!.soul_id, second = input.members[1]!.soul_id;
  ctx.background("quest-commitment", async (bg) => {
    void bg;
    if (!(await step("accept", first)) || !(await step("accept", second)) || !(await step("dispatch", first))) return;
    // Only a fresh, nonduplicate dispatch acknowledgement reaches here. Claim before final revalidation and send.
    if (!markers.claim(`ai-mmo-commitment-${input.opportunity_id}.once`)) return stop("send_claim_unavailable");
    const current = await actors(false);
    if (!current) return stop("dispatch_actor_changed");
    const sent = await groupInvite(ctx, current.a.guid, current.b.guid);
    stop(sent ? "invite_queued" : "invite_indeterminate");
    for (let ticks = 1; ticks <= 24; ticks++) {
      await ctx.sleep(5000);
      if (await actors(true)) {
        if (!(await step("start", first))) return;
        stop("native_group_recorded");
        await beginExecution(ctx, input, candidate, hash, version, deadline);
        return;
      }
    }
    stop("group_unconfirmed");
  });
  return true;
}

// ---------- 12_quest_execution.lua -------------------------------------------

export interface ExecutionOptions {
  observation_only?: boolean;
  resume?: boolean;
  group_id?: number;
}

/** E.begin(input, candidate, hash, version, deadline, options): the one-pair quest focus trial. Native credit is observed, never granted. */
export async function beginExecution(ctx: AdapterContext, input: Pick<Opportunity, "opportunity_id" | "boot_id" | "quest_id" | "members"> & {
  rendezvous?: string | null }, candidate: { a: ActorRef; b: ActorRef }, hash: string, version: number, deadline: number,
  options: ExecutionOptions = {}): Promise<boolean> {
  const E = trials(ctx).execution;
  const observeOnly = options.observation_only === true;
  const resume = options.resume === true;
  const enabled = env("LIVING_WORLD_QUEST_EXECUTION_TRIAL_ENABLED") === "1";
  if (resume && (observeOnly || env("LIVING_WORLD_QUEST_RESUME_TRIAL_ID") !== input.opportunity_id)) return false;
  if ((!enabled && !observeOnly) || (observeOnly && E.observationDone) || (!observeOnly && E.done)) return false;
  if (!observeOnly && !(await focusCatalog.supported(input.quest_id))) return false;
  const id = input.opportunity_id;
  if (!UUID.test(id) || !Number.isInteger(input.quest_id) || input.quest_id <= 0 || input.quest_id > 2147483647) return false;
  if (!observeOnly) E.done = true;
  const outcome = (v: string) => {
    E.outcome = v;
    log("quest_execution", v);
  };
  const remote = input.rendezvous === "quest_objective";
  const snapshot = async (reconcileOnly = false): Promise<{ members: OpportunityMember[]; a: PlayerRef; b: PlayerRef; fa: Facts; fb: Facts } | null> => {
    if ((!enabled && !observeOnly) || nativeSessionsReady(ctx) !== input.boot_id || (!observeOnly && !reconcileOnly && ctx.now() >= deadline)) return null;
    const a = resolve(ctx, candidate.a), b = resolve(ctx, candidate.b);
    if (!a || !b) return null;
    const [fa, fb] = [await factsOf(ctx, a, input.quest_id), await factsOf(ctx, b, input.quest_id)];
    if (!fa || !fb || fa.group_id === 0 || fa.group_id !== fb.group_id || fa.group_members !== 2 || fa.group_leader !== a.guid ||
        (remote ? !compatible(fa, fb) : !nearFacts(fa, fb, 60))) return null;
    const gid = fa.group_id;
    if ((observeOnly || resume) && gid !== options.group_id) return null;
    const members: OpportunityMember[] = [];
    for (const [p, f] of [[a, fa], [b, fb]] as const) {
      if (resume && (f.pending_group_invite || f.in_battleground || f.in_bg_queue || f.using_lfg || f.in_dungeon)) return null;
      const soul = await soulOf(ctx, p.guid);
      const owned = enrolled(soul) && input.members.some((m) => m.soul_id === soul && m.character_guid === p.guid && m.generation === (p.generation ?? 0));
      if (!owned || !f.is_playerbot || !f.in_world) return null;
      const status = f.quest_status ?? "absent";
      if (status === "absent" && !observeOnly) return null;
      members.push(member(soul!, p, f, { group_id: gid, quest_status: status, objective_counts: f.objective_counts ?? [] }, remote));
    }
    return { members, a, b, fa, fb };
  };
  const record = async (members: OpportunityMember[], kind: string): Promise<boolean> => {
    const event = randomUUID(), op = randomUUID();
    const saved = await postWithRetry(ctx, "/native/quest-evidence", { format: "native-quest-commitment-v1", event_id: event,
      boot_id: input.boot_id, commitment_id: id, terms_hash: hash, expected_version: version, actor_soul_id: members[0]!.soul_id,
      occurred_at_ms: Math.floor(ctx.now() / 1000) * 1000, quest_id: input.quest_id, kind, members });
    if (!saved.ok) {
      outcome("progress_unconfirmed");
      return false;
    }
    const applied = await postWithRetry(ctx, "/commitments/transition", { operation_id: op, commitment_id: id, expected_version: version,
      actor_soul_id: members[0]!.soul_id, evidence_id: event, action: kind });
    const expected = kind === "fulfill" ? "fulfilled" : kind === "uncertain" ? "indeterminate" : "executing";
    const r = applied.json;
    if (!applied.ok || !r || (kind === "resume" && r.duplicate !== false) || r.state !== expected || r.version !== version + 1) {
      outcome("progress_unconfirmed");
      return false;
    }
    version += 1;
    return true;
  };
  // The quest must have native kill/object counters (3.3.5: the catalog's RequiredNpcOrGo entries).
  const baseline = await snapshot();
  if (!observeOnly && baseline && (baseline.members[0]!.objective_counts ?? []).length === 0) {
    outcome("catalog_or_counters_unavailable");
    return false;
  }
  if (!baseline) {
    outcome("actor_or_group_changed");
    return false;
  }
  // No observation was dispatched before this point; claim the recovery slot before the first asynchronous write.
  if (observeOnly) E.observationDone = true;
  const monitor = (bg: AdapterContext) => monitorExecution(bg, observeOnly, deadline, snapshot, record, outcome);
  ctx.background("quest-execution", async (bg) => {
    if (observeOnly && baseline.members.some((m) => m.quest_status === "absent")) {
      if (await record(baseline.members, "uncertain")) outcome("recovery_quest_absent_requires_reconciliation");
      return;
    }
    if (!(await record(baseline.members, resume ? "resume" : "progress"))) return;
    if (observeOnly) {
      outcome("observation_resumed_no_commands");
      await monitor(bg);
      return;
    }
    // Persist the baseline before the command, then claim commands across boots.
    const claim = resume ? `ai-mmo-quest-resume-${id}-${input.boot_id}` : `ai-mmo-quest-focus-${id}`;
    if (!markers.claim(`${claim}.once`)) return outcome("focus_claim_unavailable");
    const current = await snapshot();
    if (!current) return outcome("actor_or_group_changed");
    let sent = true;
    const starts: Promise<unknown>[] = [];
    if (current.fa.in_combat || !current.fa.alive || current.fb.in_combat || !current.fb.alive) sent = false;
    if (sent) {
      const activityTrial = env("LIVING_WORLD_QUEST_ACTIVITY_TRIAL_ID");
      const activity = !resume && UUID.test(activityTrial) && activityTrial === env("LIVING_WORLD_QUEST_TRIAL_ID");
      for (const p of [current.a, current.b]) {
        const fence = fenceFor(bg, p.guid, { ttl_ms: (activity ? deadline : deadline + FOCUS_RETENTION_MS) - bg.now() });
        if (!fence || fence.expires_at_ms <= bg.now()) {
          sent = false;
          break;
        }
        // `nc +new rpg` + `rpg do quest <quest> @<id>`, or the activity trial's `rpg do quest activity <id> <quest> <group> <deadline>`.
        starts.push(lease(bg, { adapter: "quest_pair_focus", fence, params: { quest_id: input.quest_id, commitment_id: id,
          group_id: current.members[0]!.group_id, mode: activity ? "activity" : "focus", pair_guids: activityPair() ?? [] } }).admitted);
      }
      // Sent, not acknowledged: admission is not progress (3.3.5 whispered without a receipt).
      await Promise.all(starts);
    }
    outcome(sent ? "focus_sent_unacknowledged" : "focus_indeterminate");
    await monitor(bg);
  });
  return true;
}

async function monitorExecution(ctx: AdapterContext, observeOnly: boolean, deadline: number,
  snapshot: (reconcileOnly?: boolean) => Promise<{ members: OpportunityMember[]; fa: Facts; fb: Facts } | null>,
  record: (members: OpportunityMember[], kind: string) => Promise<boolean>, outcome: (v: string) => void): Promise<void> {
  const maxTicks = observeOnly ? 10 : Math.max(1, Math.min(28, Math.floor((deadline - ctx.now()) / 30_000)));
  // Game timers may advance slowly under load: ten delayed callbacks are not a fresh five-minute observation lease.
  const windowEnds = observeOnly ? ctx.now() + 300_000 : deadline;
  let ticks = 0;
  const windowEnded = () => ticks >= maxTicks || ctx.now() >= windowEnds;
  const exhausted = async () => {
    // The original execution lease is not restored by observing it. Retain reservations, never retry commands.
    const latest = await snapshot(true);
    if (!latest) return outcome("recovery_reconciliation_unconfirmed");
    if (await record(latest.members, "uncertain")) outcome(observeOnly ? "recovery_requires_reconciliation" : "execution_requires_reconciliation");
  };
  while (ticks < maxTicks) {
    await ctx.sleep(30_000);
    ticks += 1;
    if (ctx.now() >= windowEnds) return exhausted();
    const observed = await snapshot();
    if (!observed) return outcome("actor_group_or_deadline_changed");
    if (observeOnly && observed.members.some((m) => m.quest_status === "absent")) return exhausted();
    if (!(await record(observed.members, "progress"))) return outcome("progress_requires_reconciliation");
    if (observed.members[0]!.quest_status !== "incomplete" && observed.members[1]!.quest_status !== "incomplete") {
      // Refresh after the progress round trip; never reuse stale completion credit as terminal evidence.
      const latest = await snapshot();
      if (!latest || latest.members[0]!.quest_status === "incomplete" || latest.members[1]!.quest_status === "incomplete") return outcome("completion_changed");
      if (!nearFacts(latest.fa, latest.fb, 60)) {
        if (windowEnded()) return exhausted();
        continue;
      }
      if (await record(latest.members, "fulfill")) outcome("shared_credit_fulfilled_contribution_uncertified");
      return;
    }
    if (windowEnded()) return exhausted();
  }
}

// ---------- 13_quest_recovery.lua / 14_quest_abandonment.lua / 15_quest_cancellation.lua: the recovery read --

/** The first enrolled soul body of the scan (32 per tick), as on 3.3.5. */
async function nextEnrolled(ctx: AdapterContext, state: { cursor: number }): Promise<{ p: PlayerRef; soul: number } | null> {
  const bots = worldView(ctx).current.bots.slice(0, 3200);
  for (let i = 0; i < Math.min(bots.length, 32); i++) {
    state.cursor = (state.cursor % bots.length) + 1;
    const p = bots[state.cursor - 1]!;
    const soul = knownSoulForBot(ctx, p.guid);
    if (enrolled(soul)) return { p, soul };
  }
  return null;
}

async function readRecovery(ctx: AdapterContext, boot: string, soul: number): Promise<any | null> {
  try {
    const res = await callRoute(featureRoutes.livingWorld, `/native/quest-recovery?boot_id=${boot}&soul_id=${soul}`, null);
    return res.status === 200 ? res.json : null;
  } catch {
    return null;
  }
}

function playerByGuid(ctx: AdapterContext, guid: number | undefined): PlayerRef | null {
  return guid ? currentPlayer(ctx, guid) : null;
}

/** 13_quest_recovery.lua: resume observation of one existing reservation; never dispatch or rearm work. */
async function recoveryTick(ctx: AdapterContext): Promise<void> {
  const R = trials(ctx).recovery;
  const boot = nativeSessionsReady(ctx);
  if (R.busy || R.done || !boot || trials(ctx).execution.done) return;
  const next = await nextEnrolled(ctx, R);
  if (!next) return;
  R.busy = true;
  try {
    const body = await readRecovery(ctx, boot, next.soul);
    if (!body || body.available !== true || body.observation_only !== true || body.command_authorized !== false) return;
    if (body.boot_id !== nativeSessionsReady(ctx) || body.abandonment_authorized === true) return;
    // Let the original adapter finish its own current-boot work.
    if (body.source_boot_id === body.boot_id) return;
    const a = playerByGuid(ctx, n(body.first_guid)), b = playerByGuid(ctx, n(body.second_guid));
    if (!a || !b) return;
    const id = body.commitment_id, hash = body.terms_hash, version = n(body.version), deadline = n(body.deadline_ms);
    if (typeof id !== "string" || typeof hash !== "string" || version === undefined || !deadline) return;
    const input = { opportunity_id: id, boot_id: body.boot_id as string, quest_id: n(body.quest_id) ?? 0, rendezvous: body.rendezvous ?? null,
      members: [{ soul_id: n(body.first_soul)!, character_guid: n(body.first_guid)!, generation: n(body.first_generation)! },
        { soul_id: n(body.second_soul)!, character_guid: n(body.second_guid)!, generation: n(body.second_generation)! }] as OpportunityMember[] };
    // This read grants no command authority; the separate resume transition commits a fresh authorization.
    const resume = env("LIVING_WORLD_QUEST_RESUME_TRIAL_ID") === id && deadline > ctx.now();
    R.done = await beginExecution(ctx, input, { a: capture(a), b: capture(b) }, hash, version, deadline,
      { observation_only: !resume, resume, group_id: n(body.group_id) });
  } finally {
    R.busy = false;
  }
}

interface Captured { ref: ActorRef; soul: number; generation: number }

/** The released/held snapshot of 14 and 15 (all bodies alive, out of combat, enrolled, uninvited; the original group or none). */
async function pairState(ctx: AdapterContext, boot: string, actors: Captured[], gid: number, released: boolean, quest: number):
  Promise<Array<{ p: PlayerRef; f: Facts; a: Captured }> | null> {
  if (nativeSessionsReady(ctx) !== boot) return null;
  const out: Array<{ p: PlayerRef; f: Facts; a: Captured }> = [];
  for (const a of actors) {
    const p = resolve(ctx, a.ref);
    if (!p) return null;
    const f = await factsOf(ctx, p, quest);
    const soul = await soulOf(ctx, p.guid);
    if (!f || !f.is_playerbot || !f.in_world || !f.alive || f.in_combat || soul !== a.soul || !enrolled(soul) ||
        (p.generation ?? 0) !== a.generation || f.pending_group_invite) return null;
    if (released ? f.group_id !== 0 : f.group_id !== gid || f.group_members !== 2) return null;
    out.push({ p, f, a });
  }
  return out;
}

/** 14_quest_abandonment.lua: one explicit overdue reservation only; no quest focus or invitation replay. */
export async function abandon(ctx: AdapterContext, body: any): Promise<void> {
  const A = trials(ctx).abandonment;
  const trial = env("LIVING_WORLD_QUEST_ABANDON_TRIAL_ID");
  const boot = nativeSessionsReady(ctx);
  const unfocused = () => markers.absent(`ai-mmo-quest-focus-${trial}.once`);
  if (!boot || body?.commitment_id !== trial || body?.boot_id !== boot || body?.abandonment_authorized !== true || !unfocused()) return;
  // This trial never resumes an ambiguous prior removal.
  if (body.state !== "executing") return;
  const version0 = n(body.version), quest = n(body.quest_id), gid = n(body.group_id), deadline = n(body.deadline_ms);
  const hash = body.terms_hash;
  if (version0 === undefined || !quest || !gid || !deadline || ctx.now() < deadline || typeof hash !== "string") return;
  const actors: Captured[] = [];
  for (const prefix of ["first", "second"]) {
    const p = playerByGuid(ctx, n(body[`${prefix}_guid`]));
    if (p) actors.push({ ref: capture(p), soul: n(body[`${prefix}_soul`])!, generation: n(body[`${prefix}_generation`])! });
  }
  if (actors.length !== 2) return;
  let version = version0;
  const snapshot = async (released: boolean) => {
    if (!unfocused()) return null;
    const s = await pairState(ctx, boot, actors, gid, released, quest);
    // Never classify already-completed work as a timeout failure.
    if (!s || s.some((x) => x.f.quest_status !== "incomplete")) return null;
    return s;
  };
  const membersOf = (s: NonNullable<Awaited<ReturnType<typeof snapshot>>>, released: boolean) => s.map(({ p, f, a }) => ({
    soul_id: a.soul, character_guid: p.guid, generation: a.generation, is_bot: true, in_world: true, map: f.map, instance: f.instance,
    phase: f.phase, x: f.x, y: f.y, z: f.z, group_id: released ? 0 : gid, pending_group_invite: false, quest_status: "incomplete",
    decision: "none" }));
  const record = async (kind: string, members: unknown[]): Promise<boolean> => {
    const event = randomUUID(), op = randomUUID();
    const evidence: Record<string, unknown> = { format: "native-quest-commitment-v1", event_id: event, boot_id: boot, commitment_id: trial,
      terms_hash: hash, expected_version: version, actor_soul_id: (members[0] as { soul_id: number }).soul_id,
      occurred_at_ms: Math.floor(ctx.now() / 1000) * 1000, quest_id: quest, kind, members };
    if (kind === "fail") evidence.resolution = { reason: "overdue_unfocused_group_released", original_group_id: gid, focus_never_dispatched: true };
    if (!(await postOnce(ctx, "/native/quest-evidence", evidence)).ok) return false;
    const r = await postOnce(ctx, "/commitments/transition", { operation_id: op, commitment_id: trial, expected_version: version,
      actor_soul_id: evidence.actor_soul_id, evidence_id: event, action: kind });
    if (!r.ok || n(r.json?.version) !== version + 1 || r.json?.state !== (kind === "fail" ? "failed" : "indeterminate")) return false;
    version += 1;
    return true;
  };
  const held = await snapshot(false);
  if (!held) return;
  A.done = true;
  if (!markers.claim(`ai-mmo-quest-abandon-${trial}.once`)) return;
  if (!(await record("uncertain", membersOf(held, false)))) return;
  const current = await snapshot(false);
  if (!current) return;
  // Prepared in durable storage before native mutation. No retry on doubt.
  if (!(await groupRemove(ctx, current[0]!.p.guid))) return;
  await ctx.sleep(1000);
  const released = await snapshot(true);
  if (!released) return;
  if (await record("fail", membersOf(released, true))) {
    A.outcome = "settled_failed";
    log("quest_abandonment", "settled_failed");
  }
}

/** 15_quest_cancellation.lua: persisted intent, self-directed native cancellation, stored acknowledgement, optional release. */
export async function reconcileCancellation(ctx: AdapterContext, body: any): Promise<void> {
  const C = trials(ctx).cancellation;
  const trial = env("LIVING_WORLD_QUEST_CANCELLATION_TRIAL_ID");
  const releaseEnabled = env("LIVING_WORLD_QUEST_RELEASE_TRIAL_ENABLED") === "1";
  const outcome = (v: string) => {
    C.outcomes.push(v);
    log("quest_cancellation", v);
  };
  const boot = nativeSessionsReady(ctx);
  if (!boot || body?.commitment_id !== trial || body?.boot_id !== boot || body?.state !== "indeterminate") return;
  const version = n(body.version), quest = n(body.quest_id), gid = n(body.group_id), deadline = n(body.deadline_ms);
  if (version === undefined || !quest || !gid || !deadline || ctx.now() < deadline) return;
  const hash = body.terms_hash;
  if (releaseEnabled && (typeof hash !== "string" || !/^[0-9a-f]{64}$/.test(hash))) return;
  const actors: Array<Captured & { guid: number }> = [];
  for (const prefix of ["first", "second"]) {
    const soul = n(body[`${prefix}_soul`]), guid = n(body[`${prefix}_guid`]), generation = n(body[`${prefix}_generation`]);
    if (!soul || !guid || generation === undefined) return;
    const p = playerByGuid(ctx, guid);
    if (p) actors.push({ ref: capture(p), soul, generation, guid });
  }
  if (actors.length !== 2 || actors[0]!.soul === actors[1]!.soul || actors[0]!.guid === actors[1]!.guid) return;
  const current = (released = false) => pairState(ctx, boot, actors, gid, released, quest);
  if (!(await current())) return;
  C.done = true;
  if (!markers.claim(`ai-mmo-quest-cancellation-${trial}.once`)) return outcome("claim_unavailable");
  const acknowledgements: string[] = [];
  let releaseNotBefore = 0;
  for (const a of actors) {
    if (!(await current())) return outcome("actors_changed");
    const operation = randomUUID(), ack = randomUUID();
    const request = { cancellation_id: operation, commitment_id: trial, boot_id: boot, soul_id: a.soul, expected_version: version };
    const issued = await postOnce(ctx, "/native/quest-cancellation-intent", request);
    const r = issued.json;
    if (!issued.ok || r?.command_authorized !== true) return outcome("intent_unconfirmed");
    const intent = r.intent ?? r;
    for (const key of ["cancellation_id", "commitment_id", "boot_id"] as const) if (intent[key] !== request[key]) return outcome("intent_changed");
    const expect: Record<string, number> = { expected_version: version, soul_id: a.soul, character_guid: a.guid, generation: a.generation,
      quest_id: quest, group_id: gid };
    for (const [key, value] of Object.entries(expect)) if (n(intent[key]) !== value) return outcome("intent_changed");
    const issuedMs = n(intent.issued_ms), expires = n(intent.expires_ms);
    const now = ctx.now();
    if (!issuedMs || !expires || expires <= issuedMs || expires - issuedMs > 30_000 || now + 999 < issuedMs || now >= expires) return outcome("intent_expired");
    const players = await current();
    if (!players) return outcome("actors_changed");
    const fence = fenceFor(ctx, a.guid, { ttl_ms: expires - ctx.now() });
    if (!fence) return outcome("send_indeterminate");
    // `rpg do quest cancel <id> <commitment> <boot> <version> <soul> <guid> <generation> <quest> <group> <issued> <expires>`.
    lease(ctx, { adapter: "quest_cancel", fence, params: { cancellation_id: operation, commitment_id: trial, boot_id: boot,
      expected_version: version, soul_id: a.soul, character_guid: a.guid, generation: a.generation, quest_id: quest, group_id: gid,
      issued_ms: issuedMs, expires_ms: expires } });
    let acknowledged = false;
    for (let attempts = 1; attempts <= 30; attempts++) {
      await ctx.sleep(1000);
      if (!(await current()) || ctx.now() >= expires) return outcome("acknowledgement_expired");
      const answer = await postOnce(ctx, "/native/quest-cancellation-ack", { acknowledgement_id: ack, cancellation_id: operation,
        commitment_id: trial, boot_id: boot, soul_id: a.soul, expected_version: version });
      if (answer.ok && answer.json?.acknowledged === true) {
        const observed = n(answer.json.observed_ms);
        if (!observed || observed <= 0 || observed > ctx.now() + 999) return outcome("acknowledgement_clock_changed");
        releaseNotBefore = Math.max(releaseNotBefore, observed);
        acknowledgements.push(ack);
        acknowledged = true;
        break;
      }
      if (attempts >= 10) return outcome("acknowledgement_unconfirmed");
    }
    if (!acknowledged) return outcome("acknowledgement_unconfirmed");
  }
  if (!releaseEnabled) return outcome("acknowledgements_recorded_reservations_held");
  for (let waits = 0; ctx.now() < releaseNotBefore; waits++) {
    if (waits >= 5) return outcome("release_clock_unconfirmed");
    await ctx.sleep(1000);
  }
  const evidence = async (released: boolean, kind: string, event: string) => {
    const players = await current(released);
    if (!players || players.some((x) => x.f.quest_status !== "incomplete")) return null;
    return { players, body: { format: "native-quest-commitment-v1", event_id: event, boot_id: boot, commitment_id: trial, terms_hash: hash,
      expected_version: version, actor_soul_id: actors[0]!.soul, occurred_at_ms: Math.floor(ctx.now() / 1000) * 1000, quest_id: quest, kind,
      members: players.map(({ p, f, a }) => ({ soul_id: a.soul, character_guid: p.guid, generation: a.generation, is_bot: true, in_world: true,
        team: f.team, map: f.map, instance: f.instance, phase: f.phase, x: f.x, y: f.y, z: f.z, group_id: released ? 0 : gid,
        pending_group_invite: false, quest_status: "incomplete", decision: "none" })) } as Record<string, unknown> };
  };
  const preparation = randomUUID(), terminal = randomUUID(), operation = randomUUID();
  const before = await evidence(false, "uncertain", preparation);
  if (!before) return outcome("release_protected");
  if (!(await postOnce(ctx, "/native/quest-evidence", before.body)).ok) return outcome("release_preparation_unconfirmed");
  const fresh = await evidence(false, "uncertain", preparation);
  if (!fresh) return outcome("release_protected");
  if (!(await groupRemove(ctx, fresh.players[0]!.p.guid))) return outcome("release_indeterminate");
  await ctx.sleep(1000);
  const after = await evidence(true, "fail", terminal);
  if (!after) return outcome("release_unconfirmed");
  after.body.resolution = { reason: "cancelled_owned_group_released", original_group_id: gid, acknowledgement_ids: acknowledgements,
    release_preparation_id: preparation };
  if (!(await postOnce(ctx, "/native/quest-evidence", after.body)).ok) return outcome("release_evidence_unconfirmed");
  const applied = await postOnce(ctx, "/commitments/transition", { operation_id: operation, commitment_id: trial, expected_version: version,
    actor_soul_id: actors[0]!.soul, evidence_id: terminal, action: "fail" });
  outcome(applied.ok && applied.json?.state === "failed" && n(applied.json?.version) === version + 1 ? "settled_failed" : "settlement_unconfirmed");
}

async function scanTick(ctx: AdapterContext, state: { busy: boolean; done: boolean; cursor: number }, handle: (ctx: AdapterContext, body: any) => Promise<void>): Promise<void> {
  const boot = nativeSessionsReady(ctx);
  if (state.busy || state.done || !boot) return;
  const next = await nextEnrolled(ctx, state);
  if (!next) return;
  state.busy = true;
  try {
    const body = await readRecovery(ctx, boot, next.soul);
    if (body) await handle(ctx, body);
  } catch (err) {
    console.error("[adapter] quest trial failed:", err);
  } finally {
    state.busy = false;
  }
}

// ---------- controller ----------------------------------------------------------

function due(ctx: AdapterContext, s: { nextAt: number }, every: number): boolean {
  if (ctx.now() < s.nextAt) return false;
  s.nextAt = ctx.now() + every;
  return true;
}

function abandonEnabled(): boolean {
  const t = env("LIVING_WORLD_QUEST_ABANDON_TRIAL_ID");
  return t.length === 36 && !/[^0-9a-f-]/.test(t) && env("LIVING_WORLD_NATIVE_EVIDENCE_ENABLED") === "1" &&
    env("LIVING_WORLD_QUEST_EXECUTION_TRIAL_ENABLED") !== "1";
}

function cancellationEnabled(): boolean {
  const t = env("LIVING_WORLD_QUEST_CANCELLATION_TRIAL_ID");
  return t.length === 36 && !/[^0-9a-f-]/.test(t) && env("LIVING_WORLD_NATIVE_EVIDENCE_ENABLED") === "1";
}

export const questTrialsController: Controller<"world.snapshot"> = {
  name: "quest-trials",
  feature: "quest_trials",
  kinds: ["world.snapshot"],
  handle(ctx) {
    const st = trials(ctx);
    if (!nativeSessionsReady(ctx) && env("AI_MMO_QUEST_PAIR_TRIAL") !== "1") return;
    const run = (label: string, work: (bg: AdapterContext) => Promise<void>) => ctx.background(label, work);
    if (env("AI_MMO_QUEST_PAIR_TRIAL") === "1" && !st.pair.done) {
      // First look two minutes after the world came up, then every 10 s for 30 looks.
      if (!st.pair.startAt) st.pair.startAt = ctx.now() + 120_000;
      if (ctx.now() >= st.pair.startAt && due(ctx, st.pair, 10_000)) run("quest-pair-trial", (bg) => pairTick(bg));
    }
    if (env("LIVING_WORLD_QUEST_OPPORTUNITIES_ENABLED") === "1" && !st.opportunities.done && due(ctx, st.opportunities, 5000))
      run("quest-opportunities", (bg) => opportunityTick(bg));
    if (env("LIVING_WORLD_NATIVE_EVIDENCE_ENABLED") === "1" && !st.recovery.done && due(ctx, st.recovery, 5000))
      run("quest-recovery", (bg) => recoveryTick(bg));
    if (abandonEnabled() && !st.abandonment.done && due(ctx, st.abandonment, 5000))
      run("quest-abandonment", (bg) => scanTick(bg, st.abandonment, abandon));
    if (cancellationEnabled() && !st.cancellation.done && due(ctx, st.cancellation, 5000))
      run("quest-cancellation", (bg) => scanTick(bg, st.cancellation, reconcileCancellation));
  },
};
