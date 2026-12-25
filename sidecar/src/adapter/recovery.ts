// F19 recovery / instance exit (lua/scripts/12_continuous_recovery.lua) on
// protocol v2: a soul-approved return_home (hearthstone) or leave_instance (walk
// to the exit area trigger) plan is claimed, rechecked against a fresh native
// recovery_state, and handed to the engine as one fenced lease. The engine owns
// the motor and the completion predicate; its terminal becomes the life event.
//
// Indeterminate outcomes (another boot, the body gone or relogged, an unanswered
// start) report nothing, as on 3.3.5: never a successful recovery, never replayed.

import { featureRoutes } from "./feature-routes.ts";
import { soulForBot } from "./bot-souls.ts";
import { enqueueLifeEvent } from "./life-events.ts";
import { bodyOf, count, hubBoot, lifeHub, readerFields, tryObserve, type LifeClaim } from "./continuous-life.ts";
import { callRoute, type AdapterContext } from "./runtime.ts";
import { fenceFor, lease, type LeaseTerminal } from "./v2.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const RETURN_HOME_MAX_MS = 61_000;
export const LEAVE_INSTANCE_MAX_MS = 301_000;

export type RecoveryAdapter = "return_home" | "leave_instance";

export interface RecoveryState {
  map_id: number;
  instance_id: number;
  generation: number;
  home_map_id: number;
  native_generation: number;
  in_dungeon: boolean;
  grouped: boolean;
  can_return_home: boolean;
  at_home: boolean;
  exit?: { trigger_id: number; destination_map_id: number; distance_yards: number };
  exit_receipt?: { lease_id: string; phase: string; trigger_id: number; destination_map_id: number };
}

interface ClaimedLease {
  lease_id: string;
  activity_id: string;
  activity_version: number;
  adapter: string;
  target_id: number;
  expires_at_ms: number;
}

interface RecoveryTable {
  pending: Set<number>;
  active: Set<number>;
  attempted: Set<string>;
}

function table(ctx: AdapterContext): RecoveryTable {
  return ctx.state<RecoveryTable>("recovery", () => ({ pending: new Set(), active: new Set(), attempted: new Set() }));
}

/** R.observe: the body's recovery_state (protocol fields stripped), with the snapshot that fences a lease. */
export async function observeRecovery(ctx: AdapterContext, guid: number, generation: number, adapter?: RecoveryAdapter):
  Promise<{ state: RecoveryState; snapshot: string } | null> {
  const data = await tryObserve(ctx, guid, generation, ["recovery_state"], adapter ? { adapter } : undefined);
  const row = data?.recovery_state;
  if (!row || typeof row.snapshot !== "string") return null;
  return { state: readerFields(row) as unknown as RecoveryState, snapshot: row.snapshot };
}

function validLease(l: unknown, adapter: RecoveryAdapter, state: RecoveryState, now: number): l is ClaimedLease {
  const v = l as Partial<ClaimedLease> | null;
  const walking = adapter === "leave_instance";
  return !!v && v.adapter === adapter && typeof v.lease_id === "string" && UUID.test(v.lease_id) &&
    typeof v.activity_id === "string" && UUID.test(v.activity_id) && typeof v.activity_version === "number" &&
    v.activity_version >= 1 && v.target_id === state.instance_id && typeof v.expires_at_ms === "number" &&
    v.expires_at_ms > now && v.expires_at_ms <= now + (walking ? LEAVE_INSTANCE_MAX_MS : RETURN_HOME_MAX_MS);
}

/** The 3.3.5 failure reason for a v2 terminal; null = indeterminate (no life event). */
export function recoveryOutcome(terminal: LeaseTerminal): { completed: boolean; reason: string } | null {
  if (terminal.phase === "completed") return { completed: true, reason: terminal.reason ?? "native_arrival" };
  if (terminal.phase === "failed") return { completed: false, reason: terminal.reason ?? "arrival_not_observed" };
  if (terminal.phase === "expired" && !terminal.synthetic) return { completed: false, reason: "arrival_not_observed" };
  if (terminal.phase === "denied") {
    // The native dispatch refused the claimed plan (Execute* returned false), or the recomputed fence differs from
    // the observation the claim was made on.
    if (terminal.reason === "native_denied" || (!terminal.synthetic && terminal.reason !== "snapshot_mismatch")) {
      return { completed: false, reason: "native_use_rejected" };
    }
    if (terminal.reason === "snapshot_mismatch") return { completed: false, reason: "native_state_changed" };
  }
  return null;
}

function sameScope(a: RecoveryState, b: RecoveryState, walking: boolean): boolean {
  return a.instance_id === b.instance_id && a.map_id === b.map_id && a.home_map_id === b.home_map_id &&
    (walking ? !!b.exit && b.exit.trigger_id === a.exit?.trigger_id && b.exit.destination_map_id === a.exit?.destination_map_id
      : b.can_return_home);
}

