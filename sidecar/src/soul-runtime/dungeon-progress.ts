import {z} from "zod";
import { DEADMINES_LFG_DUNGEON_ID, DEADMINES_MAP_ID } from "./dungeon-ids.ts";
const uint=z.number().int().min(0).max(0xffffffff),id=uint.refine(n=>n>0);
const time=z.number().int().safe().positive();

/** The catalog is supplied by native ObjectMgr, not an assumed boss list.
 * A full mask is instance progress, never personal action or run acceptance. */
export const DungeonProgressSchema=z.object({
  run_id:z.string().uuid(),dispatch_id:z.string().uuid(),boot_id:z.string().uuid(),
  preparation_lease_id:z.string().uuid(),preparation_expires_at_ms:time,
  queued_at_ms:time,preparation_ended_at_ms:time,observed_at_ms:time,difficulty:z.literal(0),
  required_mask:id,final_mask:id,completed_mask:uint,
  evidence_source:z.literal("native_loaded_encounter_catalog_and_mask"),execution_available:z.literal(false),
  encounters:z.array(z.object({encounter_id:id,encounter_index:z.number().int().min(0).max(31),
    credit_type:z.union([z.literal(0),z.literal(1)]),credit_entry:id,
    last_encounter_dungeon:z.union([z.literal(0),z.literal(DEADMINES_LFG_DUNGEON_ID)])}).strict()).min(1).max(32),
}).strict().superRefine((p,ctx)=>{
  const required=p.encounters.reduce((n,e)=>n|2**e.encounter_index,0)>>>0;
  const finals=p.encounters.filter(e=>e.last_encounter_dungeon===DEADMINES_LFG_DUNGEON_ID);
  if(new Set(p.encounters.map(e=>e.encounter_id)).size!==p.encounters.length ||
      p.encounters.some((e,i)=>i>0&&e.encounter_index<=p.encounters[i-1]!.encounter_index) ||
      required!==p.required_mask || finals.length!==1 || 2**finals[0]!.encounter_index!==p.final_mask ||
      ((p.completed_mask&~required)>>>0)!==0 || p.queued_at_ms>p.preparation_ended_at_ms ||
      p.preparation_ended_at_ms>=p.preparation_expires_at_ms || p.observed_at_ms<p.preparation_ended_at_ms)
    ctx.addIssue({code:z.ZodIssueCode.custom,message:"dungeon_native_progress_mismatch"});
});
export type DungeonProgress=z.infer<typeof DungeonProgressSchema>;
