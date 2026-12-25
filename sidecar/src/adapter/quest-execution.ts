// F6 owned quest execution (lua/scripts/13_continuous_quest_execution.lua, quest parts) on protocol v2.
//
// A soul-approved quest plan is claimed (/soul/life/quest-executions/claim) and handed to the engine as one fenced
// lease: quest_activity, or quest_acquire when the soul chose to take a quest offered nearby (accept_quest). The engine
// (AiSoulQuest.cpp, patch 0006) admits it exactly like mod-playerbots' `rpg do quest activity|acquire`, makes
// PlayerbotV2 work exactly that quest, and ends it with one terminal carrying the 3.3.5 ReadOwnedQuestExecution facts.
//
//   claim        claim(): live native checks, soul mapping, the claim route, the one-shot lease
//   terminal     expireOne(): a retirement before the deadline, or the deadline, becomes quest.execution.failed
//   reward       decorate_completion(): the quest.completed of the owned quest carries the lease and native witness
//   revocation   apply_revocation(): a soul plan revocation tombstones the exact native request (step `revoke`)
//   snapshot     available_quests(): acquire_quest_ids on every quest.snapshot (quest_snapshot reader)
//   freshness    has_fresh_snapshot() for the social callouts (09_continuous_social_callout.lua)
//
// The 3.3.5 `rpg do quest fence` of unleased soul bodies is the standing soul fence on Forever (adapter.config
// soul_fence). Indeterminate outcomes (the body relogged or left, another boot) report nothing, as on 3.3.5.

import { featureRoutes } from "./feature-routes.ts";
import { soulForBot, knownSoulForBot } from "./bot-souls.ts";
import { enqueueLifeEvent } from "./life-events.ts";
import { bodyOf, count, hubBoot, lifeHub, publishSnapshot, snapshotPublishedAt, tryObserve, type LifeClaim } from "./continuous-life.ts";
import type { EventOf, PlayerRef } from "./protocol.ts";
import { callRoute, type AdapterContext } from "./runtime.ts";
import { questCompletionHooks } from "./soul-progress.ts";
import { setCalloutHooks } from "./controllers/social-callout.ts";
import { AdapterActionError, currentBoot, fenceFor, lease, sessionOf, type LeaseHandle, type LeaseTerminal } from "./v2.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_SAFE = Number.MAX_SAFE_INTEGER;
/** The engine admits at most 900 s (QuestActivity::Lease::Admit). */
export const QUEST_LEASE_MAX_MS = 900_000;

export const RETIREMENT_REASONS = ["clock_regressed", "lease_expired", "quest_changed", "group_changed", "owner_changed",
  "native_ineligible", "objective_spawn_unavailable", "objective_poi_unavailable", "reward_poi_unavailable",
  "objective_visit_no_progress", "reward_visit_no_progress", "quest_status_ended", "ai_full_reset"] as const;

const ACQUISITION_STAGES: Record<string, number> = { admitted_not_executed: 1, action_entered: 2, giver_unavailable: 3,
  approach_requested: 4, interaction_ready: 5, accept_called: 6, accept_rejected: 7, accepted: 8 };

const integer = (v: unknown, min: number, max: number): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
const uuid = (v: unknown): v is string => typeof v === "string" && UUID.test(v);

export interface QuestLease {
  lease_id: string;
  activity_id: string;
  activity_version: number;
  target_id: number;
  expires_at_ms: number;
  soul_id: number;
  generation: number;
  accept_quest: boolean;
  guid: number;
  handle?: LeaseHandle;
  /** Frozen evidence across delivery retries (3.3.5 lease.admission_status etc.). */
  failure?: Record<string, unknown>;
}

interface QuestTable {
  active: Map<number, QuestLease>;
  attempted: Set<string>;
  pending: Set<number>;
  revokedSeen: Set<string>;
}

