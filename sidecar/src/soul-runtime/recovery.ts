import { z } from "zod";
import type { SoulLifeEvent, SoulLifeDecision } from "./continuous-life.ts";

export const RecoveryObservationSchema = z.object({
  map_id: z.number().int().nonnegative(), instance_id: z.number().int().nonnegative(),
  generation: z.number().int().nonnegative(), home_map_id: z.number().int().nonnegative(),
  native_generation: z.number().int().nonnegative(),
  in_dungeon: z.boolean(), grouped: z.boolean(), can_return_home: z.boolean(), at_home: z.boolean(),
}).strict();

export function recoveryOpportunity(event: SoulLifeEvent) {
  const parsed = RecoveryObservationSchema.safeParse(event.payload.recovery);
  if (event.source.kind !== "native" || event.source.identity !== "worldserver.quest" ||
      event.authority !== "observed" || event.audience !== "self" || event.actor_soul_id !== event.soul_id ||
      event.kind !== "quest.snapshot" || !parsed.success || parsed.data.generation !== event.actor_generation ||
      !parsed.data.in_dungeon || parsed.data.grouped || !parsed.data.can_return_home || parsed.data.instance_id <= 0) return null;
  return parsed.data;
}

export function validateRecoveryScope(decision: SoulLifeDecision, event: SoulLifeEvent) {
  const observed = recoveryOpportunity(event), scope = decision.activity?.scope;
  if (!observed || !scope || scope.target_ids.length !== 1 || scope.target_ids[0] !== observed.instance_id ||
      scope.item_id !== 6948 || scope.quantity !== 1 || scope.participant_soul_ids.length || scope.max_price_copper !== null)
    throw new Error("recovery_scope_not_observed");
}
