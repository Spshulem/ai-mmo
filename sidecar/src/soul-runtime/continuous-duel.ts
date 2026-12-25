import { z } from "zod";
import { validateDecisionForEvent, type SoulLifeDecision, type SoulLifeEvent } from "./continuous-life.ts";
import { fixedCohortSize } from "../jev.ts";

// Dormant contract: this module does not offer, claim or dispatch duels. The
// paired transaction and native executor must consume this before activation.
const body = z.number().int().positive().max(0xffffffff);
export const DuelPeerObservationSchema = z.object({
  boot_id: z.string().min(1).max(128).regex(/^[\x20-\x7E]+$/),
  soul_id: body,
  character_guid: body,
  actor_generation: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  native_generation: body,
  peer_soul_id: body,
  peer_character_guid: body,
  peer_actor_generation: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  peer_native_generation: body,
  map_id: z.number().int().nonnegative().max(0xffffffff),
  actor_phase_mask: body,
  peer_phase_mask: body,
  distance_yards: z.number().finite().min(0).max(15),
  observed_at_ms: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  outdoor_solo_bot_pair: z.literal(true),
  execution_available: z.literal(true),
  evidence_source: z.literal("native_duel_peer"),
}).strict().refine(v => v.soul_id !== v.peer_soul_id && v.character_guid !== v.peer_character_guid &&
  (v.actor_phase_mask & v.peer_phase_mask) !== 0, "invalid native duel pair");
export type DuelPeerObservation = z.infer<typeof DuelPeerObservationSchema>;

export function duelOpportunity(event: SoulLifeEvent, target: number): DuelPeerObservation | null {
  if (event.source.kind !== "native" || event.source.identity !== "worldserver.quest" ||
      event.authority !== "observed" || event.kind !== "quest.snapshot" ||
      event.actor_soul_id !== event.soul_id || event.actor_generation === null ||
      !Array.isArray(event.payload.duel_observations)) return null;
  for (const raw of event.payload.duel_observations.slice(0, 4)) {
    const parsed = DuelPeerObservationSchema.safeParse(raw);
    if (parsed.success && parsed.data.peer_character_guid === target &&
        parsed.data.soul_id === event.soul_id && parsed.data.actor_generation === event.actor_generation &&
        parsed.data.boot_id === event.source.boot_id &&
        parsed.data.observed_at_ms === event.occurred_at_ms) return parsed.data;
  }
  return null;
}

export function validateDuelScope(decision: SoulLifeDecision, event: SoulLifeEvent): DuelPeerObservation {
  const scope = decision.activity?.scope;
  const peer = scope?.target_ids.length === 1 ? duelOpportunity(event, scope.target_ids[0]!) : null;
  if (decision.activity?.adapter !== "duel" || !scope || !peer ||
      scope.participant_soul_ids.length !== 1 || scope.participant_soul_ids[0] !== peer.peer_soul_id ||
      scope.item_id !== null || scope.quantity !== null || scope.max_price_copper !== null ||
      !Array.isArray(event.payload.available_adapters) || !event.payload.available_adapters.includes("duel"))
    throw new Error("duel_requires_exact_native_peer");
  return peer;
}

export interface DuelApproval {
  soulId: number;
  activityId: string;
  activityVersion: number;
  decision: SoulLifeDecision;
  event: SoulLifeEvent;
  model: string;
  state: "approved";
  committedAtMs: number;
  expiresAtMs: number;
}

function identityMatches(a: DuelPeerObservation, b: DuelPeerObservation): boolean {
  return a.boot_id === b.boot_id && a.soul_id === b.soul_id && a.character_guid === b.character_guid &&
    a.actor_generation === b.actor_generation && a.native_generation === b.native_generation &&
    a.peer_soul_id === b.peer_soul_id && a.peer_character_guid === b.peer_character_guid &&
    a.peer_actor_generation === b.peer_actor_generation && a.peer_native_generation === b.peer_native_generation &&
    a.map_id === b.map_id && a.actor_phase_mask === b.actor_phase_mask && a.peer_phase_mask === b.peer_phase_mask;
}

