// F17 continuous duels, paired authority (lua/scripts/12_continuous_duel.lua) on
// protocol v2: two independent plans, one consumed pair, two native actor receipts.
//
// - Opportunities: a cohort body's quest.snapshot carries its duel_observations (the
//   engine's duel_peers reader; life-hub contributor), so each soul decides alone.
// - Every 5 s the approved pairs of this boot (/soul/life/duel-pairs/candidates) are
//   claimed: both bodies re-observe each other, the pair is claimed, both re-observe
//   again, the bilateral one-shot dispatch is authorized, both re-observe a third time,
//   and the engine's duel_pair lease (both bodies' leases at once, soul holds on both)
//   is started exactly once on the lower soul's body.
// - The engine owns the motor and the receipt sites; its terminal carries both native
//   receipts. Only two reciprocal, agreeing receipts become the two souls' separate
//   duel.completed / duel.failed life events. Anything else is durable reconciliation
//   (no invented win or failure), as on 3.3.5.
// - Revocations of cancelled/suspended plans reach the engine as bot.duel_revoke.
//
// The decisions are the 3.3.5 routes' own (soul-runtime/continuous-duel*.ts); this
// controller only orchestrates. It is feature `continuous_duel`, which the 3.3.5 Lua
// adapter never hands over (3.3.5 keeps 12_continuous_duel.lua).

import { featureRoutes } from "./feature-routes.ts";
import { knownSoulForBot, soulForBot } from "./bot-souls.ts";
import { enqueueLifeEvent } from "./life-events.ts";
import { bodyOf, count, hubBoot, lifeHub, tryObserve, type LifeCandidate, type LifeClaim, type SnapshotInput } from "./continuous-life.ts";
import { callRoute, type AdapterContext, type Controller } from "./runtime.ts";
import { fenceFor, lease, type LeaseTerminal, type SessionState } from "./v2.ts";
import { continuousExecutionEnabled } from "./controllers/config.ts";
import { autonomousDuelEnabled, duelCohort } from "./duel-cohort.ts";
import { fixedCohortSize } from "../jev.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const DUEL_POLL_MS = 5_000;
const POLL_WATCHDOG_MS = 8_000;   // 12_continuous_duel.lua: an unanswered candidates poll is abandoned after 8 s
const COHORT_REFRESH_MS = 60_000;
const RECONCILE_AFTER_MS = 30_000;
/** A claimed pair's immutable deadline is at most this far ahead (claim validation, 12_continuous_duel.lua). */
export const DUEL_PAIR_MAX_MS = 121_000;

export const OBSERVATION_KEYS = ["boot_id", "soul_id", "character_guid", "actor_generation", "native_generation",
  "peer_soul_id", "peer_character_guid", "peer_actor_generation", "peer_native_generation", "map_id",
  "actor_phase_mask", "peer_phase_mask"] as const;
export const BINDING_KEYS = ["pairId", "leaseId", "peerLeaseId", "bootId", "soulId", "peerSoulId", "activityId",
  "activityVersion", "characterGuid", "peerCharacterGuid", "actorGeneration", "peerActorGeneration", "nativeGeneration",
  "peerNativeGeneration", "mapId", "actorPhaseMask", "peerPhaseMask", "issuedAtMs", "expiresAtMs"] as const;
/** Facts both native receipts must agree on before either soul is told anything. */
export const SHARED_RECEIPT_KEYS = ["phase", "reason", "requested_at_ms", "started_at_ms", "ended_at_ms", "arbiter_guid",
  "end_type", "winner_character_guid", "native_damage_finish"] as const;
// The engine row's own fields (DuelPeerObservationSchema is strict); the sidecar adds boot, souls and login generations.
const NATIVE_ROW_KEYS = ["character_guid", "peer_character_guid", "native_generation", "peer_native_generation", "map_id",
  "actor_phase_mask", "peer_phase_mask", "distance_yards", "outdoor_solo_bot_pair", "execution_available",
  "evidence_source"] as const;