export function questTable(ctx: AdapterContext): QuestTable {
  return ctx.state<QuestTable>("quest-execution", () => ({ active: new Map(), attempted: new Set(), pending: new Set(), revokedSeen: new Set() }));
}

/** The native ReadOwnedQuestExecution facts of a terminal receipt (or an owned_quest read). */
export interface OwnedObservation {
  admission_status?: string;
  retirement_reason?: string;
  objective_clear_at_ms?: number;
  acquisition_trace?: unknown;
}

/** acquisitionTrace(): copy only bounded native facts of the exact lease; this diagnostic supplies no authority. */
export function acquisitionTrace(value: unknown, l: Pick<QuestLease, "lease_id" | "target_id" | "expires_at_ms" | "accept_quest">,
  now: number): Record<string, unknown> | null {
  const v = value as Record<string, any> | null;
  if (l.accept_quest !== true || !v || typeof v !== "object" || v.lease_id !== l.lease_id || v.quest_id !== l.target_id ||
      v.expires_at_ms !== l.expires_at_ms || !integer(v.observed_at_ms, 1, MAX_SAFE) || v.observed_at_ms >= l.expires_at_ms ||
      v.observed_at_ms > now + 999 || !ACQUISITION_STAGES[v.stage] || !integer(v.giver_guid, 0, 0xffffffff) ||
      !integer(v.giver_entry, 0, 0xffffffff) || !integer(v.distance_milliyards, -1, 100_000_000) ||
      (v.giver_guid === 0) !== (v.giver_entry === 0) || (v.giver_guid === 0 && v.distance_milliyards !== -1) ||
      !Array.isArray(v.counts) || v.counts.length !== 8) return null;
  const counts: number[] = [];
  for (const c of v.counts) {
    if (!integer(c, 0, 65535)) return null;
    counts.push(c);
  }
  if (counts[0] !== 1 || counts[7]! > 1 || counts[ACQUISITION_STAGES[v.stage]! - 1]! < 1 ||
      (counts[7] === 1 && v.stage !== "accepted")) return null;
  return { lease_id: l.lease_id, quest_id: l.target_id, expires_at_ms: l.expires_at_ms, observed_at_ms: v.observed_at_ms,
    stage: v.stage, giver_guid: v.giver_guid, giver_entry: v.giver_entry, distance_milliyards: v.distance_milliyards, counts };
}

/**
 * The quest.execution.failed payload of expireOne() for a native observation taken at `at` (terminal or read).
 * `deadline` = the observation is the deadline's (else an early native retirement).
 */
export function failurePayload(l: QuestLease, obs: OwnedObservation, at: number, deadline: boolean): Record<string, unknown> {
  const admission = obs.admission_status === "admitted" || obs.admission_status === "retired" || obs.admission_status === "unobserved"
    ? obs.admission_status : "unknown";
  let retirement: string | undefined;
  let clearAt: number | undefined;
  let trace: Record<string, unknown> | null = null;
  if (admission === "admitted" || admission === "retired") trace = acquisitionTrace(obs.acquisition_trace, l, at);
  if (admission === "retired" && typeof obs.retirement_reason === "string" &&
      (RETIREMENT_REASONS as readonly string[]).includes(obs.retirement_reason)) {
    retirement = obs.retirement_reason;
    const c = obs.objective_clear_at_ms;
    if (integer(c, 1, MAX_SAFE) && c < l.expires_at_ms && c <= at + 999) clearAt = c;
  }
  const reason = admission === "unobserved" ? "native_admission_unobserved"
    : admission === "retired" ? "native_lease_retired" : "lease_expired";
  return {
    execution_lease_id: l.lease_id, activity_id: l.activity_id, activity_version: l.activity_version, quest_id: l.target_id,
    outcome: "failed", reason, native_admission_status: admission,
    ...(retirement ? { native_retirement_reason: retirement } : {}),
    ...(clearAt !== undefined ? { native_objective_clear_observed_at_ms: clearAt } : {}),
    ...(trace ? { native_acquisition_trace: trace } : {}),
    eligible_target_ids: [], available_adapters: [],
    evidence_source: deadline ? "native_execution_deadline" : "native_execution_retirement",
  };
}

