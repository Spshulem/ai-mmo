import { expect,test } from "bun:test";
import { SoulLifeEventSchema } from "./continuous-life.ts";
import { validateDungeonEncounterObservationBatch } from "./dungeon-encounter-observation-batch.ts";
import { hydrateDungeonEncounterOffer } from "./dungeon-encounter-offer.ts";

function fixture() {
  const now=1000000,boot=crypto.randomUUID(),cohort=new Set(Array.from({length:100},(_,i)=>i+1));
  const events=Array.from({length:5},(_,i)=>{const id=crypto.randomUUID();return SoulLifeEventSchema.parse({
    event_id:id,soul_id:i+1,actor_soul_id:i+1,actor_generation:0,source:{kind:"native",identity:"worldserver.quest",boot_id:boot},
    dedupe_key:`encounter-observation:${id}`,kind:"quest.snapshot",occurred_at_ms:now,observed_at_ms:now,
    audience:"self",authority:"observed",payload_version:1,payload:{
      recovery:{map_id:36,instance_id:44,generation:0,native_generation:22+i,home_map_id:0,
        in_dungeon:true,grouped:true,can_return_home:false,at_home:false},
      dungeon_encounter_observation:{instance:{character_guid:101+i,actor_generation:0,native_generation:22+i,
        dungeon_id:6,map_id:36,instance_id:44,group_guid:55,actor_phase_mask:1,member_character_guids:[101,102,103,104,105],
        native_role:["tank","healer","damage","damage","damage"][i],alive:true,in_combat:false,
        encounter_authority_available:false,gameplay_completion_observed:false,evidence_source:"native_dungeon_instance_membership"},
        target:{guid:"f130000284000064",entry:644,phase_mask:1,distance_yards:12,alive:true,hostile:true,
          attackable:true,evidence_source:"native_dungeon_hostile_creature"}}}});});
  return {now,boot,cohort,events,input:{boot_id:boot,events}};
}
test("first five actual reads build identical separate finite offers without prior peer snapshots",async()=>{
  const f=fixture(),validated=validateDungeonEncounterObservationBatch(f.input,f.cohort,true,f.now);
  const rows=f.events.map((e,i)=>({soul_id:e.soul_id,character_guid:101+i,event_id:null}));
  const db={query:async()=>[rows,[]]} as never;
  for(const e of f.events)expect(await hydrateDungeonEncounterOffer(db,e,100+e.soul_id,f.cohort,true,f.now,f.events)).toEqual(validated.offer);
  expect(validated.offer.execution_available).toBe(false);
  rows.pop();expect(await hydrateDungeonEncounterOffer(db,f.events[0]!,101,f.cohort,true,f.now,f.events)).toBeNull();
});
test("batch refuses forged capabilities, missing recovery, cross-native lifetime and shared identity changes",()=>{
  for(const change of ["recovery","generation","native","instance","target","outside","duplicate","capability","boot","authority","stale","future"]) {
    const f=fixture(),e=f.events[4]! as any;
    if(change==="recovery")delete e.payload.recovery;
    if(change==="generation")e.payload.recovery.generation++;
    if(change==="native")e.payload.recovery.native_generation++;
    if(change==="instance")e.payload.recovery.instance_id++;
    if(change==="target")e.payload.dungeon_encounter_observation.target.guid="f130000284000065";
    if(change==="outside"){e.soul_id=101;e.actor_soul_id=101;}
    if(change==="duplicate"){e.soul_id=4;e.actor_soul_id=4;}
    if(change==="capability")e.payload.available_adapters=["dungeon_encounter"];
    if(change==="boot")e.source.boot_id=crypto.randomUUID();
    if(change==="authority")e.authority="consented";
    if(change==="stale"){e.occurred_at_ms-=6000;e.observed_at_ms-=6000;}
    if(change==="future"){e.occurred_at_ms++;e.observed_at_ms++;}
    expect(()=>validateDungeonEncounterObservationBatch(f.input,f.cohort,true,f.now)).toThrow();
  }
  const f=fixture();expect(()=>validateDungeonEncounterObservationBatch(f.input,f.cohort,false,f.now)).toThrow();
  expect(()=>validateDungeonEncounterObservationBatch(f.input,new Set([1]),true,f.now)).toThrow();
});
