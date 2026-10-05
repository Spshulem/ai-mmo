import { z } from "zod";
import { SoulLifeEventSchema, type SoulLifeEvent } from "./continuous-life.ts";

const id = z.number().int().positive().max(0xffffffff);
const time = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const DuelNativeReceiptSchema = z.object({
  lease_id: z.string().uuid(), peer_lease_id: z.string().uuid(), pair_id: z.string().uuid(), boot_id: z.string().uuid(),
  character_guid: id, peer_character_guid: id, native_generation: id, peer_native_generation: id,
  map_id: z.number().int().nonnegative().max(0xffffffff), actor_phase_mask: id, peer_phase_mask: id,
  expires_at_ms: time, admitted_at_ms: time, requested_at_ms: time, started_at_ms: time, ended_at_ms: time,
  phase: z.enum(["completed", "failed"]), reason: z.enum([
    "native_duel_damage_win", "native_duel_fled", "native_duel_forfeit_or_unproven_damage", "native_duel_interrupted",
    "native_duel_lease_expired", "native_duel_scope_or_readiness_changed", "native_duel_request_not_observed",
    "native_duel_start_not_observed", "native_duel_identity_changed", "native_duel_state_changed",
    "native_duel_pair_admission_failed", "soul_duel_plan_revoked",
  ]),
  end_type: z.number().int().min(-1).max(2), winner_character_guid: z.number().int().nonnegative().max(0xffffffff),
  arbiter_guid: z.string().regex(/^(0|[1-9][0-9]{0,19})$/).refine(value => BigInt(value) <= 0xffffffffffffffffn),
  native_damage_finish: z.boolean(), evidence_source: z.literal("native_duel_lifecycle"),
}).strict();
export type DuelNativeReceipt = z.infer<typeof DuelNativeReceiptSchema>;

/** Immutable database bindings, never populated from a terminal event's claimed scope. */
export interface DuelExecutionBinding {
  pairId: string; leaseId: string; peerLeaseId: string; bootId: string;
  soulId: number; peerSoulId: number; activityId: string; activityVersion: number;
  characterGuid: number; peerCharacterGuid: number; actorGeneration: number; peerActorGeneration: number;
  nativeGeneration: number; peerNativeGeneration: number; mapId: number; actorPhaseMask: number; peerPhaseMask: number;
  issuedAtMs: number; dispatchAuthorizedAtMs: number; expiresAtMs: number;
}

