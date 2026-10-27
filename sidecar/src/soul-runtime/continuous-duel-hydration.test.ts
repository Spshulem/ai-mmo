import "../test-env.ts";
import { test, expect } from "bun:test";
import { hydrateNativeQuestTargets } from "./continuous-life-route.ts";
import { SoulLifeEventSchema } from "./continuous-life.ts";

test('duel offers are fixed-cohort native mapped observations, off by default and never peer consent',async()=>{
  const keys=['SOUL_JEV_MODE','SOUL_JEV_COHORT','AI_MMO_SOUL_AUTONOMOUS_DUEL_ENABLED'];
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
    const db={execute:async(sql:string)=>{
      if(sql.includes('SELECT p.character_guid')){peerQueries++;return [mapped?[{character_guid:102}]:[],[]];}
      if(sql.includes('SELECT p.soul_id'))return [[{soul_id:1,character_guid:101,character_level:20,character_class:1,character_race:1,character_map:0,character_zone:1}],[]];
      return [[],[]];
    }} as never;
    const offered=await hydrateNativeQuestTargets(db,event);
    expect(offered.payload.available_adapters).toEqual(['duel']);expect(offered.payload.duel_observations).toEqual([row]);
    expect(peerQueries).toBe(1);
    const outside=await hydrateNativeQuestTargets(db,{...event,payload:{...event.payload,duel_observations:[{...row,peer_soul_id:101}]}});
    expect(outside.payload.duel_observations).toEqual([]);expect(peerQueries).toBe(1);
    mapped=false;expect((await hydrateNativeQuestTargets(db,event)).payload.available_adapters).toEqual([]);
    process.env.AI_MMO_SOUL_AUTONOMOUS_DUEL_ENABLED='0';
    expect((await hydrateNativeQuestTargets(db,event)).payload.duel_observations).toEqual([]);
  } finally {keys.forEach((k,i)=>{if(previous[i]===undefined)delete process.env[k];else process.env[k]=previous[i];});}
});
