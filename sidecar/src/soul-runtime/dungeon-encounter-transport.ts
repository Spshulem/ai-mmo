import { z } from "zod";
import { DungeonEncounterRunSchema, type DungeonEncounterRun } from "./dungeon-encounter-store.ts";
import { DEADMINES_LFG_DUNGEON_ID, DEADMINES_MAP_ID } from "./dungeon-ids.ts";

const dispatch=z.object({run:DungeonEncounterRunSchema,dispatch_id:z.string().uuid(),
  native_execution_observed:z.literal(false)}).strict();
const roles={tank:2,healer:4,damage:8} as const;
export interface DungeonEncounterDispatch {
  run:DungeonEncounterRun;dispatch_id:string;native_execution_observed:false;
}
/** Encode ONLY a persisted transaction result. Shape validation cannot prove
 * consent or grant permission. Native owner-thread admission and durable
 * consume/current checks remain mandatory; no target GUID passes through a
 * JS/Lua floating-point number. */
export function encodeDungeonEncounter(input:DungeonEncounterDispatch,nowMs=Date.now()) {
  const {run,dispatch_id}=dispatch.parse(input);
  if(!Number.isSafeInteger(nowMs)||nowMs<0||run.expires_at_ms<=nowMs||run.expires_at_ms-nowMs>120000||
      [run.boot_id,run.encounter_id,dispatch_id,...run.bindings.map(b=>b.lease_id)].some(id=>id!==id.toLowerCase()))
    throw new Error("dungeon_encounter_transport_unavailable");
  const members=run.bindings.slice().sort((a,b)=>a.observation.instance.character_guid-b.observation.instance.character_guid);
  const o=members[0]!.observation;
  const roster=members.map(b=>`${b.observation.instance.character_guid}:${b.observation.instance.native_generation}:${b.observation.instance.actor_generation}:${roles[b.observation.instance.native_role as keyof typeof roles]}:${b.lease_id}`).join(";");
  if(roster.length>1024)throw new Error("dungeon_encounter_transport_unavailable");
  return {encounter_id:run.encounter_id,dispatch_id,boot_id:run.boot_id,expires_at_ms:run.expires_at_ms,
    native_execution_observed:false as const,evidence_source:"persisted_dungeon_encounter_dispatch" as const,
    members:members.map(b=>({soul_id:b.soul_id,lease_id:b.lease_id,character_guid:b.observation.instance.character_guid,
      // Versioned bounded ASCII: each owner receives its own body with the
      // identical all-five scope. Never use a queue/preparation roster here.
      wire:["enc1",run.boot_id,run.encounter_id,dispatch_id,b.observation.instance.character_guid,DEADMINES_LFG_DUNGEON_ID,DEADMINES_MAP_ID,
        o.instance.instance_id,o.instance.group_guid,o.instance.actor_phase_mask,o.target.phase_mask,
        o.target.entry,o.target.guid,run.expires_at_ms,roster].join("|")}))};
}
