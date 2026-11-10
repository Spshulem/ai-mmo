import { z } from "zod";
import type { SoulLifeDecision, SoulLifeEvent } from "./continuous-life.ts";
import { fixedCohortSize } from "../jev.ts";

// Self-only recovery, not dungeon success, peer removal or party disbanding.
// Dormant until the native producer, claimed lease and settlement consume it.
const id = z.number().int().positive().max(0xffffffff);
const time = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const phase = z.number().int().nonnegative().max(0xffffffff);
const coordinate = z.number().finite().min(-100_000).max(100_000);
const destination = z.object({ map_id: z.number().int().nonnegative().max(0xffffffff), instance_id: z.literal(0),
  x: coordinate, y: coordinate, z: coordinate, orientation: z.number().finite().min(0).max(2*Math.PI),
  method: z.literal("normal_native_entry_point") }).strict();
export const PartyDepartureObservationSchema = z.object({
  boot_id: z.string().uuid(), soul_id: id, character_guid: id,
  actor_generation: time, native_generation: id, group_guid: id,
  map_id: z.number().int().nonnegative().max(0xffffffff),
  // Forever reports its lowest phase id, 0 when unphased; 3.3.5 a non-zero phase mask.
  instance_id: z.number().int().nonnegative().max(0xffffffff), phase_mask: phase,
  member_count: z.number().int().min(3).max(40),
  lfg_party: z.boolean(), deserter_possible: z.boolean(),
  travel: destination.nullable().default(null),
  observed_at_ms: time, execution_available: z.literal(true),
  evidence_source: z.literal("native_party_departure_opportunity"),
}).strict().refine(r => !r.travel || r.lfg_party && r.instance_id > 0, "unscoped dungeon departure travel");
export type PartyDepartureObservation = z.infer<typeof PartyDepartureObservationSchema>;

export function partyDepartureOpportunity(event: SoulLifeEvent): PartyDepartureObservation | null {
  const result = PartyDepartureObservationSchema.safeParse(event.payload.party_departure);
  if (!result.success || event.source.kind !== "native" || event.source.identity !== "worldserver.quest" ||
      event.authority !== "observed" || event.audience !== "self" || event.kind !== "quest.snapshot" ||
      event.actor_soul_id !== event.soul_id || result.data.soul_id !== event.soul_id ||
      result.data.boot_id !== event.source.boot_id || result.data.actor_generation !== event.actor_generation ||
      result.data.observed_at_ms !== event.occurred_at_ms) return null;
  return result.data;
}

export function validatePartyDepartureScope(decision: SoulLifeDecision, event: SoulLifeEvent) {
  const origin = partyDepartureOpportunity(event), scope = decision.activity?.scope;
  if (!origin || decision.activity?.adapter !== "leave_party" || !scope ||
      scope.target_ids.length !== 1 || scope.target_ids[0] !== origin.group_guid ||
      scope.participant_soul_ids.length !== 0 || scope.item_id !== null || scope.quantity !== null ||
      scope.max_price_copper !== null || !Array.isArray(event.payload.available_adapters) ||
      !event.payload.available_adapters.includes("leave_party") ||
      decision.activity.expires_after_ms > 30_000 ||
      (origin.travel && !scope.constraints.includes("normal_native_entry_point_travel")) ||
      (origin.deserter_possible && !scope.constraints.includes("normal_native_deserter_penalty")))
    throw new Error("party_departure_scope_not_observed");
  return origin;
}

/** Independent Luna consent, rechecked inside the future lease transaction. */
export function validatePartyDepartureClaim(input: {
  decision: SoulLifeDecision; event: SoulLifeEvent; model: string; fresh: unknown;
  bootId: string; cohort: ReadonlySet<number>; committedAtMs: number; expiresAtMs: number; nowMs: number;
}) {
  const { decision, event, cohort, nowMs } = input;
  const origin = validatePartyDepartureScope(decision, event);
  const fresh = PartyDepartureObservationSchema.parse(input.fresh);
  if (input.model !== "gpt-5.6-luna" || decision.disposition !== "commit" ||
      cohort.size !== fixedCohortSize() || [...cohort].some(id => !Number.isSafeInteger(id) || id <= 0) ||
      !cohort.has(event.soul_id) || input.bootId !== origin.boot_id ||
      !decision.evidence.includes(event.event_id)) throw new Error("party_departure_independent_consent_required");
  if (![nowMs, input.committedAtMs, input.expiresAtMs].every(Number.isSafeInteger) ||
      event.observed_at_ms > input.committedAtMs || input.committedAtMs > nowMs ||
      input.expiresAtMs <= nowMs || input.expiresAtMs > input.committedAtMs + decision.activity!.expires_after_ms ||
      fresh.observed_at_ms > nowMs || nowMs - fresh.observed_at_ms > 5000 ||
      (["boot_id", "soul_id", "character_guid", "actor_generation", "native_generation", "group_guid",
        "map_id", "instance_id", "phase_mask", "member_count", "lfg_party", "deserter_possible"] as const).some(key => fresh[key] !== origin[key]) ||
      !samePartyDepartureTravel(origin.travel, fresh.travel))
    throw new Error("party_departure_approval_stale");
  return { origin, expiresAtMs: Math.min(input.expiresAtMs, nowMs + 30000) };
}

