// The continuous-life execution hub on protocol v2 (the dispatch loop of
// lua/scripts/13_continuous_quest_execution.lua): every 5 s, poll the soul-approved
// plans of this boot (/soul/life/quest-executions/candidates), hand each approved
// candidate to the family that owns its adapter, and publish due quest.snapshot
// observations of cohort bodies so the souls can decide.
//
// Families register here (docs/ADAPTER_PROTOCOL_V2.md, "continuous life hub"):
//   lifeHub.claimers.set(adapter, claim)      return_home, leave_instance (recovery.ts),
//                                             leave_party (party-departure.ts); quest (F6), gather (F11)
//   lifeHub.revokers.set(adapter, revoke)      soul plan revocations for quest / gather leases
//   lifeHub.contributors.push(contribute)      quest.snapshot payload fields a family observes
//
// A claim is started synchronously and runs in the background; it returns
// whether it consumed the candidate's slot. Up to five fixed-cohort claims and
// one other claim per poll, earliest deadline first, one per body.

import { featureRoutes } from "./feature-routes.ts";
import { enqueueLifeEvent } from "./life-events.ts";
import { callRoute, type AdapterContext, type Controller } from "./runtime.ts";
import { AdapterActionError, currentBoot, observe, sessionOf, type SessionState } from "./v2.ts";
import { continuousExecutionEnabled } from "./controllers/config.ts";
import { nativeSessionsReady } from "./controllers/native-sessions.ts";

export const LIFE_POLL_MS = 5_000;
const POLL_WATCHDOG_MS = 15_000;
const MAX_CANDIDATES = 20;

export interface LifeCandidate {
  soul_id: number;
  character_guid: number;
  actor_generation?: number;
  adapter?: string;
  target_id?: number;
  expires_at_ms?: number;
  fixed_cohort_execution?: boolean;
  due_cohort_review?: boolean;
  quest_hints?: number[];
  observe_gathering?: boolean;
  observe_dungeon?: boolean;
  observe_party_departure?: boolean;
  observe_duel?: boolean;
  [key: string]: unknown;
}

export interface LifeClaim {
  ctx: AdapterContext;
  boot: string;
  candidate: LifeCandidate;
  body: SessionState;
}

export interface SnapshotInput {
  ctx: AdapterContext;
  boot: string;
  candidate: LifeCandidate;
  body: SessionState;
  /** The readers this snapshot ran (recovery_state, party_departure_opportunity, and contributors' kinds). */
  observed: Record<string, Record<string, unknown>>;
}

export interface Contributor {
  /** Extra reader kinds this family wants on the snapshot's observe. */
  readers?: (candidate: LifeCandidate) => string[];
  /** Reader params this family adds to the snapshot's observe (merged; F6 quest_snapshot `quest_hints`). */
  params?: (candidate: LifeCandidate) => Record<string, unknown>;
  /** Payload fields; may return a native instant for the event (a loot read). */
  contribute: (input: SnapshotInput) => { fields: Record<string, unknown>; nativeOccurred?: number } | null;
  /** True when the family published this body's observation itself (the 3.3.5 observe_group short-circuit). */
  preempt?: (input: SnapshotInput) => Promise<boolean>;
}

export const lifeHub: {
  claimers: Map<string, (claim: LifeClaim) => boolean>;
  revokers: Map<string, (ctx: AdapterContext, row: Record<string, unknown>) => boolean>;
  contributors: Contributor[];
  questGuards: Array<(ctx: AdapterContext, body: SessionState) => boolean>;
} = { claimers: new Map(), revokers: new Map(), contributors: [], questGuards: [] };

interface HubState {
  pending: boolean;
  pendingSince: number;
  nextPoll: number;
  candidateCursor: number;
  bootstrapCursor: number;
  snapshots: Map<string, number>;
  stats: Map<string, number>;
  nextReport: number;
}

function hub(ctx: AdapterContext): HubState {
  return ctx.state<HubState>("life-hub", () => ({
    pending: false, pendingSince: 0, nextPoll: 0, candidateCursor: 0, bootstrapCursor: 0,
    snapshots: new Map(), stats: new Map(), nextReport: 0,
  }));
}

export function count(ctx: AdapterContext, key: string): void {
  const s = hub(ctx).stats;
  s.set(key, (s.get(key) ?? 0) + 1);
}

/** The online bot body of a candidate (resolve()), or null. */
export function bodyOf(ctx: AdapterContext, guid: number): SessionState | null {
  const s = sessionOf(ctx, guid);
  return s && s.online && s.player.is_bot ? s : null;
}

/** The hub's boot: the core's current boot, registered as the native runtime. */
export function hubBoot(ctx: AdapterContext): string | null {
  const boot = currentBoot(ctx);
  return boot && nativeSessionsReady(ctx) === boot ? boot : null;
}