/** The quest.execution.failed payload of a revoked plan (publishRevocation). */
export function revocationPayload(row: QuestLease): Record<string, unknown> {
  return { execution_lease_id: row.lease_id, activity_id: row.activity_id, activity_version: row.activity_version,
    quest_id: row.target_id, outcome: "failed", reason: "soul_plan_revoked", native_admission_status: "revoked",
    eligible_target_ids: [], available_adapters: [], evidence_source: "native_execution_revocation" };
}

/** Deliver with bounded retries (3.3.5 re-enqueued from drive() until the FIFO accepted it). */
async function deliver(ctx: AdapterContext, send: () => boolean): Promise<boolean> {
  for (let attempt = 0; attempt < 30; attempt++) {
    if (send()) return true;
    await ctx.sleep(1000);
  }
  return false;
}

interface Counters {
  alive?: boolean; in_combat?: boolean; in_battleground?: boolean; in_bg_queue?: boolean; in_dungeon?: boolean;
  group_id?: number; is_playerbot?: boolean;
}

/**
 * pvp_protected / pvp_ready_pilot of 13_continuous_quest_execution.lua: a body the soul PvP family has a job for, or
 * a ready Warsong pilot, is not claimed for a quest. Installed by the Warsong family (F18); absent = none.
 */
export const questClaimHooks: { pvpProtected: (ctx: AdapterContext, guid: number) => boolean } = { pvpProtected: () => false };

/** claim()'s protected actor: dead, fighting, PvP, a dungeon, a group. */
function protectedBody(c: Counters | undefined): boolean {
  return !c || c.alive !== true || c.in_combat !== false || c.in_battleground !== false || c.in_bg_queue !== false ||
    c.in_dungeon !== false || c.group_id !== 0 || c.is_playerbot !== true;
}

async function counters(ctx: AdapterContext, guid: number, generation: number): Promise<Counters | undefined> {
  return (await tryObserve(ctx, guid, generation, ["quest_counters"]))?.quest_counters as Counters | undefined;
}

function validClaim(l: any, now: number): l is { lease_id: string; activity_id: string; activity_version: number; adapter: string;
  target_id: number; expires_at_ms: number; accept_quest?: boolean } {
  return !!l && uuid(l.lease_id) && uuid(l.activity_id) && l.adapter === "quest" && integer(l.activity_version, 1, MAX_SAFE) &&
    integer(l.target_id, 1, 0xffffffff) && integer(l.expires_at_ms, 1, MAX_SAFE) && now < l.expires_at_ms;
}

/** After an indeterminate terminal: read the exact request at its deadline (3.3.5 read before reporting). */
async function readOwned(ctx: AdapterContext, l: QuestLease): Promise<OwnedObservation | null> {
  const body = bodyOf(ctx, l.guid);
  if (!body || body.generation !== l.generation) return null;
  const data = await tryObserve(ctx, l.guid, l.generation, ["owned_quest"], {
    lease_id: l.lease_id, quest_id: l.target_id, group_id: 0, expires_at_ms: l.expires_at_ms, accept_quest: l.accept_quest });
  return (data?.owned_quest as OwnedObservation | undefined) ?? null;
}

async function report(ctx: AdapterContext, l: QuestLease, obs: OwnedObservation, at: number, deadline: boolean): Promise<void> {
  const t = questTable(ctx);
  // Freeze evidence across outbox retries: a later read must not rewrite the recorded reason.
  l.failure ??= failurePayload(l, obs, at, deadline);
  const delivered = await deliver(ctx, () => {
    const body = bodyOf(ctx, l.guid);
    // Never report a prior body's lease on a new login.
    if (!body || body.generation !== l.generation || t.active.get(l.guid) !== l) return true;
    return enqueueLifeEvent(ctx, { guid: l.guid, generation: l.generation }, l.soul_id, "quest.execution.failed",
      `quest:execution:${l.lease_id}:failed`, l.failure!);
  });
  if (delivered && t.active.get(l.guid) === l) {
    t.active.delete(l.guid);
    count(ctx, "native_failed");
  }
}

