import {expect,test} from "bun:test";
import {DungeonProgressSchema} from "./dungeon-progress.ts";
import {validateDungeonRunEvent,validateStoredDungeonRunEvent} from "./dungeon-run-event.ts";
import {SoulLifeEventSchema,type SoulLifeEvent} from "./continuous-life.ts";
import {encodeDungeonPreparation} from "./dungeon-native-transport.ts";
import type {DungeonDispatchCommit} from "./dungeon-consent-store.ts";

export function dungeonProgressFixture(){
  const dispatch:DungeonDispatchCommit={dispatch_id:crypto.randomUUID(),boot_id:crypto.randomUUID(),
    native_execution_observed:false,run:{run_constraint:`dungeon_run:${crypto.randomUUID()}`,
      execution_available:false,team_id:0,bindings:[1,2,3,4,5].map((soul,i)=>({lease_id:crypto.randomUUID(),soul_id:soul,
        activity_id:crypto.randomUUID(),activity_version:1,character_guid:soul+100,actor_generation:7,
        native_generation:22+i,expires_at_ms:241000,native_role:i===0?"tank":i===1?"healer":"damage"}))}};
  const wire=encodeDungeonPreparation(dispatch,1000),own=wire.members[0]!;
  const prep:SoulLifeEvent=SoulLifeEventSchema.parse({event_id:crypto.randomUUID(),soul_id:1,actor_soul_id:1,actor_generation:7,
    source:{kind:"native",identity:"worldserver.quest",boot_id:wire.boot_id},dedupe_key:crypto.randomUUID(),
    kind:"dungeon.preparation.ended",occurred_at_ms:3000,observed_at_ms:3000,audience:"self",authority:"observed",payload_version:1,
    payload:{execution_lease_id:own.lease_id,activity_id:own.activity_id,activity_version:1,dungeon_id:6,
      reason:"formed_group_or_instance_observed",dungeon_preparation_receipt:{lease_id:own.lease_id,run_id:wire.run_id,
        dispatch_id:wire.dispatch_id,boot_id:wire.boot_id,character_guid:own.character_guid,native_generation:own.native_generation,
        expires_at_ms:241000,queued_at_ms:2000,observed_at_ms:3000,phase:"preparation_ended",
        reason:"formed_group_or_instance_observed",evidence_source:"native_dungeon_preparation",gameplay_completion_observed:false}}});
  const progress={run_id:wire.run_id,dispatch_id:wire.dispatch_id,boot_id:wire.boot_id,preparation_lease_id:own.lease_id,
    preparation_expires_at_ms:241000,queued_at_ms:2000,preparation_ended_at_ms:3000,observed_at_ms:4000,
    difficulty:0,required_mask:5,final_mask:4,completed_mask:0,
    encounters:[{encounter_id:1,encounter_index:0,credit_type:0,credit_entry:10,last_encounter_dungeon:0},
      {encounter_id:2,encounter_index:2,credit_type:0,credit_entry:20,last_encounter_dungeon:6}],
    evidence_source:"native_loaded_encounter_catalog_and_mask",execution_available:false};
  const observation={character_guid:101,actor_generation:7,native_generation:22,dungeon_id:6,map_id:36,instance_id:44,
    group_guid:55,actor_phase_mask:1,member_character_guids:[101,102,103,104,105],native_role:"tank",alive:true,in_combat:false,
    encounter_authority_available:false,gameplay_completion_observed:false,evidence_source:"native_dungeon_instance_membership",run_progress:progress};
  const event=SoulLifeEventSchema.parse({...prep,event_id:crypto.randomUUID(),dedupe_key:crypto.randomUUID(),
    kind:"dungeon.run.progress",occurred_at_ms:4000,observed_at_ms:4000,
    payload:{dungeon_run_observation:observation,completion_scope:"own_native_catalog_observation",gameplay_certified:false,available_adapters:[]}});
  const row:Record<string,any>={...own,issued_ms:"1000",expiry_ms:"241000",mapped_guid:101,boot_id:wire.boot_id,
    claim_detail:{run_json:JSON.stringify(dispatch.run),native_outcome_observed:false},
    dispatch_detail:{run_json:JSON.stringify(dispatch.run),native_outcome_observed:false,dispatch_id:wire.dispatch_id,boot_id:wire.boot_id},
    preparation_event:prep};
  // Parse creates independent values: return the actual event references.
  const o=event.payload.dungeon_run_observation as typeof observation;
  return {dispatch,wire,row,event,observation:o,progress:o.run_progress};
}
test("native catalog validates exact masks, unique final credit, ordering and unsigned bit31",()=>{
  const p=dungeonProgressFixture().progress;
  expect(DungeonProgressSchema.parse(p).completed_mask).toBe(0);
  expect(DungeonProgressSchema.parse({...p,completed_mask:5}).completed_mask).toBe(5);
  expect(DungeonProgressSchema.parse({...p,required_mask:2**31,final_mask:2**31,completed_mask:2**31,
    encounters:[{...p.encounters[1]!,encounter_index:31}]}).required_mask).toBe(2**31);
  for(const change of [{required_mask:7},{final_mask:1},{completed_mask:2},{difficulty:1},{execution_available:true},
    {encounters:[]},{encounters:p.encounters.slice().reverse()},{encounters:[p.encounters[0],p.encounters[0]]},
    {encounters:p.encounters.map(e=>({...e,last_encounter_dungeon:6}))},
    {encounters:p.encounters.map(e=>({...e,last_encounter_dungeon:0}))},
    {encounters:[p.encounters[0],{...p.encounters[1],credit_type:2}]},
    {preparation_ended_at_ms:241000},{queued_at_ms:3001},{observed_at_ms:2999},{bosses_complete:true}])
    expect(DungeonProgressSchema.safeParse({...p,...change}).success).toBe(false);
});
test("own progress binds the original immutable preparation without reviving expired authority",()=>{
  const f=dungeonProgressFixture();
  expect(validateDungeonRunEvent(f.event,f.row).wire.run_id).toBe(f.wire.run_id);
  f.progress.completed_mask=5;f.progress.observed_at_ms=500000;f.event.occurred_at_ms=500000;
  f.event.observed_at_ms=510000;f.event.kind="dungeon.run.completed";
  expect(validateDungeonRunEvent(f.event,f.row).progress.completed_mask).toBe(5);
  expect(()=>encodeDungeonPreparation(f.dispatch,500000)).toThrow();
});
test("foreign scope, peer evidence, fabricated preparation, mask-only and old boot cannot bind",()=>{
  const mutations:Array<(f:ReturnType<typeof dungeonProgressFixture>)=>void>=[
    f=>{f.progress.run_id=crypto.randomUUID()},f=>{f.progress.dispatch_id=crypto.randomUUID()},
    f=>{f.progress.preparation_lease_id=crypto.randomUUID()},f=>{f.progress.boot_id=crypto.randomUUID()},
    f=>{f.progress.queued_at_ms=2500},f=>{f.observation.native_generation++},f=>{f.observation.actor_generation++},
    f=>{f.observation.member_character_guids[4]=106},f=>{f.observation.character_guid=102},
    f=>{f.event.actor_soul_id=2},f=>{f.event.audience="group"},f=>{f.event.authority="reported" as any},
    f=>{f.event.kind="dungeon.run.completed"},f=>{f.progress.completed_mask=5},
    f=>{f.event.payload.gameplay_certified=true},f=>{f.row.mapped_guid=102},
    f=>{f.row.preparation_event.kind="dungeon.preparation.failed"},
    f=>{f.row.claim_detail.native_outcome_observed=true},f=>{f.row.dispatch_detail.run_json="{}"},
    f=>{f.progress.observed_at_ms=86401001;f.event.occurred_at_ms=86401001;f.event.observed_at_ms=86401001},
  ];
  for(const mutate of mutations){const f=dungeonProgressFixture();mutate(f);expect(()=>validateDungeonRunEvent(f.event,f.row)).toThrow()}
});
test("stored provenance validation performs no mutation or lease renewal",async()=>{
  const f=dungeonProgressFixture(),sqls:string[]=[];
  const db={execute:async(sql:string,args:any[])=>{sqls.push(sql);expect(args).toEqual([f.progress.preparation_lease_id]);return [[f.row],[]]}};
  await validateStoredDungeonRunEvent(db as never,f.event);
  expect(sqls).toHaveLength(1);expect(sqls[0]).toContain("FOR SHARE");
  expect(sqls[0]).not.toMatch(/\b(INSERT|UPDATE|DELETE)\b/);
});