/** Validate two independently persisted approvals against fresh native reads.
 * Call inside the eventual stable-order row-lock transaction, not as a permit
 * that can survive a state change. No lease is created by this function.
 */
export function validateDuelPair(input: {
  approvals: [DuelApproval, DuelApproval];
  fresh: [unknown, unknown];
  cohort: ReadonlySet<number>;
  bootId: string;
  nowMs: number;
}): { expiresAtMs: number; lockOrder: [number, number] } {
  const { approvals, cohort, nowMs, bootId } = input;
  if (cohort.size !== fixedCohortSize() || [...cohort].some(id => !Number.isSafeInteger(id) || id <= 0) ||
      !bootId || !Number.isSafeInteger(nowMs) || nowMs < 0) throw new Error("duel_rollout_invalid");
  if (approvals[0].soulId === approvals[1].soulId || approvals[0].activityId === approvals[1].activityId ||
      approvals[0].decision.decision_id === approvals[1].decision.decision_id ||
      approvals[0].event.event_id === approvals[1].event.event_id) throw new Error("duel_independent_approval_required");
  const fresh = input.fresh.map(raw => DuelPeerObservationSchema.parse(raw));
  for (let i = 0; i < 2; i++) {
    const approval = approvals[i]!;
    const current = fresh[i]!;
    // Initial motivation and mutual consent belong to Luna, never a JEV
    // ranking, a persona inclination, a peer's plan or a system proposal.
    if (approval.model !== "gpt-5.6-luna" || approval.state !== "approved" ||
        approval.decision.disposition !== "commit" || approval.soulId !== approval.event.soul_id ||
        approval.activityId !== approval.decision.activity?.activity_id ||
        !Number.isSafeInteger(approval.activityVersion) || approval.activityVersion <= 0 ||
        approval.event.source.boot_id !== bootId || current.boot_id !== bootId || !cohort.has(approval.soulId) ||
        !cohort.has(current.peer_soul_id)) throw new Error("duel_independent_approval_required");
    const decision = validateDecisionForEvent(approval.decision, approval.event);
    const offered = validateDuelScope(decision, approval.event);
    if (![approval.committedAtMs, approval.expiresAtMs].every(Number.isSafeInteger) ||
        approval.event.occurred_at_ms > approval.event.observed_at_ms ||
        approval.event.observed_at_ms > approval.committedAtMs || approval.committedAtMs > nowMs ||
        approval.expiresAtMs <= nowMs || nowMs - approval.committedAtMs > 300_000 ||
        approval.expiresAtMs > approval.committedAtMs + decision.activity!.expires_after_ms ||
        current.observed_at_ms > nowMs || nowMs - current.observed_at_ms > 5_000 ||
        !identityMatches(offered, current)) throw new Error("duel_approval_stale");
  }
  const [a, b] = fresh as [DuelPeerObservation, DuelPeerObservation];
  if (a.soul_id !== b.peer_soul_id || b.soul_id !== a.peer_soul_id ||
      a.character_guid !== b.peer_character_guid || b.character_guid !== a.peer_character_guid ||
      a.actor_generation !== b.peer_actor_generation || b.actor_generation !== a.peer_actor_generation ||
      a.native_generation !== b.peer_native_generation || b.native_generation !== a.peer_native_generation ||
      a.map_id !== b.map_id || a.actor_phase_mask !== b.peer_phase_mask || b.actor_phase_mask !== a.peer_phase_mask)
    throw new Error("duel_reciprocal_pair_required");
  return { expiresAtMs: Math.min(nowMs + 120_000, ...approvals.map(a => a.expiresAtMs)),
    lockOrder: [Math.min(a.soul_id, b.soul_id), Math.max(a.soul_id, b.soul_id)] };
}