/** expireOne(): one terminal per lease; completion and revocation are reported elsewhere. */
async function follow(ctx: AdapterContext, l: QuestLease, handle: LeaseHandle): Promise<void> {
  const t = questTable(ctx);
  const terminal: LeaseTerminal = await handle.terminal;
  if (t.active.get(l.guid) !== l) return;   // completed (decorated), revoked, or replaced
  if (terminal.phase === "completed") {
    t.active.delete(l.guid);
    return;
  }
  if (terminal.phase === "cancelled" && terminal.reason === "soul_plan_revoked") return;   // the revocation reports it
  const receipt = terminal.receipt as OwnedObservation;
  if (!terminal.synthetic && (terminal.phase === "failed" || terminal.phase === "expired") &&
      typeof receipt.admission_status === "string") {
    const at = terminal.observed_at_ms;
    await report(ctx, l, receipt, at, at >= l.expires_at_ms);
    return;
  }
  if (terminal.phase === "revoked" && !terminal.synthetic) {
    // The body left the world or logged in again: no report for the prior body. A fresh snapshot of the current
    // login lets the soul retire and reappraise the plan (fenceBatch).
    t.active.delete(l.guid);
    const boot = hubBoot(ctx);
    const body = bodyOf(ctx, l.guid);
    if (boot && body && body.generation !== l.generation) await publishSnapshot(ctx, boot, { soul_id: l.soul_id, character_guid: l.guid }, body);
    return;
  }
  // Denied (never admitted: unobserved), or no engine terminal: wait for the deadline and read the native request,
  // never an early failure (3.3.5: unknown/queued admission must not become an early failure).
  const wait = l.expires_at_ms - ctx.now();
  if (wait > 0) await ctx.sleep(wait);
  if (t.active.get(l.guid) !== l) return;
  const denied = terminal.phase === "denied";
  const obs = (await readOwned(ctx, l)) ?? (denied ? { admission_status: "unobserved" } : null);
  if (!obs) {
    const body = bodyOf(ctx, l.guid);
    if (!body || body.generation !== l.generation) t.active.delete(l.guid);
    else await report(ctx, l, { admission_status: "unknown" }, ctx.now(), true);
    return;
  }
  await report(ctx, l, obs, ctx.now(), true);
}

