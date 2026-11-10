// F20 party departure (lua/scripts/12_continuous_party_departure.lua) on protocol
// v2: one independently approved self-departure. The opportunity is claimed,
// re-observed, authorized for dispatch, re-observed again, and executed once by
// the engine's leave_party lease; native arrival is never inferred from HTTP or
// group rows, only from the engine's membership receipt.

import { featureRoutes } from "./feature-routes.ts";
import { soulForBot } from "./bot-souls.ts";
import { enqueueLifeEvent } from "./life-events.ts";
import { bodyOf, count, hubBoot, lifeHub, readerFields, tryObserve, type LifeClaim } from "./continuous-life.ts";
import { callRoute, type AdapterContext } from "./runtime.ts";
import { fenceFor, lease, type LeaseTerminal } from "./v2.ts";
import { partyDepartureEnabled } from "./controllers/config.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const DEPARTURE_MAX_MS = 31_000;
const SAME_KEYS = ["boot_id", "soul_id", "character_guid", "actor_generation", "native_generation", "group_guid",
  "map_id", "instance_id", "phase_mask", "member_count", "lfg_party", "deserter_possible"] as const;

export type DepartureObservation = Record<(typeof SAME_KEYS)[number] | "observed_at_ms" | "execution_available" |
  "evidence_source", unknown> & { travel?: Record<string, unknown> | null };

interface ClaimedLease {
  lease_id: string;
  activity_id: string;
  activity_version: number;
  adapter: string;
  target_id: number;
  expires_at_ms: number;
}

interface DepartureTable {
  pending: Set<number>;
  active: Set<number>;
  attempted: Set<string>;
}

function table(ctx: AdapterContext): DepartureTable {
  return ctx.state<DepartureTable>("party-departure", () => ({ pending: new Set(), active: new Set(), attempted: new Set() }));
}

/** P.observe: the native opportunity, bound to this soul, boot and body generation. */
export async function observeDeparture(ctx: AdapterContext, guid: number, generation: number, soul: number, boot: string):
  Promise<{ row: DepartureObservation; snapshot: string } | null> {
  if (!partyDepartureEnabled() || hubBoot(ctx) !== boot) return null;
  const data = await tryObserve(ctx, guid, generation, ["party_departure_opportunity"]);
  const raw = data?.party_departure_opportunity;
  if (!raw || raw.available !== true || raw.execution_available !== true ||
      raw.evidence_source !== "native_party_departure_opportunity" || raw.character_guid !== guid || typeof raw.snapshot !== "string") return null;
  const row = { ...readerFields(raw, ["available"]), soul_id: soul, boot_id: boot, actor_generation: generation,
    observed_at_ms: ctx.now() } as DepartureObservation;
  return { row, snapshot: raw.snapshot };
}

/** same(): every scoped fact, and the travel destination, unchanged. */
export function sameDeparture(a: DepartureObservation | null, b: DepartureObservation | null): boolean {
  if (!a || !b) return false;
  for (const key of SAME_KEYS) if (a[key] !== b[key]) return false;
  const at = a.travel ?? null, bt = b.travel ?? null;
  if (!at || !bt) return at === bt;
  return (["map_id", "instance_id", "x", "y", "z", "orientation", "method"] as const).every((k) => at[k] === bt[k]);
}

function validLease(l: unknown, origin: DepartureObservation, now: number): l is ClaimedLease {
  const v = l as Partial<ClaimedLease> | null;
  return !!v && v.adapter === "leave_party" && typeof v.lease_id === "string" && UUID.test(v.lease_id) &&
    typeof v.activity_id === "string" && UUID.test(v.activity_id) && typeof v.activity_version === "number" &&
    v.activity_version >= 1 && v.target_id === origin.group_guid && typeof v.expires_at_ms === "number" &&
    v.expires_at_ms > now && v.expires_at_ms <= now + DEPARTURE_MAX_MS;
}

/** The 3.3.5 outcome for a v2 terminal; null = indeterminate (no life event). */
export function departureOutcome(terminal: LeaseTerminal):
  { completed: true; receipt: Record<string, unknown> } | { completed: false; reason: string } | null {
  const receipt = terminal.receipt;
  if (terminal.phase === "completed") {
    if (receipt.phase === "completed" && receipt.own_membership_removed === true && receipt.peers_retained === true)
      return { completed: true, receipt };
    return { completed: false, reason: "native_departure_unconfirmed" };
  }
  if (terminal.phase === "failed") {
    return { completed: false, reason: receipt.phase === "failed" ? "native_departure_unconfirmed" : terminal.reason ?? "native_deadline_expired" };
  }
  if (terminal.phase === "expired" && !terminal.synthetic) return { completed: false, reason: "native_deadline_expired" };
  if (terminal.phase === "denied") {
    if (terminal.reason === "snapshot_mismatch") return { completed: false, reason: "native_scope_changed" };
    if (terminal.reason === "native_denied" || !terminal.synthetic) return { completed: false, reason: "native_dispatch_rejected" };
  }
  return null;
}

async function deliver(ctx: AdapterContext, send: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 30; attempt++) {
    if (send()) return;
    await ctx.sleep(1000);
  }
}

