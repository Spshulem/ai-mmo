// Synthetic interoperability fixture only. Never a live consent or permit.
import type { DungeonEncounterDispatch } from "../src/soul-runtime/dungeon-encounter-transport.ts";
import { encodeDungeonEncounter } from "../src/soul-runtime/dungeon-encounter-transport.ts";
const id=(n:number)=>`11111111-1111-4111-8111-${String(n).padStart(12,"0")}`;
export function encounterWireFixture():DungeonEncounterDispatch {
  return {dispatch_id:id(102),native_execution_observed:false,run:{boot_id:id(100),encounter_id:id(101),
    expires_at_ms:1060000,execution_available:false,bindings:[105,101,103,102,104].map((body,i)=>({
      soul_id:i+1,lease_id:id(10+i),activity_id:id(20+i),decision_id:id(30+i),activity_version:1,
      observation:{instance:{character_guid:body,native_generation:22+i,actor_generation:i===0?0:7+i,dungeon_id:6,map_id:36,
        instance_id:44,group_guid:55,actor_phase_mask:1,member_character_guids:[101,102,103,104,105],
        native_role:i===0?"tank":i===1?"healer":"damage",alive:true,in_combat:false,
        encounter_authority_available:false,gameplay_completion_observed:false,evidence_source:"native_dungeon_instance_membership"},
      target:{guid:"f130000284000064",entry:644,phase_mask:3,distance_yards:12,alive:true,hostile:true,attackable:true,
        evidence_source:"native_dungeon_hostile_creature"}}}))}};
}
if(import.meta.main) for(const member of encodeDungeonEncounter(encounterWireFixture(),1000000).members)console.log(member.wire);