/** claim(): returns whether the candidate's slot was consumed. */
export function claimQuest(claim: LifeClaim): boolean {
  const { ctx, boot, candidate, body } = claim;
  const guid = body.player.guid;
  const soul = candidate.soul_id;
  const generation = body.generation;
  const t = questTable(ctx);
  if (t.pending.has(guid) || t.active.has(guid)) return false;
  t.pending.add(guid);
  ctx.background("quest-claim", async (bg) => {
    let claimed: unknown = null;
    try {
      if (protectedBody(await counters(bg, guid, generation)) || questClaimHooks.pvpProtected(bg, guid)) return;
      // A durable candidate does not populate this process's identity cache: hydrate before consuming a one-shot lease.
      const mapped = knownSoulForBot(bg, guid);
      if (mapped !== soul) {
        if (mapped !== null) {
          count(bg, "mapping_mismatch");
          return;
        }
        count(bg, "mapping_lookup");
        if ((await soulForBot(bg, guid)) !== soul) return;
        count(bg, "mapping_ready");
      }
      count(bg, "claim_requested");
      const res = await callRoute(featureRoutes.continuousLife, "/quest-executions/claim",
        { soul_id: soul, boot_id: boot, character_guid: guid, actor_generation: generation });
      if (res.status !== 200) {
        count(bg, "claim_failed");
        return;
      }
      if (!validClaim(res.json, bg.now())) {
        count(bg, "claim_invalid");
        return;
      }
      claimed = res.json;
    } finally {
      t.pending.delete(guid);
    }
    const c = claimed as any;
    if (!c || t.attempted.has(c.lease_id)) return;
    const current = bodyOf(bg, guid);
    if (!current || hubBoot(bg) !== boot || current.generation !== generation || knownSoulForBot(bg, guid) !== soul) {
      count(bg, "claim_stale");
      return;
    }
    t.attempted.add(c.lease_id);
    const l: QuestLease = { lease_id: c.lease_id, activity_id: c.activity_id, activity_version: c.activity_version,
      target_id: c.target_id, expires_at_ms: c.expires_at_ms, soul_id: soul, generation, accept_quest: c.accept_quest === true, guid };
    // A post-claim actor change leaves an issued one-shot lease: keep it until the deadline, reconcile it, never replay.
    t.active.set(guid, l);
    const fence = fenceFor(bg, guid, { ttl_ms: l.expires_at_ms - bg.now() });
    if (!fence || protectedBody(await counters(bg, guid, generation)) || questClaimHooks.pvpProtected(bg, guid)) {
      count(bg, "command_failed");
      void follow(bg, l, deniedHandle(l));
      return;
    }
    fence.expires_at_ms = l.expires_at_ms;
    const handle = lease(bg, { adapter: l.accept_quest ? "quest_acquire" : "quest_activity", lease_id: l.lease_id, fence,
      params: { quest_id: l.target_id, group_id: 0 } });
    l.handle = handle;
    count(bg, "command_sent");
    await follow(bg, l, handle);
  });
  return true;
}

/** A handle for a lease that was never sent (the native request stays unobserved). */
function deniedHandle(l: QuestLease): LeaseHandle {
  const terminal = Promise.resolve<LeaseTerminal>({ lease_id: l.lease_id, phase: "denied", reason: "not_sent", receipt: {},
    observed_at_ms: 0, synthetic: true });
  return { lease_id: l.lease_id, adapter: "quest_activity", fence: {} as never, admitted: Promise.resolve({ ok: false, admitted: false, data: {} }),
    terminal, phase: () => "denied", onUpdate() {}, step: () => Promise.reject(new AdapterActionError("lease_terminal")), cancel() {} };
}

/** apply_revocation(row): the exact native request is tombstoned, then the failure is published once. */
export function revokeQuest(ctx: AdapterContext, row: Record<string, unknown>): boolean {
  const t = questTable(ctx);
  if (!uuid(row.lease_id) || !uuid(row.activity_id) || !integer(row.activity_version, 1, MAX_SAFE) ||
      !integer(row.soul_id, 1, 0xffffffff) || !integer(row.character_guid, 1, 0xffffffff) ||
      !integer(row.actor_generation, 0, MAX_SAFE) || !integer(row.target_id, 1, 0xffffffff) ||
      !integer(row.expires_at_ms, 1, MAX_SAFE) || typeof row.accept_quest !== "boolean" || t.revokedSeen.has(row.lease_id)) return false;
  const body = bodyOf(ctx, row.character_guid);
  const l = t.active.get(row.character_guid);
  if (!body || body.generation !== row.actor_generation || !l || l.lease_id !== row.lease_id || !l.handle) return false;
  const handle = l.handle;
  const receipt: QuestLease = { ...l, activity_id: row.activity_id, activity_version: row.activity_version, target_id: row.target_id };
  ctx.background("quest-revoke", async (bg) => {
    let revoked = false;
    try {
      revoked = (await handle.step("revoke")).revoked === true;
    } catch {
      revoked = false;
    }
    // A failed native stop is not a terminal outcome; the next poll may try again. Never replayed once done.
    if (!revoked || t.revokedSeen.has(row.lease_id as string)) return;
    t.revokedSeen.add(row.lease_id as string);
    if (t.active.get(l.guid) === l) t.active.delete(l.guid);
    count(bg, "native_revoked");
    await deliver(bg, () => {
      const current = bodyOf(bg, l.guid);
      if (!current || current.generation !== l.generation) return true;
      return enqueueLifeEvent(bg, { guid: l.guid, generation: l.generation }, l.soul_id, "quest.execution.failed",
        `quest:execution:${l.lease_id}:revoked`, revocationPayload(receipt));
    });
  });
  return true;
}

