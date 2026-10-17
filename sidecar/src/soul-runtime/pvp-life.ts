import { SoulLifeEventSchema } from "./continuous-life.ts";
import type { PvpNativeWitness } from "./pvp-witness.ts";

/** Projection of an accepted adapter receipt, not a new native command or consent. */
export function pvpLifeEvent(input: {
  soulId: number; decisionId: string; phase: "entered" | "completed" | "ended_unverified";
  source: "native_bg_snapshot" | "native_pvpstats" | "native_warsong_idle";
  instanceId: number | null;
  nativeWitness?: PvpNativeWitness;
}, now = Date.now()) {
  return SoulLifeEventSchema.parse({
    event_id: crypto.randomUUID(), soul_id: input.soulId,
    // This is the authority adapter's durable receipt projection. Its epoch is
    // the decision, not an invented worldserver boot or actor generation.
    source: { kind: "system", identity: "authority.pvp", boot_id: input.decisionId },
    dedupe_key: `pvp:${input.decisionId}:${input.phase}`,
    kind: input.phase === "ended_unverified" ? "pvp.attempt.failed" : `pvp.${input.phase}`,
    actor_soul_id: input.soulId, actor_generation: null,
    occurred_at_ms: now, observed_at_ms: now, audience: "self", authority: "observed", payload_version: 1,
    payload: {
      authority_decision_id: input.decisionId, phase: input.phase, instance_id: input.instanceId,
      evidence_source: input.source,
      native_match_end_observed: input.phase === "completed",
      persisted_match_receipt_verified: input.phase === "completed" && input.source === "native_pvpstats",
      ...(input.nativeWitness ? { native_match_witness: input.nativeWitness } : {}),
      reason: input.phase === "ended_unverified" ? "native_idle_without_completion" : "native_phase_observed",
      available_adapters: [], fresh_choice_required: true,
    },
  });
}