/** Request/acceptance/admission are not completion. Both native ledgers must agree. */
export function validateDuelTerminal(input: {
  event: SoulLifeEvent; bindings: [DuelExecutionBinding, DuelExecutionBinding]; nowMs: number;
}): [DuelNativeReceipt, DuelNativeReceipt] {
  const event = SoulLifeEventSchema.parse(input.event), [a, b] = input.bindings;
  if (!Number.isSafeInteger(input.nowMs) || event.observed_at_ms > input.nowMs ||
      event.source.kind !== "native" || event.source.identity !== "worldserver.quest" || event.authority !== "observed" ||
      event.audience !== "self" || !["duel.completed", "duel.failed"].includes(event.kind) ||
      event.soul_id !== a.soulId || event.actor_soul_id !== a.soulId || event.actor_generation !== a.actorGeneration ||
      event.source.boot_id !== a.bootId || event.payload.execution_lease_id !== a.leaseId ||
      event.payload.activity_id !== a.activityId || event.payload.activity_version !== a.activityVersion ||
      a.pairId !== b.pairId || a.bootId !== b.bootId || a.leaseId !== b.peerLeaseId || b.leaseId !== a.peerLeaseId ||
      a.leaseId === b.leaseId || a.soulId === b.soulId || a.activityId === b.activityId ||
      a.soulId !== b.peerSoulId || b.soulId !== a.peerSoulId ||
      a.characterGuid !== b.peerCharacterGuid || b.characterGuid !== a.peerCharacterGuid ||
      a.characterGuid === b.characterGuid || a.actorGeneration !== b.peerActorGeneration || b.actorGeneration !== a.peerActorGeneration ||
      a.nativeGeneration !== b.peerNativeGeneration || b.nativeGeneration !== a.peerNativeGeneration ||
      a.mapId !== b.mapId || a.actorPhaseMask !== b.peerPhaseMask || b.actorPhaseMask !== a.peerPhaseMask ||
      !(a.actorPhaseMask & a.peerPhaseMask) || a.expiresAtMs !== b.expiresAtMs)
    throw new Error("duel_terminal_binding_mismatch");
  const receipts: [DuelNativeReceipt, DuelNativeReceipt] = [
    DuelNativeReceiptSchema.parse(event.payload.duel_receipt), DuelNativeReceiptSchema.parse(event.payload.peer_duel_receipt),
  ];
  for (let i = 0; i < 2; i++) {
    const binding = input.bindings[i]!, receipt = receipts[i]!;
    if (![binding.issuedAtMs, binding.dispatchAuthorizedAtMs, binding.expiresAtMs, binding.activityVersion].every(Number.isSafeInteger) ||
        binding.issuedAtMs < 0 ||
        binding.activityVersion < 1 || binding.issuedAtMs > binding.dispatchAuthorizedAtMs ||
        binding.dispatchAuthorizedAtMs >= binding.expiresAtMs || binding.expiresAtMs - binding.issuedAtMs > 120_000 ||
        receipt.pair_id !== binding.pairId || receipt.lease_id !== binding.leaseId || receipt.peer_lease_id !== binding.peerLeaseId ||
        receipt.boot_id !== binding.bootId || receipt.character_guid !== binding.characterGuid ||
        receipt.peer_character_guid !== binding.peerCharacterGuid || receipt.native_generation !== binding.nativeGeneration ||
        receipt.peer_native_generation !== binding.peerNativeGeneration || receipt.map_id !== binding.mapId ||
        receipt.actor_phase_mask !== binding.actorPhaseMask || receipt.peer_phase_mask !== binding.peerPhaseMask ||
        receipt.expires_at_ms !== binding.expiresAtMs || receipt.admitted_at_ms < binding.dispatchAuthorizedAtMs ||
        receipt.admitted_at_ms >= binding.expiresAtMs || receipt.ended_at_ms < receipt.admitted_at_ms ||
        receipt.ended_at_ms !== event.occurred_at_ms || receipt.ended_at_ms > event.observed_at_ms ||
        (receipt.requested_at_ms !== 0 && (receipt.requested_at_ms < receipt.admitted_at_ms || receipt.requested_at_ms >= binding.expiresAtMs ||
          receipt.requested_at_ms > receipt.ended_at_ms)) ||
        (receipt.started_at_ms !== 0 && (!receipt.requested_at_ms || receipt.started_at_ms < receipt.requested_at_ms ||
          receipt.started_at_ms >= binding.expiresAtMs || receipt.started_at_ms > receipt.ended_at_ms)))
      throw new Error("duel_terminal_scope_or_time_mismatch");
    if (event.kind === "duel.completed") {
      if (receipt.phase !== "completed" || receipt.reason !== "native_duel_damage_win" || receipt.end_type !== 1 ||
          !receipt.native_damage_finish || !receipt.requested_at_ms || !receipt.started_at_ms || receipt.arbiter_guid === "0" ||
          receipt.ended_at_ms >= binding.expiresAtMs ||
          ![binding.characterGuid, binding.peerCharacterGuid].includes(receipt.winner_character_guid))
        throw new Error("duel_native_damage_completion_required");
    } else if (receipt.phase !== "failed" || receipt.reason === "native_duel_damage_win") {
      throw new Error("duel_failure_receipt_required");
    }
  }
  for (const field of ["phase", "reason", "arbiter_guid", "requested_at_ms", "started_at_ms", "ended_at_ms",
    "end_type", "winner_character_guid", "native_damage_finish"] as const) {
    if (receipts[0][field] !== receipts[1][field]) throw new Error("duel_reciprocal_native_receipts_required");
  }
  return receipts;
}