export function samePartyDepartureTravel(a: PartyDepartureObservation["travel"], b: PartyDepartureObservation["travel"]) {
  return a === null || b === null ? a === b :
    (["map_id", "instance_id", "x", "y", "z", "orientation", "method"] as const).every(key => a[key] === b[key]);
}

export const PartyDepartureReceiptSchema = z.object({
  lease_id: z.string().uuid(), boot_id: z.string().uuid(), character_guid: id,
  native_generation: id, group_guid: id, map_id: z.number().int().nonnegative().max(0xffffffff),
  instance_id: z.number().int().nonnegative().max(0xffffffff), phase_mask: phase,
  member_count_before: z.number().int().min(3).max(40),
  member_count_after: z.number().int().min(2).max(39),
  admitted_at_ms: time, departed_at_ms: time, expires_at_ms: time,
  phase: z.literal("completed"), reason: z.literal("native_self_departure"),
  own_membership_removed: z.literal(true), peers_retained: z.literal(true),
  travel: destination.nullable().default(null), deserter_applied: z.boolean(),
  arrival: z.object({ map_id: z.number().int().nonnegative().max(0xffffffff),
    instance_id: z.number().int().nonnegative().max(0xffffffff), x: coordinate, y: coordinate, z: coordinate }).strict(),
  evidence_source: z.literal("native_party_membership_transition"),
}).strict().refine(r => r.member_count_after === r.member_count_before - 1 &&
  r.admitted_at_ms <= r.departed_at_ms && r.departed_at_ms < r.expires_at_ms &&
  r.expires_at_ms - r.admitted_at_ms <= 30_000, "invalid native self-departure receipt");

/** Called under the originating lease row lock. No lease or capability is minted. */
export function validatePartyDepartureTerminal(input: {
  event: SoulLifeEvent; origin: PartyDepartureObservation; leaseId: string;
  activityId: string; activityVersion: number; issuedAtMs: number; expiresAtMs: number;
}) {
  const { event, origin } = input;
  const receipt = PartyDepartureReceiptSchema.parse(event.payload.party_departure_receipt);
  if (event.kind !== "party.departed" || event.source.kind !== "native" ||
      event.source.identity !== "worldserver.quest" || event.authority !== "observed" || event.audience !== "self" ||
      event.source.boot_id !== origin.boot_id || event.soul_id !== origin.soul_id ||
      event.actor_soul_id !== origin.soul_id || event.actor_generation !== origin.actor_generation ||
      event.payload.execution_lease_id !== input.leaseId || receipt.lease_id !== input.leaseId ||
      event.payload.activity_id !== input.activityId || event.payload.activity_version !== input.activityVersion ||
      !Number.isSafeInteger(input.activityVersion) || input.activityVersion < 1 ||
      !Number.isSafeInteger(input.issuedAtMs) || !Number.isSafeInteger(input.expiresAtMs) ||
      receipt.admitted_at_ms < input.issuedAtMs || receipt.expires_at_ms !== input.expiresAtMs ||
      receipt.departed_at_ms > event.occurred_at_ms || event.occurred_at_ms >= input.expiresAtMs ||
      !samePartyDepartureTravel(origin.travel, receipt.travel) ||
      (receipt.deserter_applied && !origin.deserter_possible) ||
      (origin.travel ? receipt.arrival.map_id !== origin.travel.map_id || receipt.arrival.instance_id !== 0 ||
        (receipt.arrival.x-origin.travel.x)**2+(receipt.arrival.y-origin.travel.y)**2+(receipt.arrival.z-origin.travel.z)**2 > 4 :
        receipt.arrival.map_id !== origin.map_id || receipt.arrival.instance_id !== origin.instance_id) ||
      (["boot_id", "character_guid", "native_generation", "group_guid", "map_id", "instance_id", "phase_mask"] as const)
        .some(key => receipt[key] !== origin[key]) || receipt.member_count_before !== origin.member_count)
    throw new Error("party_departure_receipt_scope_mismatch");
  return receipt;
}