export type DuelObservation = Record<string, unknown> & { soul_id: number; character_guid: number; actor_generation: number };
export interface DuelBinding {
  pairId: string; leaseId: string; peerLeaseId: string; bootId: string; soulId: number; peerSoulId: number;
  activityId: string; activityVersion: number; characterGuid: number; peerCharacterGuid: number; actorGeneration: number;
  peerActorGeneration: number; nativeGeneration: number; peerNativeGeneration: number; mapId: number; actorPhaseMask: number;
  peerPhaseMask: number; issuedAtMs: number; expiresAtMs: number; dispatchAuthorizedAtMs?: number;
}
export interface DuelPair { pair_id: string; bindings: [DuelBinding, DuelBinding] }

interface ActivePair {
  pair: DuelPair;
  boot: string;
  queued: [boolean, boolean];
  admitted: boolean;
}

interface DuelTable {
  pending: Set<number>;
  active: Map<string, ActivePair>;
  attempted: Set<string>;
  pollPending: boolean;
  pollSince: number;
  nextPoll: number;
  cohort: Set<number>;
  cohortAt: number;
  cohortPending: boolean;
}

function table(ctx: AdapterContext): DuelTable {
  return ctx.state<DuelTable>("continuous-duel", () => ({
    pending: new Set(), active: new Map(), attempted: new Set(), pollPending: false, pollSince: 0, nextPoll: 0,
    cohort: new Set(), cohortAt: -Infinity, cohortPending: false,
  }));
}

const integer = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v);

function sizeOk(): number | null {
  try {
    return fixedCohortSize();
  } catch {
    return null;
  }
}

/** Refresh the exact cohort's bodies (soul_playerbot) in the background, at most once a minute. */
function refreshCohort(ctx: AdapterContext): void {
  const t = table(ctx);
  if (t.cohortPending || ctx.now() - t.cohortAt < COHORT_REFRESH_MS) return;
  t.cohortPending = true;
  ctx.background("continuous-duel-cohort", async (bg) => {
    try {
      t.cohort = new Set((await duelCohort.bodies()).map((m) => m.character_guid));
      t.cohortAt = bg.now();
    } catch (err) {
      console.error("[adapter] duel cohort refresh failed:", err);
    } finally {
      t.cohortPending = false;
    }
  });
}

/** 12_continuous_duel.lua enabled(): the exact fixed cohort, continuous execution and the duel switch. */
export function duelEnabled(ctx: AdapterContext): boolean {
  const size = sizeOk();
  return size !== null && table(ctx).cohort.size === size && continuousExecutionEnabled() && autonomousDuelEnabled();
}

export function selected(ctx: AdapterContext, guid: unknown): guid is number {
  return integer(guid) && table(ctx).cohort.has(guid);
}

/** The engine's ReadSoulDuelObservation row, bound to this boot, both souls and both login generations. */
function annotate(raw: Record<string, unknown>, actor: SessionState, peer: SessionState, soul: number, peerSoul: number,
  boot: string, now: number): DuelObservation | null {
  if (raw.execution_available !== true || raw.outdoor_solo_bot_pair !== true || raw.evidence_source !== "native_duel_peer" ||
      raw.character_guid !== actor.player.guid || raw.peer_character_guid !== peer.player.guid) return null;
  const row: Record<string, unknown> = {};
  for (const key of NATIVE_ROW_KEYS) row[key] = raw[key];
  return { ...row, boot_id: boot, soul_id: soul, peer_soul_id: peerSoul, actor_generation: actor.generation,
    peer_actor_generation: peer.generation, observed_at_ms: now } as unknown as DuelObservation;
}

/** same(a, b, keys): every listed fact equal. */
export function same(a: Record<string, unknown> | null | undefined, b: Record<string, unknown> | null | undefined,
  keys: readonly string[]): boolean {
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  return keys.every((k) => a[k] === b[k]);
}