/** decorate_completion(): the owned lease's quest reward carries the lease and, when native, its witness. */
export function decorateCompletion(ctx: AdapterContext, guid: number, quest: number, payload: Record<string, unknown>,
  observedAt: number, event?: EventOf<"player.quest_complete">): boolean {
  const t = questTable(ctx);
  const l = t.active.get(guid);
  const generation = event?.player.generation ?? sessionOf(ctx, guid)?.generation;
  if (!l || l.target_id !== quest || l.generation !== generation) return false;
  payload.execution_lease_id = l.lease_id;
  payload.activity_id = l.activity_id;
  payload.activity_version = l.activity_version;
  // Copy the native completion observation of the original hook/body/lease only; a missing witness never fabricates
  // progress or replays reward execution. Ms precision: the reward itself must fall inside the lease.
  const completeAt = event?.objective_complete_at_ms;
  if (event?.lease_id === l.lease_id && integer(observedAt, 1, MAX_SAFE) && observedAt <= ctx.now() && observedAt < l.expires_at_ms &&
      integer(completeAt, 1, MAX_SAFE) && completeAt < l.expires_at_ms && completeAt <= observedAt + 999 &&
      integer(payload.level, 1, 80) && integer(payload.xp, 0, 0xffffffff)) {
    payload.native_quest_witness = { lease_id: l.lease_id, quest_id: quest, character_guid: guid, actor_generation: l.generation,
      boot_id: currentBoot(ctx), objective_complete_at_ms: completeAt, reward_observed_at_ms: observedAt, level: payload.level,
      xp: payload.xp, rewarded: true, evidence_source: "native_owned_quest_reward" };
  }
  t.active.delete(guid);
  return true;
}

/** has_fresh_snapshot(p, now): a quest.snapshot of this body's soul and login within 90 s (absent pieces: permissive). */
export function hasFreshSnapshot(ctx: AdapterContext, receiver: PlayerRef, nowS: number): boolean {
  const boot = currentBoot(ctx);
  if (!boot) return true;
  const soul = knownSoulForBot(ctx, receiver.guid);
  const at = soul ? snapshotPublishedAt(ctx, boot, soul, receiver.generation ?? 0) : null;
  return at !== null && nowS - at <= 90;
}

const hints = (c: { quest_hints?: unknown }) => Array.isArray(c.quest_hints) && c.quest_hints.length <= 20 ? c.quest_hints : [];

lifeHub.claimers.set("quest", claimQuest);
lifeHub.revokers.set("quest", revokeQuest);
lifeHub.contributors.push({
  readers: () => ["quest_snapshot"],
  params: (candidate) => ({ quest_hints: hints(candidate) }),
  contribute: ({ observed }) => {
    const ids = observed.quest_snapshot?.acquire_quest_ids;
    return { fields: { acquire_quest_ids: Array.isArray(ids) ? ids.filter((id) => integer(id, 1, 0xffffffff)).slice(0, 20) : [] } };
  },
});
questCompletionHooks.decorate = (ctx, guid, quest, payload, observedAt, event) => {
  decorateCompletion(ctx, guid, quest, payload, observedAt, event);
};
setCalloutHooks({ freshSnapshot: hasFreshSnapshot });
