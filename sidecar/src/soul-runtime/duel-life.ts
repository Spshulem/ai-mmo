import { SoulLifeEventSchema } from "./continuous-life.ts";

/** Project a persisted terminal receipt, never a challenge or participant consent. */
export function duelLifeEvent(input: {
  soulId: number;
  intentId: string;
  playerGuid: number;
  state: "completed" | "interrupted" | "indeterminate";
}, now = Date.now()) {
  return SoulLifeEventSchema.parse({
    event_id: crypto.randomUUID(), soul_id: input.soulId,
    // This adapter lacks a boot/generation receipt. Preserve that limitation
    // rather than claiming current-boot native execution-lease certification.
    source: { kind: "system", identity: "authority.duel", boot_id: input.intentId },
    dedupe_key: `duel:${input.intentId}:${input.state}`,
    kind: input.state === "indeterminate" ? "duel.attempt.failed" : `duel.${input.state}`,
    actor_soul_id: input.soulId, actor_generation: null,
    occurred_at_ms: now, observed_at_ms: now,
    audience: "self", authority: "observed", payload_version: 1,
    payload: {
      duel_intent_id: input.intentId, counterpart_character_guid: input.playerGuid,
      state: input.state,
      evidence_source: input.state === "indeterminate" ? "duel_adapter_indeterminate" : "native_duel_end",
      native_duel_end_observed: input.state !== "indeterminate",
      native_duel_completed: input.state === "completed",
      reason: input.state === "indeterminate" ? "duel_outcome_unconfirmed" : "native_duel_end_observed",
      available_adapters: [], fresh_choice_required: true,
    },
  });
}