/** D.observe: a fresh native read of one exact pair, with the snapshot that fences the lease. */
export async function observePair(ctx: AdapterContext, actorGuid: number, peerGuid: number, soul: number, peerSoul: number,
  boot: string): Promise<{ row: DuelObservation; snapshot: string } | null> {
  if (!duelEnabled(ctx) || hubBoot(ctx) !== boot || soul === peerSoul || !selected(ctx, actorGuid) || !selected(ctx, peerGuid)) return null;
  const actor = bodyOf(ctx, actorGuid), peer = bodyOf(ctx, peerGuid);
  if (!actor || !peer) return null;
  if ((await soulForBot(ctx, actorGuid)) !== soul || (await soulForBot(ctx, peerGuid)) !== peerSoul) return null;
  const data = await tryObserve(ctx, actorGuid, actor.generation, ["duel_peers"], { peer: peerGuid });
  const raw = data?.duel_peers;
  const a = bodyOf(ctx, actorGuid), p = bodyOf(ctx, peerGuid);
  if (!raw || raw.available !== true || typeof raw.snapshot !== "string" || !a || !p ||
      a.generation !== actor.generation || p.generation !== peer.generation || hubBoot(ctx) !== boot) return null;
  const row = annotate(raw, a, p, soul, peerSoul, boot, ctx.now());
  return row ? { row, snapshot: raw.snapshot } : null;
}

/**
 * D.opportunities for a due quest.snapshot: the engine already enumerated the first 20 players within 15 yd by guid
 * and read only exact cohort peers; keep at most four whose souls are known. Enumerating is not sampling: a peer whose
 * mapping is not cached is only hydrated (the callback retains nothing and infers no consent).
 */
export function opportunities(ctx: AdapterContext, actor: SessionState, soul: number, boot: string,
  reading: Record<string, unknown> | undefined): DuelObservation[] {
  const result: DuelObservation[] = [];
  if (!duelEnabled(ctx) || !selected(ctx, actor.player.guid) || hubBoot(ctx) !== boot || !reading || !Array.isArray(reading.peers))
    return result;
  if (knownSoulForBot(ctx, actor.player.guid) !== soul) {
    void soulForBot(ctx, actor.player.guid).catch(() => undefined);
    return result;
  }
  for (const raw of reading.peers.slice(0, 20) as Record<string, unknown>[]) {
    const peerGuid = raw?.peer_character_guid;
    if (!selected(ctx, peerGuid) || peerGuid === actor.player.guid) continue;
    const peerSoul = knownSoulForBot(ctx, peerGuid);
    if (peerSoul === null) {
      void soulForBot(ctx, peerGuid).catch(() => undefined);
      continue;
    }
    const peer = bodyOf(ctx, peerGuid);
    const row = peer && peerSoul !== soul ? annotate(raw, actor, peer, soul, peerSoul, boot, ctx.now()) : null;
    if (row) {
      result.push(row);
      if (result.length >= 4) break;
    }
  }
  return result;
}

function validBinding(b: unknown, pairId: string, boot: string, o: DuelObservation, now: number): b is DuelBinding {
  const v = b as Partial<DuelBinding> | null;
  return !!v && typeof v === "object" && typeof v.leaseId === "string" && UUID.test(v.leaseId) &&
    typeof v.peerLeaseId === "string" && UUID.test(v.peerLeaseId) && typeof v.activityId === "string" && UUID.test(v.activityId) &&
    v.pairId === pairId && v.bootId === boot && v.soulId === o.soul_id && v.peerSoulId === o.peer_soul_id &&
    v.characterGuid === o.character_guid && v.peerCharacterGuid === o.peer_character_guid &&
    v.actorGeneration === o.actor_generation && v.peerActorGeneration === o.peer_actor_generation &&
    v.nativeGeneration === o.native_generation && v.peerNativeGeneration === o.peer_native_generation &&
    v.mapId === o.map_id && v.actorPhaseMask === o.actor_phase_mask && v.peerPhaseMask === o.peer_phase_mask &&
    integer(v.activityVersion) && v.activityVersion >= 1 && integer(v.expiresAtMs) &&
    v.expiresAtMs > now && v.expiresAtMs <= now + DUEL_PAIR_MAX_MS;
}