function report(ctx: AdapterContext, guid: number, soul: number, origin: RecoveryState, claimed: ClaimedLease,
  adapter: RecoveryAdapter, completed: boolean, reason: string, state: RecoveryState): boolean {
  const walking = adapter === "leave_instance";
  return enqueueLifeEvent(ctx, { guid, generation: origin.generation }, soul, completed ? "recovery.completed" : "recovery.failed",
    `recovery:${claimed.lease_id}:terminal`, {
      execution_lease_id: claimed.lease_id, activity_id: claimed.activity_id, activity_version: claimed.activity_version,
      origin_instance_id: origin.instance_id, origin_map_id: origin.map_id, recovery: state, recovery_adapter: adapter,
      outcome: completed ? "completed" : "failed", reason, available_adapters: [], eligible_target_ids: [],
      evidence_source: walking ? "native_instance_exit" : "native_hearthstone_recovery",
    });
}

/** Report with bounded retries (the 3.3.5 drive() loop re-enqueued until the FIFO accepted it). */
async function deliver(ctx: AdapterContext, send: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 30; attempt++) {
    if (send()) return;
    await ctx.sleep(1000);
  }
}

/** R.claim. Returns whether the candidate slot was consumed. */
export function claimRecovery(claim: LifeClaim, adapter: RecoveryAdapter): boolean {
  const { ctx, boot, candidate, body } = claim;
  const guid = body.player.guid;
  const soul = candidate.soul_id;
  const t = table(ctx);
  if (t.pending.has(guid) || t.active.has(guid)) return false;
  t.pending.add(guid);
  const walking = adapter === "leave_instance";
  ctx.background("recovery-claim", async (bg) => {
    let claimed: ClaimedLease | null = null;
    let origin: RecoveryState | null = null;
    try {
      const observed = await observeRecovery(bg, guid, body.generation, adapter);
      if (!observed || (walking ? !observed.state.exit : !observed.state.can_return_home)) return;
      origin = observed.state;
      // The durable candidate does not authorize a mismapped body.
      if ((await soulForBot(bg, guid)) !== soul) return;
      count(bg, "recovery_claim_requested");
      const res = await callRoute(featureRoutes.continuousLife, "/quest-executions/claim", {
        soul_id: soul, boot_id: boot, character_guid: guid, actor_generation: origin.generation,
        recovery: origin, recovery_adapter: adapter,
      });
      if (res.status !== 200 || !validLease(res.json, adapter, origin, bg.now()) || t.attempted.has(res.json.lease_id)) return;
      claimed = res.json;
      t.attempted.add(claimed.lease_id);
    } finally {
      t.pending.delete(guid);
    }
    if (!claimed || !origin) return;
    const current = bodyOf(bg, guid);
    if (!current || hubBoot(bg) !== boot || (await soulForBot(bg, guid)) !== soul) return;
    const latest = await observeRecovery(bg, guid, current.generation, adapter);
    if (!latest || latest.state.generation !== origin.generation || latest.state.native_generation !== origin.native_generation) return;
    // Keep failed dispatches too: report a terminal failure, never reissue.
    t.active.add(guid);
    try {
      if (!sameScope(origin, latest.state, walking)) {
        await deliver(bg, () => report(bg, guid, soul, origin!, claimed!, adapter, false, "native_state_changed", latest.state));
        return;
      }
      const fence = fenceFor(bg, guid, { ttl_ms: claimed.expires_at_ms - bg.now(), snapshot: latest.snapshot });
      if (!fence) return;
      fence.expires_at_ms = claimed.expires_at_ms;
      count(bg, "recovery_dispatched");
      const handle = lease(bg, {
        adapter, lease_id: claimed.lease_id, fence,
        params: { adapter, map_id: origin.map_id, instance_id: origin.instance_id, native_generation: origin.native_generation,
          trigger_id: walking ? origin.exit!.trigger_id : 0 },
      });
      const terminal = await handle.terminal;
      const outcome = recoveryOutcome(terminal);
      if (!outcome) {
        count(bg, "recovery_indeterminate");
        return;
      }
      let state = (terminal.receipt.recovery as RecoveryState | undefined) ?? null;
      if (!state) state = (await observeRecovery(bg, guid, origin.generation))?.state ?? latest.state;
      count(bg, outcome.completed ? "recovery_completed" : "recovery_failed");
      await deliver(bg, () => report(bg, guid, soul, origin!, claimed!, adapter, outcome.completed, outcome.reason, state!));
    } finally {
      t.active.delete(guid);
    }
  });
  return true;
}

lifeHub.claimers.set("return_home", (claim) => claimRecovery(claim, "return_home"));
lifeHub.claimers.set("leave_instance", (claim) => claimRecovery(claim, "leave_instance"));
