import "../test-env.ts";
import { test, expect } from "bun:test";
import { hydrateNativeQuestTargets } from "./continuous-life-route.ts";
import { SoulLifeEventSchema } from "./continuous-life.ts";
import { dungeonPreparationOfferingEnabled } from "./dungeon-offer.ts";
import { jevConfig } from "../jev.ts";

test('duel offers are fixed-cohort native mapped observations, off by default and never peer consent',async()=>{
  const keys=['SOUL_JEV_MODE','SOUL_JEV_COHORT','AI_MMO_SOUL_AUTONOMOUS_DUEL_ENABLED','SOUL_JEV_SAMPLE_PERCENT'];
  const previous=keys.map(k=>process.env[k]);
  try {
    process.env.SOUL_JEV_MODE='hybrid';process.env.SOUL_JEV_COHORT=Array.from({length:100},(_,i)=>i+1).join(',');
    process.env.AI_MMO_SOUL_AUTONOMOUS_DUEL_ENABLED='1';
    const row={boot_id:'boot',soul_id:1,character_guid:101,actor_generation:7,native_generation:9,
      peer_soul_id:2,peer_character_guid:102,peer_actor_generation:8,peer_native_generation:10,map_id:0,
      actor_phase_mask:1,peer_phase_mask:1,distance_yards:8,observed_at_ms:1000,outdoor_solo_bot_pair:true,
      execution_available:true,evidence_source:'native_duel_peer'};
    const event=SoulLifeEventSchema.parse({event_id:crypto.randomUUID(),soul_id:1,
      source:{kind:'native',identity:'worldserver.quest',boot_id:'boot'},dedupe_key:'duel-offer',kind:'quest.snapshot',
      actor_soul_id:1,actor_generation:7,occurred_at_ms:1000,observed_at_ms:1000,audience:'self',authority:'observed',
      payload_version:1,payload:{duel_observations:[row],available_adapters:['duel']}});
    let peerQueries=0,mapped=true;
    const db={query:async()=>[[],[]],execute:async(sql:string)=>{
      if(sql.includes('SELECT p.character_guid')){peerQueries++;return [mapped?[{character_guid:102}]:[],[]];}
      if(sql.includes('SELECT p.soul_id'))return [[{soul_id:1,character_guid:101,character_level:20,character_class:1,character_race:1,character_map:0,character_zone:1}],[]];
      return [[],[]];
    }} as never;
    const offered=await hydrateNativeQuestTargets(db,event);
    expect(offered.payload.available_adapters).toEqual(['duel']);expect(offered.payload.duel_observations).toEqual([row]);
    expect(peerQueries).toBe(1);
    process.env.AI_MMO_SOUL_DUNGEON_ENABLED='1';
    const lfgObs={character_guid:101,native_generation:9,actor_generation:7,dungeon_id:6,dungeon_map_id:36,
      level:20,minimum_level:15,maximum_level:25,team_id:0,talent_points:11,native_role:'damage',
      level_in_catalog_range:true,native_lock_present:false,idle_for_lfg:true,execution_available:false,
      evidence_source:'native_lfg_readiness'};
    const withLfgReady=await hydrateNativeQuestTargets(db,{...event,payload:{...event.payload,dungeon_observation:lfgObs}});
    expect(withLfgReady.payload.available_adapters).toEqual(['duel']);
    // Readiness alone is not a roster: with no offer, quests must stay available.
    const questDb={query:(db as any).query,execute:async(sql:string,args:unknown[])=>sql.includes('character_queststatus')
      ?[[{quest:45,status:3,title:'Fixture',objectives:'Fixture'}],[]]:(db as any).execute(sql,args)} as never;
    process.env.SOUL_JEV_SAMPLE_PERCENT='0';
    expect(dungeonPreparationOfferingEnabled(jevConfig())).toBe(true);
    const solo=await hydrateNativeQuestTargets(questDb,{...event,payload:{...event.payload,dungeon_observation:lfgObs}});
    expect(solo.payload.dungeon_observation).toMatchObject({idle_for_lfg:true});
    expect(solo.payload.dungeon_preparation_offer).toBeNull();
    expect(solo.payload.available_adapters).toEqual(['quest','duel']);
    process.env.AI_MMO_SOUL_PARTY_DEPARTURE_ENABLED='1';
    const runId=crypto.randomUUID(),bootId=crypto.randomUUID();
    const partyDep={boot_id:bootId,soul_id:1,character_guid:101,actor_generation:7,native_generation:9,group_guid:55,
      map_id:36,instance_id:44,phase_mask:1,member_count:5,lfg_party:true,deserter_possible:false,observed_at_ms:1000,
      execution_available:true,evidence_source:'native_party_departure_opportunity'};
    const instObs={character_guid:101,native_generation:9,actor_generation:7,dungeon_id:6,map_id:36,instance_id:44,
      group_guid:55,actor_phase_mask:1,member_character_guids:[101,102,103,104,105],native_role:'damage',alive:true,
      in_combat:false,encounter_authority_available:false,gameplay_completion_observed:false,
      evidence_source:'native_dungeon_instance_membership',
      run_progress:{run_id:runId,dispatch_id:crypto.randomUUID(),boot_id:bootId,
        preparation_lease_id:crypto.randomUUID(),preparation_expires_at_ms:2000,
        queued_at_ms:500,preparation_ended_at_ms:800,observed_at_ms:1000,difficulty:0,
        required_mask:1,final_mask:1,completed_mask:0,
        evidence_source:'native_loaded_encounter_catalog_and_mask',execution_available:false,
        encounters:[{encounter_id:161,encounter_index:0,credit_type:0,credit_entry:639,last_encounter_dungeon:6}]}};
    const baseEvent={...event,source:{...event.source,boot_id:bootId}};
    const inRun=await hydrateNativeQuestTargets(db,{...baseEvent,payload:{recovery:{map_id:36,instance_id:44,generation:7,
      native_generation:9,home_map_id:0,in_dungeon:true,grouped:true,can_return_home:false,at_home:false},
      party_departure:partyDep,dungeon_instance_observation:instObs,available_adapters:[]}});
    expect(inRun.payload.available_adapters).toEqual([]);
    const finishedRun=await hydrateNativeQuestTargets(db,{...baseEvent,payload:{recovery:{map_id:36,instance_id:44,generation:7,
      native_generation:9,home_map_id:0,in_dungeon:true,grouped:true,can_return_home:false,at_home:false},
      party_departure:partyDep,dungeon_instance_observation:{...instObs,run_progress:{...instObs.run_progress,completed_mask:1}},
      available_adapters:[]}});
    expect(finishedRun.payload.available_adapters).toEqual(['leave_party']);
    delete process.env.AI_MMO_SOUL_DUNGEON_ENABLED;delete process.env.AI_MMO_SOUL_PARTY_DEPARTURE_ENABLED;
    const outside=await hydrateNativeQuestTargets(db,{...event,payload:{...event.payload,duel_observations:[{...row,peer_soul_id:101}]}});
    expect(outside.payload.duel_observations).toEqual([]);expect(peerQueries).toBe(3);
    mapped=false;expect((await hydrateNativeQuestTargets(db,event)).payload.available_adapters).toEqual([]);
    process.env.AI_MMO_SOUL_AUTONOMOUS_DUEL_ENABLED='0';
    expect((await hydrateNativeQuestTargets(db,event)).payload.duel_observations).toEqual([]);
  } finally {keys.forEach((k,i)=>{if(previous[i]===undefined)delete process.env[k];else process.env[k]=previous[i];});}
});
