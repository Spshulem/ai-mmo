import { z } from "zod";
import type { DungeonDispatchCommit } from "./dungeon-consent-store.ts";
import { DEADMINES_LFG_DUNGEON_ID, DEADMINES_MAP_ID } from "./dungeon-ids.ts";

export const DungeonNativeRoleSchema = z.enum(["tank", "healer", "damage"]);
export type DungeonNativeRole = z.infer<typeof DungeonNativeRoleSchema>;
const id = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
const integer = z.number().int().safe().positive();
const binding = z.object({
  lease_id: id, soul_id: integer, activity_id: id, activity_version: integer,
  character_guid: integer.max(0xffffffff), actor_generation: integer,
  native_generation: integer, expires_at_ms: integer, native_role: DungeonNativeRoleSchema,
}).strict();
const dispatchSchema = z.object({
  dispatch_id: id, boot_id: id, native_execution_observed: z.literal(false),
  run: z.object({
    run_constraint: z.string().regex(/^dungeon_run:[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/),
    execution_available: z.literal(false), team_id: z.union([z.literal(0), z.literal(1)]),
    bindings: z.array(binding).length(5),
  }).strict(),
}).strict();
const roles = { tank: 2, healer: 4, damage: 8 } as const;

/** Value transport for the persisted all-five commit only. This shape checker
 * does not establish consent: callers must obtain the input from the locked
 * store, never an HTTP/model-authored dispatch object. Native owner-thread
 * admission, all-five freshness and durable reservation remain mandatory. */
export function encodeDungeonPreparation(input: DungeonDispatchCommit, nowMs = Date.now()) {
  const parsed = dispatchSchema.parse(input);
  if (!Number.isSafeInteger(nowMs) || nowMs < 0) throw new Error("dungeon_native_transport_unavailable");
  const members = parsed.run.bindings.slice().sort((a, b) => a.character_guid - b.character_guid);
  const expires = members[0]!.expires_at_ms;
  if (expires <= nowMs || expires - nowMs > 300_000 || members.some(m => m.expires_at_ms !== expires) ||
      members.filter(m => m.native_role === "tank").length !== 1 ||
      members.filter(m => m.native_role === "healer").length !== 1 ||
      members.filter(m => m.native_role === "damage").length !== 3 ||
      ["lease_id", "soul_id", "activity_id", "character_guid"].some(key =>
        new Set(members.map(m => m[key as keyof typeof m])).size !== 5))
    throw new Error("dungeon_native_transport_unavailable");
  const roster = members.map(m => `${m.character_guid}:${m.native_generation}:${roles[m.native_role]}:${m.lease_id}`).join(";");
  if (roster.length > 1024) throw new Error("dungeon_native_transport_unavailable");
  return {
    run_id: parsed.run.run_constraint.slice("dungeon_run:".length),
    dispatch_id: parsed.dispatch_id, boot_id: parsed.boot_id,
    dungeon_id: DEADMINES_LFG_DUNGEON_ID, dungeon_map_id: DEADMINES_MAP_ID, team_id: parsed.run.team_id,
    expires_at_ms: expires, roster_encoding: roster,
    members: members.map(m => ({ ...m, role_mask: roles[m.native_role] })),
    evidence_source: "persisted_dungeon_preparation" as const,
    native_execution_observed: false as const,
  };
}