/** soul.observe that answers null instead of throwing (body gone, stale generation, reader refused). */
export async function tryObserve(ctx: AdapterContext, guid: number, generation: number, kinds: string[],
  params?: Record<string, unknown>): Promise<Record<string, Record<string, unknown>> | null> {
  try {
    return await observe(ctx, guid, generation, kinds, params);
  } catch (err) {
    if (!(err instanceof AdapterActionError)) console.error("[adapter] observe failed:", err);
    return null;
  }
}

/** A reader object without the protocol's own fields. */
export function readerFields(row: Record<string, unknown> | undefined, drop: readonly string[] = []): Record<string, unknown> | null {
  if (!row) return null;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) if (k !== "observed_at_ms" && k !== "snapshot" && !drop.includes(k)) out[k] = v;
  return out;
}

const integer = (v: unknown, min: number, max: number): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;

/** snapshot(): publish a due quest.snapshot for a cohort body. True when queued. */
export async function publishSnapshot(ctx: AdapterContext, boot: string, candidate: LifeCandidate, body: SessionState): Promise<boolean> {
  const h = hub(ctx);
  const generation = body.generation;
  const key = `${boot}:${candidate.soul_id}:${generation}`;
  // Only an authenticated server-selected due fixed-cohort review uses the shorter interval. This never renews a lease.
  const interval = candidate.due_cohort_review === true ? 60 : 600;
  const nowS = Math.floor(ctx.now() / 1000);
  const prior = h.snapshots.get(key);
  if (prior !== undefined && nowS - prior < interval) return false;
  const kinds = ["recovery_state"];
  if (candidate.observe_party_departure === true) kinds.push("party_departure_opportunity");
  for (const c of lifeHub.contributors) for (const k of c.readers?.(candidate) ?? []) if (!kinds.includes(k)) kinds.push(k);
  const params: Record<string, unknown> = {};
  for (const c of lifeHub.contributors) Object.assign(params, c.params?.(candidate) ?? {});
  const observed = await tryObserve(ctx, body.player.guid, generation, kinds, Object.keys(params).length ? params : undefined);
  if (!observed) return false;
  const current = bodyOf(ctx, body.player.guid);
  if (!current || current.generation !== generation || hubBoot(ctx) !== boot) return false;
  for (const c of lifeHub.contributors) {
    if (!c.preempt) continue;
    try {
      if (await c.preempt({ ctx, boot, candidate, body: current, observed })) {
        h.snapshots.set(key, nowS);
        return true;
      }
    } catch (err) {
      console.error("[adapter] snapshot preempt failed:", err);
    }
  }
  const reviewSlot = Math.floor(nowS / interval);
  const payload: Record<string, unknown> = {
    eligible_target_ids: [], available_adapters: [], evidence_source: "native_quest_log",
    recovery: readerFields(observed.recovery_state) ?? undefined,
    acquire_quest_ids: [], gathering_observations: [], duel_observations: [],
  };
  if (candidate.observe_party_departure === true) {
    const row = observed.party_departure_opportunity;
    if (row && row.available === true) {
      payload.party_departure = { ...readerFields(row, ["available"]), soul_id: candidate.soul_id, boot_id: boot,
        actor_generation: generation, observed_at_ms: ctx.now() };
    }
  }
  let nativeOccurred: number | undefined;
  for (const c of lifeHub.contributors) {
    try {
      const out = c.contribute({ ctx, boot, candidate, body: current, observed });
      if (!out) continue;
      Object.assign(payload, out.fields);
      if (out.nativeOccurred !== undefined) nativeOccurred = out.nativeOccurred;
    } catch (err) {
      console.error("[adapter] snapshot contributor failed:", err);
    }
  }
  const queued = enqueueLifeEvent(ctx, { guid: body.player.guid, generation }, candidate.soul_id, "quest.snapshot",
    `quest:snapshot:soul:${candidate.soul_id}:generation:${generation}:review:${interval}:${reviewSlot}`, payload, nativeOccurred);
  if (queued) h.snapshots.set(key, nowS);
  if (h.snapshots.size > 4096) for (const k of [...h.snapshots.keys()].slice(0, 1024)) h.snapshots.delete(k);
  return queued;
}

interface CandidatesResponse {
  boot_id?: string;
  candidates?: LifeCandidate[];
  bootstrap_candidates?: LifeCandidate[];
  revocations?: Record<string, unknown>[];
}

