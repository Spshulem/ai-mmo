import { z } from "zod";
import type { SoulLifeDecision, SoulLifeEvent } from "./continuous-life.ts";

// A body selector narrows execution inside the independently fixed hybrid
// observation cohort. Empty or malformed configuration grants no capability.
export function gatheringExecutionBodies(value = process.env.AI_MMO_SOUL_GATHERING_GUIDS ?? ""): Set<number> {
  const parts = value.split(",");
  if (!value || parts.length > 100 || parts.some(part => !/^[0-9]+$/.test(part))) return new Set();
  const ids = parts.map(Number);
  if (new Set(ids).size !== ids.length || ids.some(id => !Number.isSafeInteger(id) || id <= 0 || id > 0xffffffff))
    return new Set();
  return new Set(ids);
}

export const GatheringObservationSchema = z.object({
  node_guid: z.number().int().positive().max(0xffffffff),
  spawn_id: z.number().int().positive().max(0xffffffff),
  entry: z.number().int().positive().max(0xffffffff),
  map_id: z.number().int().nonnegative(),
  phase_mask: z.number().int().positive(),
  actor_phase_mask: z.number().int().positive(),
  native_generation: z.number().int().positive(),
  skill_id: z.union([z.literal(182), z.literal(186)]),
  required_skill: z.number().int().nonnegative().max(65535),
  skill_value: z.number().int().positive().max(65535),
  // The body's own gathering spell for the node's lock: 2366 / 2575 on 3.3.5; derived from Forever's spell data.
  spell_id: z.number().int().positive().max(0xffffffff),
  distance_yards: z.number().min(0).max(80),
  execution_available: z.boolean(),
  inventory_capacity_verified: z.literal(false),
  evidence_source: z.literal("native_gathering_node"),
}).strict().refine(v => v.skill_value >= v.required_skill, "native gathering skill mismatch");
export type GatheringObservation = z.infer<typeof GatheringObservationSchema>;

export function gatheringOpportunity(event: SoulLifeEvent, target: number): GatheringObservation | null {
  if (event.source.kind !== "native" || event.source.identity !== "worldserver.quest" || event.authority !== "observed" ||
      event.kind !== "quest.snapshot" || event.actor_soul_id !== event.soul_id || event.actor_generation === null ||
      !Array.isArray(event.payload.gathering_observations)) return null;
  for (const raw of event.payload.gathering_observations.slice(0, 4)) {
    const row = GatheringObservationSchema.safeParse(raw);
    if (row.success && row.data.spawn_id === target && row.data.execution_available) return row.data;
  }
  return null;
}
export function validateGatheringScope(decision: SoulLifeDecision, event: SoulLifeEvent): void {
  const scope = decision.activity?.scope;
  if (!scope || scope.target_ids.length !== 1 || !gatheringOpportunity(event, scope.target_ids[0]) ||
      scope.participant_soul_ids.length || scope.item_id !== null || scope.quantity !== null || scope.max_price_copper !== null)
    throw new Error("gathering_requires_exact_native_resource");
}
export function sameGatheringNode(a: GatheringObservation, b: GatheringObservation): boolean {
  return (["node_guid", "spawn_id", "entry", "map_id", "phase_mask", "actor_phase_mask", "native_generation", "skill_id", "spell_id", "required_skill"] as const)
    .every(key => a[key] === b[key]) && b.execution_available;
}
export const GatheringReceiptSchema = z.object({
  lease_id: z.string().uuid(), phase: z.enum(["walking", "casting", "looting", "completed", "failed"]),
  reason: z.string().max(128), node_guid: z.number().int().positive(), spawn_id: z.number().int().positive(),
  entry: z.number().int().positive(), map_id: z.number().int().nonnegative(),
  actor_phase_mask: z.number().int().positive(), native_generation: z.number().int().positive(),
  expires_at_ms: z.number().int().positive(),
  acquired: z.array(z.object({ item_id: z.number().int().positive(), quantity: z.number().int().positive(),
    item_guid: z.string().regex(/^[1-9][0-9]{0,19}$/), acquired_at_ms: z.number().int().positive(),
    in_inventory: z.boolean() }).strict()).max(16),
  evidence_source: z.literal("native_resource_inventory_acquisition"),
}).strict().refine(v => v.phase !== "completed" || v.acquired.length > 0, "missing native acquisition");

export function validateGatheringTerminal(event: SoulLifeEvent) {
  if (event.kind === "gathering.failed" && event.payload.gathering_receipt == null &&
      event.payload.native_admission_status === "unobserved" && event.source.identity === "worldserver.quest") return null;
  const receipt = GatheringReceiptSchema.parse(event.payload.gathering_receipt);
  if (event.source.identity !== "worldserver.quest" || receipt.lease_id !== event.payload.execution_lease_id ||
      receipt.spawn_id !== event.payload.resource_spawn_id ||
      (event.kind === "gathering.completed" ? receipt.phase !== "completed" : receipt.phase !== "failed"))
    throw new Error("gathering_terminal_not_observed");
  return receipt;
}
