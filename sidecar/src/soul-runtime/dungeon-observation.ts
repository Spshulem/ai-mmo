import { z } from "zod";
import {DungeonProgressSchema} from "./dungeon-progress.ts";

export const DungeonObservationSchema = z.object({
  character_guid: z.number().int().safe().positive().max(0xffffffff), native_generation: z.number().int().safe().nonnegative(),
  actor_generation: z.number().int().safe().nonnegative(),
  dungeon_id: z.literal(6), dungeon_map_id: z.literal(36),
  level: z.number().int().min(1).max(80), minimum_level: z.number().int().min(1).max(80),
  maximum_level: z.number().int().min(1).max(80), team_id: z.union([z.literal(0), z.literal(1)]),
  talent_points: z.number().int().min(0).max(71), native_role: z.enum(["tank", "healer", "damage", "unknown"]),
  level_in_catalog_range: z.boolean(), native_lock_present: z.boolean(), idle_for_lfg: z.boolean(),
  execution_available: z.literal(false), evidence_source: z.literal("native_lfg_readiness"),
}).strict().refine(row => row.minimum_level <= row.maximum_level &&
  row.level_in_catalog_range === (row.level >= row.minimum_level && row.level <= row.maximum_level));

/** Readiness facts never offer execution, consent, gear suitability or a path. */
export function bindDungeonObservation(raw: unknown, characterGuid: number, generation: number) {
  const parsed = DungeonObservationSchema.safeParse(raw);
  return parsed.success && parsed.data.character_guid === characterGuid && parsed.data.actor_generation === generation
    ? parsed.data : null;
}

const bodyId=z.number().int().safe().positive().max(0xffffffff);
export const DungeonInstanceObservationSchema=z.object({
  character_guid:bodyId,native_generation:z.number().int().safe().positive(),
  actor_generation:z.number().int().safe().nonnegative(),dungeon_id:z.literal(6),map_id:z.literal(36),
  instance_id:bodyId,group_guid:bodyId,actor_phase_mask:bodyId,
  member_character_guids:z.array(bodyId).length(5),native_role:z.enum(["tank","healer","damage","unknown"]),
  alive:z.boolean(),in_combat:z.boolean(),encounter_authority_available:z.literal(false),
  gameplay_completion_observed:z.literal(false),evidence_source:z.literal("native_dungeon_instance_membership"),
  run_progress:DungeonProgressSchema.optional(),
}).strict().refine(row=>row.member_character_guids.includes(row.character_guid) &&
  row.member_character_guids.every((id,i,ids)=>i===0 || id>ids[i-1]!));

/** Membership is an own observation, never peer consent/co-location or gameplay. */
export function bindDungeonInstanceObservation(raw:unknown,characterGuid:number,generation:number,nativeGeneration:number,instanceId:number) {
  const parsed=DungeonInstanceObservationSchema.safeParse(raw);
  return parsed.success && parsed.data.character_guid===characterGuid && parsed.data.actor_generation===generation &&
    parsed.data.native_generation===nativeGeneration && parsed.data.instance_id===instanceId ? parsed.data : null;
}