async function handleCandidates(ctx: AdapterContext, boot: string, result: CandidatesResponse): Promise<void> {
  const h = hub(ctx);
  if (result.boot_id !== boot || hubBoot(ctx) !== boot || !Array.isArray(result.candidates) ||
      result.candidates.length > MAX_CANDIDATES || !Array.isArray(result.bootstrap_candidates) ||
      result.bootstrap_candidates.length > MAX_CANDIDATES) return;
  if (Array.isArray(result.revocations) && result.revocations.length <= MAX_CANDIDATES) {
    for (const row of result.revocations) {
      const revoke = lifeHub.revokers.get(String(row.adapter ?? "quest"));
      try {
        revoke?.(ctx, row);
      } catch (err) {
        console.error("[adapter] revocation failed:", err);
      }
    }
  }
  const candidates = result.candidates;
  const n = candidates.length;
  // A thirty-second independent consent cannot wait behind five-minute quest plans: earliest deadline first, then the
  // rotating scan. Every claim still repeats the exact scope/body/boot/consent checks.
  const order = Array.from({ length: n }, (_, offset) => ({ index: (h.candidateCursor + offset) % n, rank: offset }));
  const deadline = (i: number) => {
    const c = candidates[i];
    return c && integer(c.expires_at_ms, 1, Number.MAX_SAFE_INTEGER) ? c.expires_at_ms : Number.MAX_SAFE_INTEGER;
  };
  order.sort((a, b) => deadline(a.index) - deadline(b.index) || a.rank - b.rank);
  let admittedAny = false;
  let cohortClaims = 0, otherClaims = 0;
  const seen = new Set<number>();
  for (const { index } of order) {
    const c = candidates[index];
    if (!c || !integer(c.soul_id, 1, 0xffffffff) || !integer(c.character_guid, 1, 0xffffffff) ||
        !integer(c.actor_generation, 0, Number.MAX_SAFE_INTEGER) || seen.has(c.character_guid)) continue;
    const fixed = c.fixed_cohort_execution === true;
    if (fixed ? cohortClaims >= 5 : otherClaims >= 1) continue;
    seen.add(c.character_guid);
    const body = bodyOf(ctx, c.character_guid);
    if (!body) continue;
    const adapter = c.adapter ?? "quest";
    let admitted = false;
    const claim = lifeHub.claimers.get(adapter);
    if (adapter === "return_home" || adapter === "leave_instance") admitted = !!claim?.({ ctx, boot, candidate: c, body });
    else if (body.generation === c.actor_generation) {
      // 3.3.5 claim(): never a quest lease for a body another family protects (pvp_protected / pvp_ready_pilot).
      const guarded = adapter === "quest" && lifeHub.questGuards.some((guard) => guard(ctx, body));
      admitted = !guarded && !!claim?.({ ctx, boot, candidate: c, body });
    }
    else if (adapter === "quest") admitted = await publishSnapshot(ctx, boot, c, body);
    if (admitted) {
      h.candidateCursor = index;
      admittedAny = true;
      if (fixed) cohortClaims += 1;
      else otherClaims += 1;
    }
  }
  if (n > 0 && !admittedAny) h.candidateCursor = (h.candidateCursor + 1) % n;
  // Execution and observation have separate bounded slots: approved plans must not starve due-review snapshots.
  const boots = result.bootstrap_candidates;
  let queued = 0;
  for (let offset = 0; offset < boots.length; offset++) {
    const index = (h.bootstrapCursor + offset) % boots.length;
    const c = boots[index]!;
    if (!c || !integer(c.soul_id, 1, 0xffffffff) || !integer(c.character_guid, 1, 0xffffffff)) continue;
    const body = bodyOf(ctx, c.character_guid);
    if (body && await publishSnapshot(ctx, boot, c, body)) {
      h.bootstrapCursor = index;
      queued += 1;
      if (c.due_cohort_review !== true || queued >= 5) return;
    }
  }
  if (boots.length > 0 && queued === 0) h.bootstrapCursor = (h.bootstrapCursor + 1) % boots.length;
}

function poll(ctx: AdapterContext): void {
  const h = hub(ctx);
  const now = ctx.now();
  if (h.pending) {
    if (now - h.pendingSince < POLL_WATCHDOG_MS) return;
    h.pending = false;
  }
  if (now < h.nextPoll) return;
  const boot = hubBoot(ctx);
  if (!boot) return;
  h.nextPoll = now + LIFE_POLL_MS;
  h.pending = true;
  h.pendingSince = now;
  ctx.background("life-hub-poll", async (bg) => {
    try {
      const res = await callRoute<CandidatesResponse>(featureRoutes.continuousLife, `/quest-executions/candidates?boot_id=${boot}`, null);
      if (res.status === 200 && res.json) await handleCandidates(bg, boot, res.json);
    } finally {
      h.pending = false;
    }
  });
  if (now >= h.nextReport) {
    h.nextReport = now + 60_000;
    const fields = [...h.stats].map(([k, v]) => `${k}=${v}`).join(" ");
    if (fields) console.log(`[adapter] life_dispatch ${fields}`);
  }
}

export const continuousLifeController: Controller<"world.snapshot"> = {
  name: "continuous-life",
  feature: "continuous_life",
  kinds: ["world.snapshot"],
  handle(ctx) {
    if (!continuousExecutionEnabled()) return;
    poll(ctx);
  },
};

/** When this boot last published a quest.snapshot for (soul, generation), in seconds; null when never (F6 has_fresh_snapshot). */
export function snapshotPublishedAt(ctx: AdapterContext, boot: string, soul: number, generation: number): number | null {
  return hub(ctx).snapshots.get(`${boot}:${soul}:${generation}`) ?? null;
}