/** The claim answer of 12_continuous_duel.lua claimed(): two reciprocal bindings bound to the two origins. */
export function validPair(raw: unknown, origins: [DuelObservation, DuelObservation], boot: string, now: number): raw is DuelPair {
  const pair = raw as Partial<DuelPair> | null;
  if (!pair || typeof pair.pair_id !== "string" || !UUID.test(pair.pair_id) || !Array.isArray(pair.bindings) ||
      pair.bindings.length !== 2) return false;
  for (let i = 0; i < 2; i++) if (!validBinding(pair.bindings[i], pair.pair_id, boot, origins[i]!, now)) return false;
  const [a, b] = pair.bindings as [DuelBinding, DuelBinding];
  return a.leaseId !== b.leaseId && a.activityId !== b.activityId && a.peerLeaseId === b.leaseId &&
    b.peerLeaseId === a.leaseId && a.expiresAtMs === b.expiresAtMs;
}

/** A body still the same login, soul and boot (12_continuous_duel.lua resolve()). */
async function resolve(ctx: AdapterContext, guid: number, soul: number, generation: number, boot: string): Promise<SessionState | null> {
  const body = bodyOf(ctx, guid);
  if (!body || hubBoot(ctx) !== boot || !selected(ctx, guid) || body.generation !== generation) return null;
  return (await soulForBot(ctx, guid)) === soul ? body : null;
}

/** ReadSoulDuelReceipt checks for one actor's receipt against its immutable binding. */
export function receiptMatches(r: unknown, b: DuelBinding, boot: string): r is Record<string, unknown> {
  const v = r as Record<string, unknown> | null;
  return !!v && typeof v === "object" && v.lease_id === b.leaseId && v.peer_lease_id === b.peerLeaseId &&
    v.pair_id === b.pairId && v.boot_id === boot && v.native_generation === b.nativeGeneration &&
    v.peer_native_generation === b.peerNativeGeneration && v.character_guid === b.characterGuid &&
    v.peer_character_guid === b.peerCharacterGuid;
}

/** D.drive's certification: both receipts present, exact, reciprocal and terminal. Else null (reconciliation). */
export function agreedReceipts(terminal: LeaseTerminal, pair: DuelPair, boot: string):
  [Record<string, unknown>, Record<string, unknown>] | null {
  if (terminal.synthetic || (terminal.phase !== "completed" && terminal.phase !== "failed")) return null;
  const a = terminal.receipt.duel_receipt, b = terminal.receipt.peer_duel_receipt;
  if (!receiptMatches(a, pair.bindings[0], boot) || !receiptMatches(b, pair.bindings[1], boot) ||
      !same(a, b, SHARED_RECEIPT_KEYS) || typeof a.ended_at_ms !== "number" || a.ended_at_ms <= 0 ||
      (a.phase !== "completed" && a.phase !== "failed")) return null;
  return [a, b];
}