/** P.claim. Returns whether the candidate slot was consumed. */
export function claimDeparture(claim: LifeClaim): boolean {
  const { ctx, boot, candidate, body } = claim;
  const guid = body.player.guid;
  const soul = candidate.soul_id;
  const t = table(ctx);
  if (!partyDepartureEnabled() || t.pending.has(guid) || t.active.has(guid)) return false;
  t.pending.add(guid);
  ctx.background("party-departure-claim", async (bg) => {
    let claimed: ClaimedLease | null = null;
    let origin: DepartureObservation | null = null;
    let minimumFailureMs = 0;
    try {
      if ((await soulForBot(bg, guid)) !== soul) return;
      const observed = await observeDeparture(bg, guid, body.generation, soul, boot);
      if (!observed) return;
      origin = observed.row;
      count(bg, "departure_claim_requested");
      const res = await callRoute(featureRoutes.continuousLife, "/party-departures/claim", {
        soul_id: soul, boot_id: boot, character_guid: guid, actor_generation: origin.actor_generation, party_departure: origin,
      });
      if (res.status !== 200 || !validLease(res.json, origin, bg.now()) || t.attempted.has(res.json.lease_id)) return;
      claimed = res.json;
      t.attempted.add(claimed.lease_id);
      // A failure is never timestamped before the lease issuance it reports on (3.3.5 kept a one-second margin for
      // its whole-second clock).
      minimumFailureMs = bg.now() + 1000;
    } finally {
      t.pending.delete(guid);
    }
    if (!claimed || !origin) return;
    t.active.add(guid);
    const fail = async (reason: string) => {
      const wait = minimumFailureMs - bg.now();
      if (wait > 0) await bg.sleep(wait);
      count(bg, "departure_failed");
      await deliver(bg, () => enqueueLifeEvent(bg, { guid, generation: origin!.actor_generation as number }, soul, "party.departure.failed",
        `party-departure:${claimed!.lease_id}:terminal`, {
          execution_lease_id: claimed!.lease_id, activity_id: claimed!.activity_id, activity_version: claimed!.activity_version,
          group_guid: origin!.group_guid, reason, eligible_target_ids: [], available_adapters: [],
        }));
    };
    try {
      const current = bodyOf(bg, guid);
      // Durable restart/generation reconciliation owns the indeterminate lease.
      if (!current || hubBoot(bg) !== boot || (await soulForBot(bg, guid)) !== soul) return;
      const fresh = await observeDeparture(bg, guid, current.generation, soul, boot);
      if (!sameDeparture(origin, fresh?.row ?? null)) return await fail("native_scope_changed");
      const auth = await callRoute<Partial<ClaimedLease>>(featureRoutes.continuousLife, "/party-departures/dispatch", {
        lease_id: claimed.lease_id, soul_id: soul, boot_id: boot, character_guid: guid,
        actor_generation: origin.actor_generation, party_departure: fresh!.row,
      });
      const ack = auth.json;
      if (auth.status !== 200 || !ack || ack.lease_id !== claimed.lease_id || ack.activity_id !== claimed.activity_id ||
          ack.activity_version !== claimed.activity_version || ack.adapter !== "leave_party" || ack.target_id !== claimed.target_id ||
          ack.expires_at_ms !== claimed.expires_at_ms) return await fail("native_dispatch_unobserved");
      const actor = bodyOf(bg, guid);
      if (!actor || hubBoot(bg) !== boot || (await soulForBot(bg, guid)) !== soul) return;
      const latest = await observeDeparture(bg, guid, actor.generation, soul, boot);
      if (!latest || !sameDeparture(origin, latest.row)) return await fail("native_scope_changed");
      const fence = fenceFor(bg, guid, { ttl_ms: claimed.expires_at_ms - bg.now(), snapshot: latest.snapshot });
      if (!fence) return;
      fence.expires_at_ms = claimed.expires_at_ms;
      count(bg, "departure_dispatched");
      const handle = lease(bg, {
        adapter: "leave_party", lease_id: claimed.lease_id, fence,
        params: { group_guid: origin.group_guid, native_generation: origin.native_generation, map_id: origin.map_id,
          instance_id: origin.instance_id, phase_mask: origin.phase_mask, member_count: origin.member_count },
      });
      const outcome = departureOutcome(await handle.terminal);
      if (!outcome) {
        count(bg, "departure_indeterminate");
        return;
      }
      if (!outcome.completed) return await fail(outcome.reason);
      const receipt = outcome.receipt;
      count(bg, "departure_completed");
      // Preserve the real pre-expiry receipt's millisecond time in the durable outbox.
      await deliver(bg, () => enqueueLifeEvent(bg, { guid, generation: origin!.actor_generation as number }, soul, "party.departed",
        `party-departure:${claimed!.lease_id}:terminal`, {
          execution_lease_id: claimed!.lease_id, activity_id: claimed!.activity_id, activity_version: claimed!.activity_version,
          group_guid: origin!.group_guid, party_departure_receipt: receipt, reason: "native_self_departure",
          eligible_target_ids: [], available_adapters: [],
        }, receipt.departed_at_ms as number));
    } finally {
      t.active.delete(guid);
    }
  });
  return true;
}

lifeHub.claimers.set("leave_party", claimDeparture);
