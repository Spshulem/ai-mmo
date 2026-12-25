import {expect,test} from "bun:test";
import {summarizeDungeonLifecycles,inspectDungeonLifecycles} from "./dungeon-lifecycle.ts";
import {dungeonProgressFixture} from "./dungeon-progress.test.ts";
import {SoulLifeDecisionSchema,SoulLifeEventSchema,lifeDigest} from "./continuous-life.ts";
import {encodeDungeonPreparation} from "./dungeon-native-transport.ts";
import {DungeonEncounterOfferSchema,dungeonEncounterConstraints} from "./dungeon-encounter-consent.ts";
import {DungeonEncounterRunSchema} from "./dungeon-encounter-store.ts";
import {encodeDungeonEncounter} from "./dungeon-encounter-transport.ts";
import {buildDungeonLootOffers,dungeonLootConstraints} from "./dungeon-loot-consent.ts";
import {DungeonLootLeaseSchema} from "./dungeon-loot-store.ts";
import {encodeDungeonLoot} from "./dungeon-loot-transport.ts";
type Row=Record<string,any>;

function fixture(){
  const base=dungeonProgressFixture(),t=1800000000000,boot=base.wire.boot_id;
  const dispatch=structuredClone(base.dispatch);for(const m of dispatch.run.bindings)m.expires_at_ms+=t;
  const wire=encodeDungeonPreparation(dispatch,t+1000),souls=wire.members.map(m=>m.soul_id);
  const w={fromMs:t,toMs:t+300000,bootId:boot,cohort:Array.from({length:100},(_,i)=>i+1)};
  const readiness=wire.members.map(m=>({character_guid:m.character_guid,actor_generation:7,native_generation:m.native_generation,
    dungeon_id:6,dungeon_map_id:36,level:20,minimum_level:15,maximum_level:25,team_id:0,talent_points:11,
    native_role:m.native_role,level_in_catalog_range:true,native_lock_present:false,idle_for_lfg:true,
    execution_available:false,evidence_source:"native_lfg_readiness"}));
  function life(soul:number,kind:string,at:number,payload:Row){return SoulLifeEventSchema.parse({
    event_id:crypto.randomUUID(),soul_id:soul,actor_soul_id:soul,actor_generation:7,
    source:{kind:"native",identity:"worldserver.quest",boot_id:boot},dedupe_key:crypto.randomUUID(),kind,
    occurred_at_ms:at,observed_at_ms:at,audience:"self",authority:"observed",payload_version:1,payload})}
  function choose(e:ReturnType<typeof life>,adapter:string,target:number,constraints:string[],duration:number,item:number|null=null){
    return SoulLifeDecisionSchema.parse({decision_id:crypto.randomUUID(),disposition:"commit",
      motivation:{change:"retain",evidence:[e.event_id]},relationships:[],speech:null,
      activity:{activity_id:crypto.randomUUID(),adapter,purpose:"Own finite fixture choice",scope:{objective:"Fixture",
        target_ids:[target],participant_soul_ids:item===null?souls.filter(s=>s!==e.soul_id):[],
        item_id:item,quantity:item===null?null:1,max_price_copper:null,constraints},review_after_ms:5000,expires_after_ms:duration},
      attention:{routine_event_kinds:[],review_after_ms:5000},rationale:"Own choice",evidence:[e.event_id]})}
  const origins:Row[]=[],observations:Row[]=[],actions:Row[]=[],instances:Row[]=[];
  for(let j=0;j<5;j++){
    const own=wire.members[j]!,prep=structuredClone(base.row.preparation_event);
    prep.event_id=crypto.randomUUID();prep.soul_id=prep.actor_soul_id=own.soul_id;
    prep.occurred_at_ms=prep.observed_at_ms=t+3000;
    Object.assign(prep.payload,{execution_lease_id:own.lease_id,activity_id:own.activity_id});
    Object.assign(prep.payload.dungeon_preparation_receipt,{lease_id:own.lease_id,character_guid:own.character_guid,
      native_generation:own.native_generation,expires_at_ms:t+241000,queued_at_ms:t+2000,observed_at_ms:t+3000});
    const trigger=life(own.soul_id,"quest.snapshot",t+500,{dungeon_observation:readiness[j],available_adapters:["dungeon"],
      dungeon_preparation_offer:{run_id:wire.run_id,boot_id:boot,dungeon_id:6,dungeon_map_id:36,window_start_ms:t+400,
        expires_at_ms:t+300400,members:readiness.map((observation,i)=>({soul_id:i+1,observation})),
        preparation_available:true,execution_available:false,evidence_source:"persisted_native_roster"}});
    const decision=choose(trigger,"dungeon",6,[`dungeon_run:${wire.run_id}`],240500);decision.activity!.activity_id=own.activity_id;
    origins.push({...own,adapter:"dungeon",target_id:6,boot_id:boot,mapped_guid:own.character_guid,issued_ms:t+1000,
      expiry_ms:t+241000,decision_id:decision.decision_id,parent_id:decision.decision_id,consent_json:decision,
      consent_model:"gpt-5.6-luna",consent_ms:t+600,plan_scope:decision.activity!.scope,consent_event:trigger,
      preparation_event:prep,claim_detail:{run_json:dispatch.run,native_outcome_observed:false},
      dispatch_detail:{run_json:dispatch.run,dispatch_id:wire.dispatch_id,boot_id:boot,native_outcome_observed:false}});
    const ownInstance=structuredClone(base.observation);
    Object.assign(ownInstance,{character_guid:own.character_guid,native_generation:own.native_generation,native_role:own.native_role});
    Object.assign(ownInstance.run_progress,{preparation_lease_id:own.lease_id,preparation_expires_at_ms:t+241000,
      queued_at_ms:t+2000,preparation_ended_at_ms:t+3000,observed_at_ms:t+10000});
    instances.push(ownInstance);
    for(const [mask,offset] of [[0,10000],[1,15000],[5,20000]]){
      const o=structuredClone(ownInstance);o.run_progress.completed_mask=mask!;o.run_progress.observed_at_ms=t+offset!;
      const e=life(own.soul_id,mask===5?"dungeon.run.completed":"dungeon.run.progress",t+offset!,
        {dungeon_run_observation:o,completion_scope:"own_native_catalog_observation",gameplay_certified:false,available_adapters:[]});
      observations.push({event_json:e,reassessed_ms:mask===5?t+21000:null});
    }
  }
  for(let encounter=0;encounter<2;encounter++){
    const entry=encounter?20:10,start=t+10000+encounter*4000,issued=start+2000,kill=issued+2000;
    const members=instances.map((instance,i)=>{const own=structuredClone(instance);
      own.run_progress.observed_at_ms=start+500;own.run_progress.completed_mask=encounter?1:0;
      return {soul_id:i+1,observation:{instance:own,target:{guid:`f1300002840000${encounter?"65":"64"}`,entry,
        phase_mask:1,distance_yards:12,alive:true,hostile:true,attackable:true,evidence_source:"native_dungeon_hostile_creature"}}}});
    const offer=DungeonEncounterOfferSchema.parse({encounter_id:crypto.randomUUID(),boot_id:boot,window_start_ms:start,
      expires_at_ms:start+120000,members,execution_available:false,evidence_source:"persisted_native_encounter_roster"});
    const triggers=members.map(m=>life(m.soul_id,"quest.snapshot",start+500,
      {dungeon_encounter_observation:m.observation,dungeon_encounter_offer:offer,available_adapters:["dungeon_encounter"]}));
    const choices=triggers.map(e=>choose(e,"dungeon_encounter",entry,dungeonEncounterConstraints(offer),60000));
    const run=DungeonEncounterRunSchema.parse({boot_id:boot,encounter_id:offer.encounter_id,execution_available:false,
      expires_at_ms:start+61000,bindings:members.map((m,i)=>({lease_id:crypto.randomUUID(),soul_id:m.soul_id,
        activity_id:choices[i]!.activity!.activity_id,activity_version:1,decision_id:choices[i]!.decision_id,observation:m.observation}))});
    const encoded=encodeDungeonEncounter({run,dispatch_id:run.encounter_id,native_execution_observed:false},issued);
    for(let j=0;j<5;j++){
      const b=run.bindings[j]!,choice=choices[j]!,i=b.observation.instance;
      const row:Row={lease_id:b.lease_id,soul_id:b.soul_id,activity_id:b.activity_id,activity_version:1,
        character_guid:i.character_guid,mapped_guid:i.character_guid,actor_generation:7,boot_id:boot,
        target_id:entry,adapter:"dungeon_encounter",decision_id:b.decision_id,parent_id:b.decision_id,
        issued_ms:issued,expiry_ms:run.expires_at_ms,consent_ms:start+1000,consent_model:"gpt-5.6-luna",
        consent_json:choice,consent_event:triggers[j],plan_scope:choice.activity!.scope,state:"failed",
        claim_detail:{run_json:run,native_outcome_observed:false},
        dispatch_detail:{run_json:run,boot_id:boot,dispatch_id:run.encounter_id,native_outcome_observed:false}};
      if(j===0){
        const actionId=crypto.randomUUID(),receipt={lease_id:b.lease_id,encounter_id:run.encounter_id,
          dispatch_id:run.encounter_id,boot_id:boot,character_guid:i.character_guid,native_generation:i.native_generation,
          actor_generation:7,expires_at_ms:run.expires_at_ms,observed_at_ms:kill,phase:"encounter_ended",
          reason:"native_exact_target_defeated",evidence_source:"native_encounter_owner_bridge",gameplay_completion_observed:false,
          defeat:{action_id:actionId,spell_id:0,target_guid:b.observation.target.guid,target_entry:entry,
            observed_at_ms:kill,evidence_source:"native_unit_kill_action"},
          loot_observation:{evidence_source:"native_attributed_corpse_loot",defeat_action_id:actionId,
            target_guid:b.observation.target.guid,target_entry:entry,observed_at_ms:kill,map_id:36,instance_id:44,group_guid:55,
            phase_mask:1,target_phase_mask:1,loot_method:0,distance_yards:2,native_loot_allowed:true,copper_available:0,
            actor_in_combat:false,execution_available:false,custody_observed:false,inventory_capacity_verified:false,
            items:[{slot:0,item_id:42,count:1,blocked_by_native_distribution:false}]}};
        const e=life(1,"dungeon.encounter.ended",kill,{execution_lease_id:b.lease_id,activity_id:b.activity_id,activity_version:1,
          reason:receipt.reason,dungeon_encounter_receipt:receipt,available_adapters:["dungeon_loot"]});
        row.event_json=e;row.terminal_event_id=e.event_id;row.action_ms=issued+1;
        row.action_detail={action_id:actionId,boot_id:boot,encounter_id:run.encounter_id,dispatch_id:run.encounter_id,
          owner_lease_id:b.lease_id,wire_hash:lifeDigest(encoded.members[0]!.wire),native_execution_observed:false,expires_at_ms:run.expires_at_ms};
        if(encounter===1){
          const offer=buildDungeonLootOffers({event:e,characterGuid:i.character_guid,nativeGeneration:i.native_generation,
            bootId:boot,cohort:new Set(w.cohort),nowMs:kill})[0]!;
          expect(offer).toBeDefined();e.payload.dungeon_loot_offer=offer;
          const choice=choose(e,"dungeon_loot",entry,dungeonLootConstraints(offer),20000,42);
          const lease=DungeonLootLeaseSchema.parse({lease_id:crypto.randomUUID(),activity_id:choice.activity!.activity_id,
            activity_version:1,decision_id:choice.decision_id,soul_id:1,adapter:"dungeon_loot",offer,
            member_character_guids:i.member_character_guids,expires_at_ms:kill+20100,execution_available:false,native_execution_observed:false});
          const encoded=encodeDungeonLoot(lease,kill+200),at=kill+500;
          const receipt={lease_id:lease.lease_id,boot_id:boot,encounter_id:run.encounter_id,dispatch_id:run.encounter_id,
            defeat_lease_id:b.lease_id,defeat_action_id:actionId,character_guid:i.character_guid,native_generation:i.native_generation,
            actor_generation:7,defeat_observed_at_ms:kill,expires_at_ms:lease.expires_at_ms,observed_at_ms:at,
            map_id:36,instance_id:44,group_guid:55,phase_mask:1,target_phase_mask:1,target_entry:entry,target_guid:b.observation.target.guid,
            loot_method:0,slot:0,item_id:42,quantity:1,member_character_guids:i.member_character_guids,
            phase:"completed",reason:"native_corpse_inventory_acquisition",item_guid:"99",in_inventory:true,custody_observed:true,
            dungeon_completion_observed:false,evidence_source:"native_corpse_inventory_acquisition"};
          const terminal=life(1,"dungeon.loot.completed",at,{execution_lease_id:lease.lease_id,activity_id:lease.activity_id,
            activity_version:1,reason:receipt.reason,dungeon_loot_receipt:receipt});
          actions.push({lease_id:lease.lease_id,soul_id:1,activity_id:lease.activity_id,activity_version:1,adapter:"dungeon_loot",
            character_guid:i.character_guid,mapped_guid:i.character_guid,actor_generation:7,boot_id:boot,target_id:entry,
            decision_id:choice.decision_id,parent_id:choice.decision_id,consent_json:choice,consent_event:e,consent_model:"gpt-5.6-luna",
            consent_ms:kill+100,issued_ms:kill+200,expiry_ms:lease.expires_at_ms,plan_scope:choice.activity!.scope,state:"completed",
            event_json:terminal,terminal_event_id:terminal.event_id,reassessed_ms:at+100,
            claim_detail:{lease_json:lease,native_outcome_observed:false},dispatch_detail:{lease_json:lease,
              wire:encoded.wire,wire_hash:lifeDigest(encoded.wire),native_outcome_observed:false}});
        }
      }
      actions.push(row);
    }
  }
  return {input:{origins,observations,actions},w};
}
test("exact five own entries, required native defeats, earned custody and five memories join one run",()=>{
  const f=fixture(),result=summarizeDungeonLifecycles(f.input,f.w);
  expect(result.rejected_witnesses).toBe(0);expect(result.own_native_entries).toBe(5);
  expect(result.attributed_required_encounters).toBe(2);expect(result.earned_loot_acquisitions).toBe(1);
  expect(result.own_luna_reassessments).toBe(5);expect(result.joined_reassessed_lifecycles).toBe(1);
  expect(result.lifecycle_certified).toBe(true);expect(result.evidence[0]!.defeat_event_ids).toHaveLength(2);
  const straddling=structuredClone(f.input.observations[0]!);
  straddling.event_json.event_id=crypto.randomUUID();
  straddling.event_json.payload.dungeon_run_observation.run_progress.preparation_lease_id=crypto.randomUUID();
  straddling.event_json.payload.dungeon_run_observation.run_progress.queued_at_ms=f.w.fromMs-1000;
  const withStraddling=summarizeDungeonLifecycles({...f.input,observations:[...f.input.observations,straddling]},f.w);
  expect(withStraddling.rejected_witnesses).toBe(0);
  expect(withStraddling.lifecycle_certified).toBe(true);
});
test("no peers, old completed lockout, split run, missing boss, missing loot or missing own memory cannot pass",()=>{
  const mutations:Array<(f:ReturnType<typeof fixture>)=>void>=[
    f=>{f.input.origins.pop()},f=>{f.input.observations=f.input.observations.filter(r=>r.event_json.soul_id!==5)},
    f=>{f.input.observations=f.input.observations.filter(r=>r.event_json.payload.dungeon_run_observation.run_progress.completed_mask!==0)},
    f=>{f.input.observations[0]!.event_json.payload.dungeon_run_observation.run_progress.run_id=crypto.randomUUID()},
    f=>{f.input.observations[1]!.event_json.payload.dungeon_run_observation.instance_id++},
    f=>{f.input.observations.find(r=>r.event_json.kind==="dungeon.run.completed")!.reassessed_ms=null},
    f=>{f.input.actions=f.input.actions.filter(r=>r.adapter!=="dungeon_loot")},
    f=>{f.input.actions=f.input.actions.filter(r=>r.target_id!==10)},
    f=>{f.input.actions.find(r=>r.adapter==="dungeon_loot")!.reassessed_ms=null},
    f=>{f.input.actions.find(r=>r.event_json?.kind==="dungeon.encounter.ended")!.action_detail=null},
    f=>{f.input.actions.find(r=>r.event_json?.kind==="dungeon.encounter.ended")!.action_detail.owner_lease_id=crypto.randomUUID()},
    f=>{f.input.actions.find(r=>r.adapter==="dungeon_encounter"&&r.soul_id===5)!.consent_model="jev"},
    f=>{f.input.observations.push(f.input.observations[0]!)},
    f=>{f.input.actions.push(f.input.actions[0]!)},
    f=>{f.input.origins.push(f.input.origins[0]!)},
    f=>{f.w.bootId=crypto.randomUUID()},
    f=>{f.input.observations=Array.from({length:1001},()=>f.input.observations[0]!)},
  ];
  for(const [index,mutate] of mutations.entries()){const f=fixture();mutate(f);
    expect(summarizeDungeonLifecycles(f.input,f.w).lifecycle_certified,`negative case ${index}`).toBe(false)}
});
test("bounded query contract validates scope first and does not mutate gameplay",async()=>{
  const f=fixture(),sqls:string[]=[];
  const db={query:async(sql:string,args:any[])=>{sqls.push(sql);expect(args).toEqual([f.w.bootId,f.w.cohort,f.w.fromMs,f.w.toMs]);
    return [sqls.length===1?f.input.origins:sqls.length===2?f.input.observations:f.input.actions,[]]}};
  expect((await inspectDungeonLifecycles(db as never,f.w)).lifecycle_certified).toBe(true);
  for(const sql of sqls){expect(sql).toContain("LIMIT 1001");expect(sql).not.toMatch(/\b(INSERT|DELETE|UPDATE)\b/)}
  await expect(inspectDungeonLifecycles(db as never,{...f.w,cohort:[1]})).rejects.toThrow();expect(sqls).toHaveLength(3);
});