async function settle(ctx: AdapterContext, entry: ActivePair, terminal: LeaseTerminal): Promise<void> {
  const t = table(ctx);
  const { pair, boot } = entry;
  const deadline = pair.bindings[0].expiresAtMs + RECONCILE_AFTER_MS;
  const receipts = agreedReceipts(terminal, pair, boot);
  if (!receipts) {
    count(ctx, "duel_indeterminate");
    t.active.delete(pair.pair_id);   // Durable reconciliation, not invented execution failure or win.
    return;
  }
  const kind = receipts[0].phase === "completed" ? "duel.completed" : "duel.failed";
  const ended = receipts[0].ended_at_ms as number;
  while (!(entry.queued[0] && entry.queued[1])) {
    if (hubBoot(ctx) !== boot || ctx.now() >= deadline) break;
    for (let i = 0; i < 2; i++) {
      if (entry.queued[i]) continue;
      const binding = pair.bindings[i]!;
      const actor = await resolve(ctx, binding.characterGuid, binding.soulId, binding.actorGeneration, boot);
      if (!actor) continue;
      entry.queued[i] = enqueueLifeEvent(ctx, { guid: binding.characterGuid, generation: binding.actorGeneration }, binding.soulId,
        kind, `continuous-duel:${binding.leaseId}:terminal`, {
          execution_lease_id: binding.leaseId, activity_id: binding.activityId, activity_version: binding.activityVersion,
          duel_receipt: receipts[i], peer_duel_receipt: receipts[1 - i], available_adapters: [],
        }, ended);
    }
    if (!(entry.queued[0] && entry.queued[1])) await ctx.sleep(1000);
  }
  if (entry.queued[0] && entry.queued[1]) count(ctx, kind === "duel.completed" ? "duel_completed" : "duel_failed");
  t.active.delete(pair.pair_id);
}

/** Dispatch: the engine's duel_pair lease on the lower soul's body consumes both leases at once. */
function dispatch(ctx: AdapterContext, pair: DuelPair, boot: string, peerGeneration: number, snapshot: string): ActivePair {
  const t = table(ctx);
  const binding = pair.bindings[0];
  const entry: ActivePair = { pair, boot, queued: [false, false], admitted: false };
  t.active.set(pair.pair_id, entry);
  const fence = fenceFor(ctx, binding.characterGuid, { ttl_ms: binding.expiresAtMs - ctx.now(), snapshot });
  if (!fence || fence.generation !== binding.actorGeneration || fence.native_generation !== binding.nativeGeneration) {
    count(ctx, "duel_dispatch_unavailable");
    return entry;   // not sent: reconciled at the deadline, never replayed
  }
  fence.expires_at_ms = binding.expiresAtMs;
  count(ctx, "duel_dispatched");
  const handle = lease(ctx, {
    adapter: "duel_pair", lease_id: binding.leaseId, fence,
    params: { pair_id: pair.pair_id, peer: binding.peerCharacterGuid, peer_lease_id: binding.peerLeaseId,
      peer_generation: peerGeneration, native_generation: binding.nativeGeneration,
      peer_native_generation: binding.peerNativeGeneration, map_id: binding.mapId,
      actor_phase_mask: binding.actorPhaseMask, peer_phase_mask: binding.peerPhaseMask },
  });
  void handle.admitted.then((a) => { entry.admitted = a.ok && a.admitted; });
  ctx.background("continuous-duel-terminal", async (bg) => { await settle(bg, entry, await handle.terminal); });
  return entry;
}

function busy(ctx: AdapterContext, guids: number[]): boolean {
  const t = table(ctx);
  if (guids.some((g) => t.pending.has(g))) return true;
  for (const active of t.active.values())
    for (const b of active.pair.bindings) if (guids.includes(b.characterGuid)) return true;
  return false;
}

