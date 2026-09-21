import { z } from "zod";
import type { SoulLifeEvent, SoulLifeDecision } from "./continuous-life.ts";

export const RecoveryObservationSchema = z.object({
  map_id: z.number().int().nonnegative(), instance_id: z.number().int().nonnegative(),
  generation: z.number().int().nonnegative(), home_map_id: z.number().int().nonnegative(),
  native_generation: z.number().int().nonnegative(),
  in_dungeon: z.boolean(), grouped: z.boolean(), can_return_home: z.boolean(), at_home: z.boolean(),
  exit: z.object({ trigger_id: z.number().int().positive(), destination_map_id: z.number().int().nonnegative(),
    distance_yards: z.number().nonnegative().finite() }).strict().optional(),
  exit_receipt: z.object({ lease_id: z.string().uuid(), phase: z.enum(["walking", "crossing", "completed", "failed"]),
    trigger_id: z.number().int().positive(), destination_map_id: z.number().int().nonnegative() }).strict().optional(),
}).strict();

export function recoveryOpportunity(event: SoulLifeEvent, adapter: "return_home" | "leave_instance" = "return_home") {
  const parsed = RecoveryObservationSchema.safeParse(event.payload.recovery);
  if (event.source.kind !== "native" || event.source.identity !== "worldserver.quest" ||
      event.authority !== "observed" || event.audience !== "self" || event.actor_soul_id !== event.soul_id ||
      event.kind !== "quest.snapshot" || !parsed.success || parsed.data.generation !== event.actor_generation ||
      !parsed.data.in_dungeon || parsed.data.grouped || parsed.data.instance_id <= 0 ||
      (adapter === "return_home" ? !parsed.data.can_return_home : !parsed.data.exit)) return null;
  return parsed.data;
}

export function validateRecoveryScope(decision: SoulLifeDecision, event: SoulLifeEvent) {
  const walking = decision.activity?.adapter === "leave_instance";
  const observed = recoveryOpportunity(event, walking ? "leave_instance" : "return_home"), scope = decision.activity?.scope;
  if (!observed || !scope || scope.target_ids.length !== (walking ? 2 : 1) || scope.target_ids[0] !== observed.instance_id ||
      (walking && scope.target_ids[1] !== observed.exit?.trigger_id) ||
      scope.item_id !== (walking ? null : 6948) || scope.quantity !== (walking ? null : 1) ||
      scope.participant_soul_ids.length || scope.max_price_copper !== null)
    throw new Error("recovery_scope_not_observed");
}