/** D.claim. True once the claim was posted (the candidate is consumed); the rest runs in the background. */
export async function claimPair(ctx: AdapterContext, actorGuid: number, peerGuid: number, soul: number, peerSoul: number,
  boot: string): Promise<boolean> {
  const t = table(ctx);
  let a = await observePair(ctx, actorGuid, peerGuid, soul, peerSoul, boot);
  let b = await observePair(ctx, peerGuid, actorGuid, peerSoul, soul, boot);
  if (!a || !b) return false;
  if (a.row.soul_id > b.row.soul_id) [a, b] = [b, a];
  const origins: [DuelObservation, DuelObservation] = [a.row, b.row];
  const guids = [a.row.character_guid, b.row.character_guid];
  if (busy(ctx, guids)) return false;
  for (const g of guids) t.pending.add(g);
  count(ctx, "duel_claim_requested");
  ctx.background("continuous-duel-claim", async (bg) => {
    let pair: DuelPair | null = null;
    try {
      const res = await callRoute(featureRoutes.continuousLife, "/duel-pairs/claim", { boot_id: boot, observations: origins });
      if (res.status === 200 && validPair(res.json, origins, boot, bg.now()) && !t.attempted.has(res.json.pair_id)) pair = res.json;
    } catch (err) {
      console.error("[adapter] duel claim failed:", err);
    } finally {
      for (const g of guids) t.pending.delete(g);
    }
    if (!pair) return;
    t.attempted.add(pair.pair_id);
    if (t.attempted.size > 4096) for (const id of [...t.attempted].slice(0, 1024)) t.attempted.delete(id);
    const [x, y] = origins;
    const fresh = [await observePair(bg, x.character_guid, y.character_guid, x.soul_id, y.soul_id, boot),
      await observePair(bg, y.character_guid, x.character_guid, y.soul_id, x.soul_id, boot)];
    if (!same(x, fresh[0]?.row, OBSERVATION_KEYS) || !same(y, fresh[1]?.row, OBSERVATION_KEYS)) return;
    let ack: Partial<DuelPair> | undefined;
    try {
      const res = await callRoute<Partial<DuelPair>>(featureRoutes.continuousLife, "/duel-pairs/dispatch",
        { boot_id: boot, pair_id: pair.pair_id, observations: [fresh[0]!.row, fresh[1]!.row] });
      if (res.status === 200 && res.json) ack = res.json;
    } catch (err) {
      console.error("[adapter] duel dispatch authorization failed:", err);
    }
    if (!ack || ack.pair_id !== pair.pair_id || !Array.isArray(ack.bindings) || ack.bindings.length !== 2) return;
    for (let i = 0; i < 2; i++) {
      if (!same(pair.bindings[i] as never, ack.bindings[i] as never, BINDING_KEYS)) return;
    }
    if (!(await resolve(bg, x.character_guid, x.soul_id, x.actor_generation, boot)) ||
        !(await resolve(bg, y.character_guid, y.soul_id, y.actor_generation, boot))) return;
    const latest = [await observePair(bg, x.character_guid, y.character_guid, x.soul_id, y.soul_id, boot),
      await observePair(bg, y.character_guid, x.character_guid, y.soul_id, x.soul_id, boot)];
    if (!same(x, latest[0]?.row, OBSERVATION_KEYS) || !same(y, latest[1]?.row, OBSERVATION_KEYS)) return;
    // Admission consumes both leases; false/timeout can never replay.
    dispatch(bg, pair, boot, y.actor_generation, latest[0]!.snapshot);
  });
  return true;
}

/** RevokeSoulDuel for one cancelled/suspended plan's lease (the candidates poll's revocations). */
export async function revokeDuel(ctx: AdapterContext, row: Record<string, unknown>): Promise<boolean> {
  const guid = row.character_guid;
  if (!selected(ctx, guid) || typeof row.lease_id !== "string" || !UUID.test(row.lease_id) || !integer(row.native_generation)) return false;
  const body = bodyOf(ctx, guid);
  if (!body || body.generation !== row.actor_generation || (await soulForBot(ctx, guid)) !== row.soul_id) return false;
  ctx.emit({ kind: "bot.duel_revoke", bot: guid, lease_id: row.lease_id, native_generation: row.native_generation });
  count(ctx, "duel_revoked");
  return true;
}

interface CandidatesResponse {
  boot_id?: string;
  candidates?: Record<string, unknown>[];
  revocations?: Record<string, unknown>[];
}

async function handleCandidates(ctx: AdapterContext, boot: string, result: CandidatesResponse): Promise<void> {
  if (result.boot_id !== boot || hubBoot(ctx) !== boot || !Array.isArray(result.candidates) || result.candidates.length > 10 ||
      !Array.isArray(result.revocations) || result.revocations.length > 20) return;
  const revoke = lifeHub.revokers.get("duel");
  for (const row of result.revocations) {
    try {
      revoke?.(ctx, row);
    } catch (err) {
      console.error("[adapter] duel revocation failed:", err);
    }
  }
  for (const row of result.candidates) {
    if (!selected(ctx, row.character_guid) || !selected(ctx, row.peer_character_guid) || !integer(row.soul_id) ||
        !integer(row.peer_soul_id)) continue;
    const actor = bodyOf(ctx, row.character_guid), peer = bodyOf(ctx, row.peer_character_guid);
    if (!actor || !peer || actor.generation !== row.actor_generation || peer.generation !== row.peer_actor_generation) continue;
    if (await claimPair(ctx, row.character_guid, row.peer_character_guid, row.soul_id, row.peer_soul_id, boot)) break;
  }
}

function reconcile(ctx: AdapterContext): void {
  const t = table(ctx);
  const boot = hubBoot(ctx);
  for (const [id, entry] of t.active) {
    if (boot !== entry.boot || ctx.now() >= entry.pair.bindings[0].expiresAtMs + RECONCILE_AFTER_MS) t.active.delete(id);
  }
}

function poll(ctx: AdapterContext): void {
  const t = table(ctx);
  refreshCohort(ctx);
  reconcile(ctx);
  const now = ctx.now();
  if (t.pollPending && now - t.pollSince < POLL_WATCHDOG_MS) return;
  t.pollPending = false;
  if (now < t.nextPoll) return;
  const boot = hubBoot(ctx);
  if (!duelEnabled(ctx) || !boot) return;
  t.nextPoll = now + DUEL_POLL_MS;
  t.pollPending = true;
  t.pollSince = now;
  ctx.background("continuous-duel-poll", async (bg) => {
    try {
      const res = await callRoute<CandidatesResponse>(featureRoutes.continuousLife, `/duel-pairs/candidates?boot_id=${boot}`, null);
      if (res.status === 200 && res.json) await handleCandidates(bg, boot, res.json);
    } finally {
      t.pollPending = false;
    }
  });
}

// ---------- life hub registration ----------

/** quest.snapshot field: the body's duel_observations (D.opportunities) when the candidate observes duels. */
lifeHub.contributors.push({
  readers: (candidate: LifeCandidate) => (candidate.observe_duel === true ? ["duel_peers"] : []),
  contribute: ({ ctx, boot, candidate, body, observed }: SnapshotInput) => candidate.observe_duel === true
    ? { fields: { duel_observations: opportunities(ctx, body, candidate.soul_id, boot, observed.duel_peers) } }
    : null,
});

/** A hub candidate for adapter `duel` (target = the peer's body): the same exact pair claim. */
lifeHub.claimers.set("duel", (claim: LifeClaim) => {
  const { ctx, boot, candidate, body } = claim;
  const peer = candidate.target_id, peerSoul = candidate.peer_soul_id;
  if (!integer(peer) || !integer(peerSoul) || busy(ctx, [body.player.guid, peer])) return false;
  ctx.background("continuous-duel-hub-claim", async (bg) => {
    await claimPair(bg, body.player.guid, peer, candidate.soul_id, peerSoul, boot);
  });
  return true;
});

lifeHub.revokers.set("duel", (ctx, row) => {
  ctx.background("continuous-duel-revoke", async (bg) => { await revokeDuel(bg, row); });
  return true;
});

export const continuousDuelController: Controller<"world.snapshot"> = {
  name: "continuous-duel",
  feature: "continuous_duel",
  kinds: ["world.snapshot"],
  handle(ctx) {
    if (!continuousExecutionEnabled() || !autonomousDuelEnabled()) return;
    poll(ctx);
  },
};
