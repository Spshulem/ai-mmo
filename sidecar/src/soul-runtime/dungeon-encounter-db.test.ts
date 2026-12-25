import "../test-env.ts";
import {buildDungeonLootOffers,dungeonLootConstraints} from "./dungeon-loot-consent.ts";
import {claimDungeonLoot,authorizeDungeonLootDispatch,consumeDungeonLootOwner,currentDungeonLoot,currentDungeonLootNative,listDungeonLootCandidates} from "./dungeon-loot-store.ts";
import {encodeDungeonLoot} from "./dungeon-loot-transport.ts";
import {hydrateDungeonLootOffer} from "./dungeon-loot-offer.ts";
import { beforeAll, afterAll, describe, expect, test } from "bun:test";
import mysql, { type Pool } from "mysql2/promise";
import { ContinuousLifeStore } from "./continuous-life-store.ts";
import { SoulLifeEventSchema, SoulLifeDecisionSchema, lifeDigest } from "./continuous-life.ts";
import { DungeonEncounterOfferSchema, dungeonEncounterConstraints } from "./dungeon-encounter-consent.ts";
import { claimDungeonEncounter, commitDungeonEncounterDispatch,dispatchDungeonEncounterFromNative,
  listDungeonEncounterCandidates } from "./dungeon-encounter-store.ts";
import { encodeDungeonEncounter } from "./dungeon-encounter-transport.ts";
import { consumeDungeonEncounterOwner,currentDungeonEncounter,listPendingDungeonEncounterDispatches,
  authorizeDungeonEncounterMeleeAction,authorizeDungeonEncounterApproachAction,authorizeDungeonEncounterCastAction } from "./dungeon-encounter-current.ts";
import { createContinuousLifeRoute } from "./continuous-life-route.ts";
import { ingestDungeonEncounterObservationBatch } from "./dungeon-encounter-observation-batch.ts";
import { hydrateDungeonEncounterOffer } from "./dungeon-encounter-offer.ts";

describe.skipIf(process.env.DUNGEON_CONSENT_DB_TEST!=="1")("encounter exact-five real MySQL authority",()=>{
  const schema=`ai_mmo_encounter_test_${crypto.randomUUID().replaceAll("-","")}`,boot=crypto.randomUUID();
  const cohort=new Set(Array.from({length:100},(_,i)=>i+1));
  let admin:Pool,db:Pool,fixture:Pool,created=false,nextSoul=0;
  beforeAll(async()=>{
    const config={host:process.env.MYSQL_HOST??"127.0.0.1",port:Number(process.env.MYSQL_PORT??3306),
      user:process.env.MYSQL_USER??"root",password:process.env.MYSQL_PASSWORD,connectionLimit:8,multipleStatements:true};
    admin=mysql.createPool(config);await admin.query(`CREATE DATABASE \`${schema}\``);created=true;
    db=mysql.createPool({...config,database:schema});
    for(const table of ["soul","soul_player_profile","soul_playerbot","soul_goal","soul_commitment",
      "soul_commitment_participant","soul_native_runtime","soul_native_actor_session","soul_duel_commitment","memory","soul_activity_event"])
      await db.query(`CREATE TABLE \`${table}\` LIKE ai_mmo.\`${table}\``);
    for(const name of ["040_continuous_soul_lives.sql","041_continuous_soul_execution_leases.sql","042_continuous_soul_runtime_indexes.sql"])
      await db.query((await Bun.file(new URL(`../../../sql/ai_mmo/${name}`,import.meta.url)).text()).replace("USE ai_mmo;",`USE \`${schema}\`;`));
    await db.query("CREATE TABLE encounter_fixture_characters(guid BIGINT PRIMARY KEY,online TINYINT NOT NULL)");
    await db.query("INSERT INTO soul_native_runtime(singleton,boot_id,started_ms) VALUES(1,?,?)",[boot,Date.now()]);
    fixture=new Proxy(db,{get(target,key){
      if(key==="query")return(sql:string,args:any[])=>target.query(sql.replaceAll("acore_characters.characters","encounter_fixture_characters"),args);
      if(key==="getConnection")return async()=>{
        const c=await target.getConnection();return new Proxy(c,{get(connection,k){
          if(k==="execute")return(sql:string,args:any[])=>connection.execute(sql.replaceAll("acore_characters.characters","encounter_fixture_characters"),args);
          if(k==="query")return(sql:string,args:any[])=>connection.query(sql.replaceAll("acore_characters.characters","encounter_fixture_characters"),args);
          const value=Reflect.get(connection,k);return typeof value==="function"?value.bind(connection):value;
        }});
      };
      const value=Reflect.get(target,key);return typeof value==="function"?value.bind(target):value;
    }}) as Pool;
  },30000);
  afterAll(async()=>{
    if(db)await db.end();if(admin){if(created&&/^ai_mmo_encounter_test_[a-f0-9]{32}$/.test(schema))
      await admin.query(`DROP DATABASE \`${schema}\``);await admin.end();}
  },30000);
  async function approved(createApprovals=true){
    const souls=Array.from({length:5},(_,i)=>createApprovals?++nextSoul:1001+i),bodies=souls.map(n=>n+100),now=Date.now();
    const store=new ContinuousLifeStore(fixture);
    const observations=souls.map((soul,i)=>({instance:{character_guid:bodies[i],actor_generation:7,
      native_generation:22+i,dungeon_id:6,map_id:36,instance_id:44,group_guid:55,actor_phase_mask:1,
      member_character_guids:bodies,native_role:["tank","healer","damage","damage","damage"][i],
      alive:true,in_combat:false,encounter_authority_available:false,gameplay_completion_observed:false,
      evidence_source:"native_dungeon_instance_membership"},target:{guid:"f130000284000064",entry:644,
      phase_mask:1,distance_yards:12,alive:true,hostile:true,attackable:true,evidence_source:"native_dungeon_hostile_creature"}}));
    const offer=DungeonEncounterOfferSchema.parse({encounter_id:crypto.randomUUID(),boot_id:boot,
      window_start_ms:now-1,expires_at_ms:now+119999,members:souls.map((soul_id,i)=>({soul_id,observation:observations[i]})),
      execution_available:false,evidence_source:"persisted_native_encounter_roster"});
    const events:ReturnType<typeof SoulLifeEventSchema.parse>[]=[],decisions:ReturnType<typeof SoulLifeDecisionSchema.parse>[]=[];
    for(let i=0;i<5;i++){
      const soul=souls[i]!;
      await db.query(`INSERT INTO soul(id,creature_guid,creature_entry,name,persona_json,faction,spawn_zone)
        VALUES(?,?,1,'EncounterFixture','{}','alliance','fixture')`,[soul,soul]);
      await db.query("INSERT INTO soul_playerbot(soul_id,character_guid,account_id,race,class,level) VALUES(?,?,1,1,1,20)",[soul,bodies[i]]);
      await db.query("INSERT INTO encounter_fixture_characters VALUES(?,1)",[bodies[i]]);
      const event=SoulLifeEventSchema.parse({event_id:crypto.randomUUID(),soul_id:soul,
        source:{kind:"native",identity:"worldserver.quest",boot_id:boot},dedupe_key:crypto.randomUUID(),
        kind:"quest.snapshot",actor_soul_id:soul,actor_generation:7,occurred_at_ms:Date.now(),observed_at_ms:Date.now(),
        audience:"self",authority:"observed",payload_version:1,payload:{dungeon_encounter_observation:observations[i],
          dungeon_encounter_offer:offer,available_adapters:["dungeon_encounter"]}});
      const decision=SoulLifeDecisionSchema.parse({decision_id:crypto.randomUUID(),disposition:"commit",
        motivation:{change:"revise",state:{aspirations:[],concerns:[],preferences:[],uncertainties:[],summary:"My independent encounter choice."},evidence:[event.event_id]},
        relationships:[],speech:null,activity:{activity_id:crypto.randomUUID(),adapter:"dungeon_encounter",purpose:"One exact creature only",
          scope:{objective:"Native target only",target_ids:[644],participant_soul_ids:souls.filter(n=>n!==soul),
            item_id:null,quantity:null,max_price_copper:null,constraints:dungeonEncounterConstraints(offer)},review_after_ms:5000,expires_after_ms:60000},
        attention:{routine_event_kinds:[],review_after_ms:5000},rationale:"Own independent consent",evidence:[event.event_id]});
      if(createApprovals) {
        await store.ingest(event);const claim=await store.claim("encounter-fixture",soul);
        expect((await store.commit(claim!,decision,{model:"gpt-5.6-luna"})).committed).toBe(true);
      }
      events.push(event);decisions.push(decision);
    }
    return {events,decisions,store,input:{boot_id:boot,fresh_event_ids:events.map(e=>e.event_id)},offer};
  }
  async function states(f:Awaited<ReturnType<typeof approved>>){
    const [rows]=await db.query<any[]>("SELECT state FROM soul_activity_execution_lease WHERE activity_id IN (?) ORDER BY soul_id",
      [f.decisions.map(d=>d.activity!.activity_id)]);return rows.map(r=>r.state);
  }
  function brokenAt(eventType:string){let n=0;return new Proxy(fixture,{get(target,key){
    if(key==="getConnection")return async()=>{const c=await target.getConnection();return new Proxy(c,{get(connection,k){
      if(k==="execute")return(sql:string,args:any[])=>{
        if(sql.includes("INSERT INTO soul_activity_event")&&args[1]===eventType&&++n===5)throw new Error("synthetic fifth marker failure");
        return connection.execute(sql,args);
      };const value=Reflect.get(connection,k);return typeof value==="function"?value.bind(connection):value;
    }});};const value=Reflect.get(target,key);return typeof value==="function"?value.bind(target):value;
  }}) as Pool;}
  async function terminalFixture(withLoot=false){
    const f=await approved();
    // Run last: these extra fixture rows must not change earlier zero-marker
    // assertions. This independent fixture still uses exactly 100 soul IDs.
    const cohort=new Set(Array.from({length:100},(_,i)=>f.events[0]!.soul_id+i));
    const run=await claimDungeonEncounter(fixture,f.input,cohort);
    const dispatch=await commitDungeonEncounterDispatch(fixture,f.input,cohort,run.encounter_id);
    const encoded=encodeDungeonEncounter(dispatch),input={boot_id:boot,encounter_id:run.encounter_id,
      dispatch_id:encoded.dispatch_id,lease_ids:run.bindings.map(b=>b.lease_id)};
    for(const m of encoded.members)await consumeDungeonEncounterOwner(fixture,{...input,owner_soul_id:m.soul_id,
      owner_lease_id:m.lease_id,wire:m.wire},cohort);
    const own=encoded.members[0]!,b=run.bindings.find(b=>b.lease_id===own.lease_id)!,action=crypto.randomUUID();
    await authorizeDungeonEncounterMeleeAction(fixture,{...input,owner_soul_id:own.soul_id,
      owner_lease_id:own.lease_id,wire:own.wire,action_id:action},cohort);
    const now=Date.now(),terminal=SoulLifeEventSchema.parse({event_id:crypto.randomUUID(),soul_id:own.soul_id,
      source:{kind:"native",identity:"worldserver.quest",boot_id:boot},dedupe_key:crypto.randomUUID(),
      kind:"dungeon.encounter.ended",actor_soul_id:own.soul_id,actor_generation:7,occurred_at_ms:now,
      observed_at_ms:now,audience:"self",authority:"observed",payload_version:1,
      payload:{execution_lease_id:own.lease_id,reason:"native_exact_target_defeated",dungeon_encounter_receipt:{
        lease_id:own.lease_id,encounter_id:run.encounter_id,dispatch_id:encoded.dispatch_id,boot_id:boot,
        character_guid:own.character_guid,native_generation:b.observation.instance.native_generation,actor_generation:7,
        expires_at_ms:run.expires_at_ms,observed_at_ms:now,phase:"encounter_ended",reason:"native_exact_target_defeated",
        evidence_source:"native_encounter_owner_bridge",gameplay_completion_observed:false,
        defeat:{action_id:action,spell_id:0,target_guid:b.observation.target.guid,target_entry:b.observation.target.entry,
          observed_at_ms:now,evidence_source:"native_unit_kill_action"}}}});
    if(withLoot){
      (terminal.payload.dungeon_encounter_receipt as any).loot_observation={evidence_source:"native_attributed_corpse_loot",
        defeat_action_id:action,target_guid:b.observation.target.guid,target_entry:b.observation.target.entry,
        observed_at_ms:now,map_id:36,instance_id:44,group_guid:55,phase_mask:1,target_phase_mask:1,
        loot_method:3,distance_yards:4,native_loot_allowed:true,copper_available:0,actor_in_combat:false,
        execution_available:false,custody_observed:false,inventory_capacity_verified:false,
        items:[{slot:0,item_id:118,count:2,blocked_by_native_distribution:false}]};
      terminal.payload.dungeon_loot_offer=buildDungeonLootOffers({event:terminal,characterGuid:own.character_guid,
        nativeGeneration:b.observation.instance.native_generation,bootId:boot,cohort,nowMs:now})[0]!;
      terminal.payload.available_adapters=["dungeon_loot"];
    }
    const bad=structuredClone(terminal);(bad.payload.dungeon_encounter_receipt as any).defeat.action_id=crypto.randomUUID();
    if(withLoot)(bad.payload.dungeon_encounter_receipt as any).loot_observation.defeat_action_id=(bad.payload.dungeon_encounter_receipt as any).defeat.action_id;
    await expect(f.store.ingest(bad)).rejects.toThrow("dungeon_encounter_terminal_action_mismatch");
    expect(await states(f)).toEqual(Array(5).fill("acknowledged"));
    const broken=new Proxy(fixture,{get(target,key){if(key==="getConnection")return async()=>{
      const c=await target.getConnection();return new Proxy(c,{get(connection,k){
        if(k==="execute")return(sql:string,args:any[])=>{if(sql.includes("INSERT INTO soul_event_inbox"))
          throw new Error("terminal_fixture_inbox_failure");return connection.execute(sql,args);};
        const value=Reflect.get(connection,k);return typeof value==="function"?value.bind(connection):value;
      }});};const value=Reflect.get(target,key);return typeof value==="function"?value.bind(target):value;}}) as Pool;
    await expect(new ContinuousLifeStore(broken).ingest(terminal)).rejects.toThrow("terminal_fixture_inbox_failure");
    expect(await states(f)).toEqual(Array(5).fill("acknowledged"));
    expect((await f.store.ingest(terminal)).duplicate).toBe(false);
    expect((await f.store.ingest(terminal)).duplicate).toBe(true);
    expect(await states(f)).toEqual(["failed","acknowledged","acknowledged","acknowledged","acknowledged"]);
    const [[plan]]=await db.query<any[]>("SELECT state,terminal_event_id FROM soul_activity_plan WHERE activity_id=?",[b.activity_id]);
    expect(plan).toMatchObject({state:"suspended",terminal_event_id:terminal.event_id});
    const claim=await f.store.claim("encounter-terminal-fixture",own.soul_id);
    expect(claim?.event.event_id).toBe(terminal.event_id);
    expect(claim?.event.payload.dungeon_encounter_receipt).toMatchObject({gameplay_completion_observed:false});
    const again={...terminal,event_id:crypto.randomUUID(),dedupe_key:crypto.randomUUID()};
    await expect(f.store.ingest(again)).rejects.toThrow("dungeon_encounter_terminal_conflict");
    return {f,own,b,terminal,claim:claim!,cohort};
  }
  test("first coordinated observations deliver five independent inboxes atomically, never approvals or leases",async()=>{
    const f=await approved(false);
    const batchCohort=new Set(Array.from({length:100},(_,i)=>1001+i));
    const now=Math.floor(Date.now()/120000)*120000+20000;
    const events=f.events.map(e=>{const id=crypto.randomUUID(),o=e.payload.dungeon_encounter_observation as any;
      return {...e,event_id:id,dedupe_key:`encounter-observation:${id}`,occurred_at_ms:now,observed_at_ms:now,
        payload:{dungeon_encounter_observation:o,recovery:{map_id:36,instance_id:44,generation:7,
          native_generation:o.instance.native_generation,home_map_id:0,in_dungeon:true,grouped:true,can_return_home:false,at_home:false}}};});
    const hydrate=async(c:any,e:any,all:any)=>{const offer=await hydrateDungeonEncounterOffer(c,e,
      e.payload.dungeon_encounter_observation.instance.character_guid,batchCohort,true,now,all);
      return {...e,payload:{...e.payload,dungeon_encounter_offer:offer,available_adapters:offer?["dungeon_encounter"]:[]}};};
    let inserts=0;
    const broken=new Proxy(fixture,{get(target,key){if(key==="getConnection")return async()=>{
      const c=await target.getConnection();return new Proxy(c,{get(connection,k){if(k==="execute")return(sql:string,args:any[])=>{
        if(sql.includes("INSERT INTO soul_event_inbox")&&++inserts===5)throw new Error("synthetic fifth inbox failure");
        return connection.execute(sql,args);};const value=Reflect.get(connection,k);return typeof value==="function"?value.bind(connection):value;}});
    };const value=Reflect.get(target,key);return typeof value==="function"?value.bind(target):value;}}) as Pool;
    const input={boot_id:boot,events:events.slice().reverse()};
    await expect(ingestDungeonEncounterObservationBatch(broken,input,batchCohort,true,hydrate,now)).rejects.toThrow("synthetic fifth inbox failure");
    const [before]=await db.query<any[]>("SELECT COUNT(*) n FROM soul_life_event WHERE event_id IN (?)",[events.map(e=>e.event_id)]);
    expect(Number(before[0].n)).toBe(0);
    const result=await ingestDungeonEncounterObservationBatch(fixture,input,batchCohort,true,hydrate,now);
    expect(result.execution_available).toBe(false);expect(result.observations).toHaveLength(5);
    const [inbox]=await db.query<any[]>("SELECT soul_id,state FROM soul_event_inbox WHERE event_id IN (?) ORDER BY soul_id",[events.map(e=>e.event_id)]);
    expect(inbox.map(r=>Number(r.soul_id))).toEqual(events.map(e=>e.soul_id));expect(inbox).toHaveLength(5);
    const [plans]=await db.query<any[]>("SELECT activity_id FROM soul_activity_plan WHERE soul_id IN (?)",[events.map(e=>e.soul_id)]);
    expect(plans).toHaveLength(0);
    const [leases]=await db.query<any[]>("SELECT lease_id FROM soul_activity_execution_lease WHERE soul_id IN (?)",[events.map(e=>e.soul_id)]);
    expect(leases).toHaveLength(0);
  });
  test("reversed concurrent claims share immutable leases; dispatch is exact and one-shot",async()=>{
    const f=await approved();const [a,b]=await Promise.all([claimDungeonEncounter(fixture,f.input,cohort),
      claimDungeonEncounter(fixture,{...f.input,fresh_event_ids:[...f.input.fresh_event_ids].reverse()},cohort)]);
    expect(a).toEqual(b);expect(a.execution_available).toBe(false);expect(await states(f)).toEqual(Array(5).fill("issued"));
    await expect(commitDungeonEncounterDispatch(fixture,f.input,cohort,crypto.randomUUID())).rejects.toThrow();
    expect(await states(f)).toEqual(Array(5).fill("issued"));
    const committed=await commitDungeonEncounterDispatch(fixture,f.input,cohort,a.encounter_id);
    expect(committed.run).toEqual(a);expect(committed.dispatch_id).toBeString();expect(committed.native_execution_observed).toBe(false);
    const encoded=encodeDungeonEncounter(committed);
    expect(encoded.members.map(m=>m.lease_id)).toEqual(a.bindings.map(b=>b.lease_id));
    expect(encoded.members.every(m=>m.wire.split("|")[12]==="f130000284000064")).toBe(true);
    expect(await states(f)).toEqual(Array(5).fill("acknowledged"));
    await expect(commitDungeonEncounterDispatch(fixture,f.input,cohort,a.encounter_id)).rejects.toThrow();
    await expect(claimDungeonEncounter(fixture,f.input,cohort)).rejects.toThrow();
  });
  test("fifth claim/dispatch marker failures roll back all leases and acknowledgments",async()=>{
    const f=await approved();await expect(claimDungeonEncounter(brokenAt("dungeon.encounter.claimed"),f.input,cohort)).rejects.toThrow();
    expect(await states(f)).toEqual([]);
    const [plans]=await db.query<any[]>("SELECT state FROM soul_activity_plan WHERE activity_id IN (?)",[f.decisions.map(d=>d.activity!.activity_id)]);
    expect(plans.every(p=>p.state==="approved")).toBe(true);
    const run=await claimDungeonEncounter(fixture,f.input,cohort);
    await expect(commitDungeonEncounterDispatch(brokenAt("dungeon.encounter.dispatch_committed"),f.input,cohort,run.encounter_id)).rejects.toThrow();
    expect(await states(f)).toEqual(Array(5).fill("issued"));
    const [[markers]]=await db.query<any[]>(`SELECT COUNT(*) n FROM soul_activity_event WHERE event_type='dungeon.encounter.dispatch_committed'
      AND soul_id IN (?)`,[f.events.map(e=>e.soul_id)]);expect(Number(markers.n)).toBe(0);
    expect((await commitDungeonEncounterDispatch(fixture,f.input,cohort,run.encounter_id)).dispatch_id).toBeString();
  });
  test("JEV, missing owners, offline/remapped bodies, result corruption and cancelled plans deny atomically",async()=>{
    for(const change of ["jev","missing","offline","remapped","hash","cancelled","scope"]){
      const f=await approved(),d=f.decisions[4]!,e=f.events[4]!;
      if(change==="jev")await db.query("UPDATE soul_life_decision SET model='jev' WHERE decision_id=?",[d.decision_id]);
      if(change==="offline")await db.query("UPDATE encounter_fixture_characters SET online=0 WHERE guid=?",[e.soul_id+100]);
      if(change==="remapped")await db.query("UPDATE soul_playerbot SET character_guid=9999 WHERE soul_id=?",[e.soul_id]);
      if(change==="hash")await db.query("UPDATE soul_life_decision SET result_hash=REPEAT('0',64) WHERE decision_id=?",[d.decision_id]);
      if(change==="cancelled")await db.query("UPDATE soul_activity_plan SET state='cancelled' WHERE activity_id=?",[d.activity!.activity_id]);
      if(change==="scope")await db.query("UPDATE soul_activity_plan SET scope_json='{}' WHERE activity_id=?",[d.activity!.activity_id]);
      const input=change==="missing"?{...f.input,fresh_event_ids:[...f.input.fresh_event_ids.slice(0,4),crypto.randomUUID()]}:f.input;
      await expect(claimDungeonEncounter(fixture,input,cohort)).rejects.toThrow();expect(await states(f)).toEqual([]);
    }
  });
  test("newer distance-only reads preserve immutable claim; target/generation/malformed reads deny dispatch",async()=>{
    for(const change of ["distance","target","generation","missing"]){
      const f=await approved(),run=await claimDungeonEncounter(fixture,f.input,cohort),prior=f.events[4]!;
      const e=structuredClone(prior);e.event_id=crypto.randomUUID();e.dedupe_key=crypto.randomUUID();
      e.occurred_at_ms=Math.max(Date.now(),prior.occurred_at_ms+1);e.observed_at_ms=e.occurred_at_ms;
      const observation=e.payload.dungeon_encounter_observation as any;
      if(change==="distance")observation.target.distance_yards+=1;
      if(change==="target")observation.target.guid="f130000284000065";
      if(change==="generation")observation.instance.native_generation++;
      if(change==="missing")e.payload={};
      await f.store.ingest(e);
      if(change==="distance")expect(await claimDungeonEncounter(fixture,f.input,cohort)).toEqual(run);
      else await expect(commitDungeonEncounterDispatch(fixture,f.input,cohort,run.encounter_id)).rejects.toThrow();
      expect(await states(f)).toEqual(Array(5).fill("issued"));
    }
  });
  test("cancellation after claim, terminal lease, stale read, expiry and restart cannot dispatch or renew",async()=>{
    for(const change of ["cancelled","terminal","stale","expired","restart"]){
      const f=await approved(),run=await claimDungeonEncounter(fixture,f.input,cohort);
      if(change==="cancelled")await db.query("UPDATE soul_activity_plan SET state='cancelled' WHERE activity_id=?",[run.bindings[4]!.activity_id]);
      if(change==="terminal")await db.query("UPDATE soul_activity_execution_lease SET state='failed' WHERE lease_id=?",[run.bindings[4]!.lease_id]);
      if(change==="stale")await db.query("UPDATE soul_life_event SET occurred_at_ms=occurred_at_ms-10000 WHERE event_id=?",[f.events[4]!.event_id]);
      if(change==="expired")await db.query("UPDATE soul_activity_execution_lease SET expires_at=TIMESTAMPADD(SECOND,-1,NOW(3)) WHERE lease_id=?",[run.bindings[4]!.lease_id]);
      if(change==="restart")await db.query("UPDATE soul_native_runtime SET boot_id=? WHERE singleton=1",[crypto.randomUUID()]);
      try{
        await expect(commitDungeonEncounterDispatch(fixture,f.input,cohort,run.encounter_id)).rejects.toThrow();
        await expect(claimDungeonEncounter(fixture,f.input,cohort)).rejects.toThrow();
      }finally{if(change==="restart")await db.query("UPDATE soul_native_runtime SET boot_id=? WHERE singleton=1",[boot]);}
    }
  });
  test("fixed cohort and outstanding other-version leases cannot mint partial authority",async()=>{
    const f=await approved();
    await expect(claimDungeonEncounter(fixture,f.input,new Set([...cohort].slice(1)))).rejects.toThrow();
    await expect(claimDungeonEncounter(fixture,f.input,new Set([...cohort].filter(n=>n!==f.events[4]!.soul_id).concat(101)))).rejects.toThrow();
    const d=f.decisions[4]!,e=f.events[4]!;
    await db.query(`INSERT INTO soul_activity_execution_lease(lease_id,activity_id,activity_version,decision_id,
      soul_id,adapter,target_id,boot_id,character_guid,actor_generation,state,expires_at)
      VALUES(?,?,2,?,?,'dungeon_encounter',644,?,?,7,'issued',TIMESTAMPADD(SECOND,60,NOW(3)))`,
    [crypto.randomUUID(),d.activity!.activity_id,d.decision_id,e.soul_id,boot,e.soul_id+100]);
    await expect(claimDungeonEncounter(fixture,f.input,cohort)).rejects.toThrow();
    expect(await states(f)).toEqual(["issued"]);
  });
  test("durable five-owner consumes are concurrent one-shot, current across service recreation, and revocable",async()=>{
    const keys=["AI_MMO_SOUL_DUNGEON_ENABLED","SOUL_JEV_MODE","SOUL_JEV_COHORT"],old=keys.map(k=>process.env[k]);
    process.env.AI_MMO_SOUL_DUNGEON_ENABLED="1";process.env.SOUL_JEV_MODE="hybrid";process.env.SOUL_JEV_COHORT=[...cohort].join(",");
    const app=createContinuousLifeRoute(()=>fixture);
    const post=(name:string,input:unknown)=>app.request(`/dungeon-encounters/${name}`,{method:"POST",
      headers:{"Content-Type":"application/json"},body:JSON.stringify(input)});
    try{
    const f=await approved();
    const candidates=await listDungeonEncounterCandidates(fixture,boot,cohort);
    expect(candidates.find(c=>c.encounter_id===f.offer.encounter_id)?.members).toEqual(f.offer.members);
    expect(await listDungeonEncounterCandidates(fixture,crypto.randomUUID(),cohort)).toEqual([]);
    expect(await listDungeonEncounterCandidates(fixture,boot,new Set([...cohort].slice(1)))).toEqual([]);
    const nativeInput={boot_id:boot,encounter_id:f.offer.encounter_id,events:f.events.map(e=>{
      const now=Date.now(),event_id=crypto.randomUUID();return {...e,event_id,dedupe_key:`encounter-readiness:${event_id}`,
        occurred_at_ms:now,observed_at_ms:now,payload:{dungeon_encounter_observation:structuredClone(e.payload.dungeon_encounter_observation)}};
    })};
    for(const change of ["target","generation","stale","extra","encounter"]){
      const bad=structuredClone(nativeInput),e=bad.events[4]!,o=e.payload.dungeon_encounter_observation as any;
      if(change==="target")o.target.guid="f130000284000065";
      if(change==="generation")o.instance.native_generation++;
      if(change==="stale"){e.occurred_at_ms-=10000;e.observed_at_ms-=10000;}
      if(change==="extra")Object.assign(e.payload,{consent:true});
      if(change==="encounter")bad.encounter_id=crypto.randomUUID();
      expect((await post("native-dispatch",bad)).status).toBe(409);expect(await states(f)).toEqual([]);
    }
    await expect(dispatchDungeonEncounterFromNative(brokenAt("dungeon.encounter.claimed"),nativeInput,cohort)).rejects.toThrow();
    const [[persisted]]=await db.query<any[]>("SELECT COUNT(*) n FROM soul_life_event WHERE event_id IN (?)",[nativeInput.events.map(e=>e.event_id)]);
    expect(Number(persisted.n)).toBe(0);expect(await states(f)).toEqual([]);
    const dispatched=await post("native-dispatch",nativeInput);
    expect(dispatched.status).toBe(200);const encoded=await dispatched.json() as ReturnType<typeof encodeDungeonEncounter>;
    const [[marker]]=await db.query<any[]>("SELECT detail_json FROM soul_activity_event WHERE event_type='dungeon.encounter.claimed' AND soul_id=?",[f.events[0]!.soul_id]);
    const detail=typeof marker.detail_json==="string"?JSON.parse(marker.detail_json):marker.detail_json;
    const run=JSON.parse(detail.run_json) as Awaited<ReturnType<typeof claimDungeonEncounter>>;
    const input={boot_id:boot,encounter_id:run.encounter_id,dispatch_id:encoded.dispatch_id,lease_ids:run.bindings.map(b=>b.lease_id)};
    expect((await post("native-dispatch",nativeInput)).status).toBe(409);
    expect((await listDungeonEncounterCandidates(fixture,boot,cohort)).some(c=>c.encounter_id===run.encounter_id)).toBe(false);
    const [[observations]]=await db.query<any[]>("SELECT COUNT(*) n FROM soul_life_event WHERE event_id IN (?)",[nativeInput.events.map(e=>e.event_id)]);
    const [[inbox]]=await db.query<any[]>("SELECT COUNT(*) n FROM soul_event_inbox WHERE event_id IN (?)",[nativeInput.events.map(e=>e.event_id)]);
    expect(Number(observations.n)).toBe(5);expect(Number(inbox.n)).toBe(0);
    expect((await post("dispatch",{...f.input,encounter_id:run.encounter_id})).status).toBe(409);
    const owner=encoded.members[0]!;
    const own={...input,owner_soul_id:owner.soul_id,owner_lease_id:owner.lease_id,wire:owner.wire};
    expect(await currentDungeonEncounter(fixture,input,cohort)).toBe(false);
    await expect(authorizeDungeonEncounterMeleeAction(fixture,{...own,action_id:crypto.randomUUID()},cohort)).rejects.toThrow();
    for(const patch of [{dispatch_id:crypto.randomUUID()},{encounter_id:crypto.randomUUID()},{boot_id:crypto.randomUUID()},
      {owner_soul_id:101},{owner_lease_id:encoded.members[1]!.lease_id},{wire:encoded.members[1]!.wire},
      {wire:owner.wire.replace("f130000284000064","f130000284000065")},
      {lease_ids:[...input.lease_ids.slice(0,4),crypto.randomUUID()]}])
      await expect(consumeDungeonEncounterOwner(fixture,{...own,...patch},cohort)).rejects.toThrow();
    await expect(consumeDungeonEncounterOwner(fixture,own,new Set([...cohort].slice(1)))).rejects.toThrow();
    const broken=new Proxy(fixture,{get(target,key){if(key==="getConnection")return async()=>{
      const c=await target.getConnection();return new Proxy(c,{get(connection,k){
        if(k==="execute")return(sql:string,args:any[])=>{if(sql.includes("INSERT INTO soul_activity_event")&&args[1]==="dungeon.encounter.owner_consumed")
          throw new Error("synthetic consume marker failure");return connection.execute(sql,args);};
        const value=Reflect.get(connection,k);return typeof value==="function"?value.bind(connection):value;}});};
      const value=Reflect.get(target,key);return typeof value==="function"?value.bind(target):value;}}) as Pool;
    await expect(consumeDungeonEncounterOwner(broken,own,cohort)).rejects.toThrow();
    const [[before]]=await db.query<any[]>("SELECT COUNT(*) n FROM soul_activity_event WHERE event_type='dungeon.encounter.owner_consumed'");
    expect(Number(before.n)).toBe(0);
    const pickups=await listPendingDungeonEncounterDispatches(fixture,boot,cohort);
    expect(pickups.find(t=>t.dispatch_id===encoded.dispatch_id)).toEqual(encoded);
    expect(await listPendingDungeonEncounterDispatches(fixture,crypto.randomUUID(),cohort)).toEqual([]);
    expect(await listPendingDungeonEncounterDispatches(fixture,boot,new Set([...cohort].slice(1)))).toEqual([]);
    const race=await Promise.allSettled([consumeDungeonEncounterOwner(fixture,own,cohort),
      consumeDungeonEncounterOwner(fixture,{...own,lease_ids:[...own.lease_ids].reverse()},cohort)]);
    expect(race.filter(r=>r.status==="fulfilled")).toHaveLength(1);
    expect(race.filter(r=>r.status==="rejected")).toHaveLength(1);
    expect((await listPendingDungeonEncounterDispatches(fixture,boot,cohort)).some(t=>t.dispatch_id===encoded.dispatch_id)).toBe(false);
    for(const member of encoded.members.slice(1)){
      expect(await currentDungeonEncounter(fixture,input,cohort)).toBe(false);
      const consumed=await post("consume",{...input,owner_soul_id:member.soul_id,owner_lease_id:member.lease_id,wire:member.wire});
      expect(consumed.status).toBe(200);expect(await consumed.json()).toEqual({consumed:true,native_execution_observed:false});
    }
    expect(await currentDungeonEncounter(fixture,{...input,lease_ids:[...input.lease_ids].reverse()},cohort)).toBe(true);
    // Stateless route/service recreation cannot reset the durable database marker.
    await expect(consumeDungeonEncounterOwner(fixture,own,cohort)).rejects.toThrow();
    expect((await post("consume",own)).status).toBe(409);
    expect(await (await post("current",input)).json()).toMatchObject({current:true,native_execution_observed:false});
    const [[markers]]=await db.query<any[]>("SELECT COUNT(*) n FROM soul_activity_event WHERE event_type='dungeon.encounter.owner_consumed'");
    expect(Number(markers.n)).toBe(5);
    const actionInput={...own,action_id:crypto.randomUUID()};
    const actionRace=await Promise.allSettled([authorizeDungeonEncounterMeleeAction(fixture,actionInput,cohort),
      authorizeDungeonEncounterMeleeAction(fixture,{...actionInput,lease_ids:[...input.lease_ids].reverse()},cohort)]);
    expect(actionRace.filter(r=>r.status==="fulfilled")).toHaveLength(1);
    expect(actionRace.filter(r=>r.status==="rejected")).toHaveLength(1);
    const authorized=actionRace.find(r=>r.status==="fulfilled") as PromiseFulfilledResult<any>;
    expect(authorized.value.native_execution_observed).toBe(false);
    expect(authorized.value.expires_at_ms).toBeLessThanOrEqual(Date.now()+2000);
    expect(authorized.value.wire).toBe(owner.wire);
    await expect(authorizeDungeonEncounterMeleeAction(fixture,actionInput,cohort)).rejects.toThrow();
    const healer=encoded.members.find(m=>m.wire.split("|")[14]!.split(";").find(r=>r.split(":")[0]===String(m.character_guid))?.split(":")[3]==="4")!;
    await expect(authorizeDungeonEncounterMeleeAction(fixture,{...input,owner_soul_id:healer.soul_id,
      owner_lease_id:healer.lease_id,wire:healer.wire,action_id:crypto.randomUUID()},cohort)).rejects.toThrow();
    // Healer legitimately approaches but receives no melee permission. An
    // action ID cannot switch kind after an uncertain response/service restart.
    const approachInput={...input,owner_soul_id:healer.soul_id,owner_lease_id:healer.lease_id,
      wire:healer.wire,action_id:crypto.randomUUID()};
    const approachRace=await Promise.allSettled([authorizeDungeonEncounterApproachAction(fixture,approachInput,cohort),
      authorizeDungeonEncounterApproachAction(fixture,{...approachInput,lease_ids:[...input.lease_ids].reverse()},cohort)]);
    expect(approachRace.filter(r=>r.status==="fulfilled")).toHaveLength(1);
    expect(approachRace.filter(r=>r.status==="rejected")).toHaveLength(1);
    const approach=(approachRace.find(r=>r.status==="fulfilled") as PromiseFulfilledResult<any>).value;
    expect(approach.native_execution_observed).toBe(false);expect(approach.wire).toBe(healer.wire);
    expect(approach.expires_at_ms).toBeLessThanOrEqual(Date.now()+2000);
    await expect(authorizeDungeonEncounterApproachAction(fixture,actionInput,cohort)).rejects.toThrow();
    await expect(authorizeDungeonEncounterApproachAction(fixture,approachInput,cohort)).rejects.toThrow();
    const castInput={...approachInput,action_id:crypto.randomUUID(),spell_id:2050,
      recipient_guid:Number(owner.character_guid).toString(16).padStart(16,"0"),heal:true};
    const castRace=await Promise.allSettled([authorizeDungeonEncounterCastAction(fixture,castInput,cohort),
      authorizeDungeonEncounterCastAction(fixture,{...castInput,lease_ids:[...input.lease_ids].reverse()},cohort)]);
    expect(castRace.filter(r=>r.status==="fulfilled")).toHaveLength(1);expect(castRace.filter(r=>r.status==="rejected")).toHaveLength(1);
    const cast=(castRace.find(r=>r.status==="fulfilled") as PromiseFulfilledResult<any>).value;
    expect(cast).toMatchObject({spell_id:2050,recipient_guid:castInput.recipient_guid,heal:true,native_execution_observed:false});
    expect(cast.expires_at_ms).toBeLessThanOrEqual(Date.now()+8000);
    await expect(authorizeDungeonEncounterApproachAction(fixture,{...approachInput,action_id:castInput.action_id},cohort)).rejects.toThrow();
    for(const wrong of [{recipient_guid:"000000000000ffff"},{recipient_guid:owner.wire.split("|")[12]},
      {heal:false},{owner_soul_id:owner.soul_id,owner_lease_id:owner.lease_id,wire:owner.wire}]){
      await expect(authorizeDungeonEncounterCastAction(fixture,{...castInput,action_id:crypto.randomUUID(),...wrong},cohort)).rejects.toThrow();
    }
    const damage={...own,action_id:crypto.randomUUID(),spell_id:686,recipient_guid:owner.wire.split("|")[12],heal:false};
    expect(await authorizeDungeonEncounterCastAction(fixture,damage,cohort)).toMatchObject({spell_id:686,recipient_guid:damage.recipient_guid,heal:false,native_execution_observed:false});
    // Legitimate combat snapshots need not repeat idle-only target admission.
    const prior=f.events[4]!,combat=structuredClone(prior);
    combat.event_id=crypto.randomUUID();combat.dedupe_key=crypto.randomUUID();
    combat.occurred_at_ms=Date.now();combat.observed_at_ms=combat.occurred_at_ms;
    combat.payload={recovery:{map_id:36,instance_id:44,generation:7,native_generation:26,home_map_id:0,
      in_dungeon:true,grouped:true,can_return_home:false,at_home:false}};
    await f.store.ingest(combat);expect(await currentDungeonEncounter(fixture,input,cohort)).toBe(true);
    for(const change of ["cancelled","terminal","offline","scope","model","expiry","epoch","missing","restart"]){
      const b=run.bindings[4]!;
      if(change==="cancelled")await db.query("UPDATE soul_activity_plan SET state='cancelled' WHERE activity_id=?",[b.activity_id]);
      if(change==="terminal")await db.query("UPDATE soul_activity_execution_lease SET state='failed' WHERE lease_id=?",[b.lease_id]);
      if(change==="offline")await db.query("UPDATE encounter_fixture_characters SET online=0 WHERE guid=?",[b.observation.instance.character_guid]);
      if(change==="scope")await db.query("UPDATE soul_activity_plan SET scope_json='{}' WHERE activity_id=?",[b.activity_id]);
      if(change==="model")await db.query("UPDATE soul_life_decision SET model='jev' WHERE decision_id=?",[b.decision_id]);
      if(change==="expiry")await db.query("UPDATE soul_activity_execution_lease SET expires_at=TIMESTAMPADD(SECOND,-1,NOW(3)) WHERE lease_id=?",[b.lease_id]);
      if(change==="epoch")await db.query("UPDATE soul_life_event SET payload_json=JSON_SET(payload_json,'$.recovery.native_generation',99) WHERE event_id=?",[combat.event_id]);
      if(change==="missing")await db.query("UPDATE soul_life_event SET payload_json='{}' WHERE event_id=?",[combat.event_id]);
      if(change==="restart")await db.query("UPDATE soul_native_runtime SET boot_id=? WHERE singleton=1",[crypto.randomUUID()]);
      expect(await currentDungeonEncounter(fixture,input,cohort)).toBe(false);
      await expect(authorizeDungeonEncounterMeleeAction(fixture,{...own,action_id:crypto.randomUUID()},cohort)).rejects.toThrow();
      await expect(authorizeDungeonEncounterApproachAction(fixture,{...own,action_id:crypto.randomUUID()},cohort)).rejects.toThrow();
      await expect(authorizeDungeonEncounterCastAction(fixture,{...damage,action_id:crypto.randomUUID()},cohort)).rejects.toThrow();
      expect(await (await post("current",input)).json()).toMatchObject({current:false,native_execution_observed:false});
      // Restore isolated synthetic fixture fields between independent cases.
      await db.query("UPDATE soul_activity_plan SET state='active',scope_json=? WHERE activity_id=?",[JSON.stringify(f.decisions[4]!.activity!.scope),b.activity_id]);
      await db.query("UPDATE soul_activity_execution_lease SET state='acknowledged',expires_at=FROM_UNIXTIME(?/1000) WHERE lease_id=?",[run.expires_at_ms,b.lease_id]);
      await db.query("UPDATE encounter_fixture_characters SET online=1 WHERE guid=?",[b.observation.instance.character_guid]);
      await db.query("UPDATE soul_life_decision SET model='gpt-5.6-luna' WHERE decision_id=?",[b.decision_id]);
      await db.query("UPDATE soul_life_event SET payload_json=? WHERE event_id=?",[JSON.stringify(combat.payload),combat.event_id]);
      await db.query("UPDATE soul_native_runtime SET boot_id=? WHERE singleton=1",[boot]);
    }
    expect(await currentDungeonEncounter(fixture,input,cohort)).toBe(true);
    }finally{keys.forEach((k,i)=>{if(old[i]===undefined)delete process.env[k];else process.env[k]=old[i];});}
  });
  test("own native encounter boundary settles atomically, binds action and reassesses without peer wins",()=>terminalFixture());
  async function freshLootFixture(){
    const t=await terminalFixture();
    await t.f.store.commit(t.claim,{...t.f.decisions[0]!,decision_id:crypto.randomUUID(),disposition:"wait",activity:null,
      motivation:{change:"retain",evidence:[t.terminal.event_id]},evidence:[t.terminal.event_id]},{model:"gpt-5.6-luna"});
    const receipt=t.terminal.payload.dungeon_encounter_receipt as any,now=Date.now();
    const fresh=SoulLifeEventSchema.parse({...t.terminal,event_id:crypto.randomUUID(),dedupe_key:crypto.randomUUID(),
      kind:"quest.snapshot",occurred_at_ms:now,observed_at_ms:now,payload:{dungeon_loot_read:{
        character_guid:t.own.character_guid,native_generation:receipt.native_generation,actor_generation:7,
        encounter_id:receipt.encounter_id,dispatch_id:receipt.dispatch_id,defeat_lease_id:receipt.lease_id,
        defeat_action_id:receipt.defeat.action_id,defeat_observed_at_ms:receipt.defeat.observed_at_ms,
        member_character_guids:t.b.observation.instance.member_character_guids,loot_observation:{
          evidence_source:"native_attributed_corpse_loot",defeat_action_id:receipt.defeat.action_id,
          target_guid:receipt.defeat.target_guid,target_entry:receipt.defeat.target_entry,observed_at_ms:now,
          map_id:36,instance_id:44,group_guid:55,phase_mask:1,target_phase_mask:1,loot_method:3,distance_yards:4,
          native_loot_allowed:true,copper_available:0,actor_in_combat:false,execution_available:false,
          custody_observed:false,inventory_capacity_verified:false,
          items:[{slot:0,item_id:118,count:2,blocked_by_native_distribution:false}]}}}});
    const hydrated=await hydrateDungeonLootOffer(fixture,fresh,t.own.character_guid,t.cohort,true);
    expect(hydrated).not.toBeNull();
    fresh.payload.dungeon_loot_origin=hydrated!.origin;fresh.payload.dungeon_loot_offer=hydrated!.offer;
    fresh.payload.available_adapters=["dungeon_loot"];
    await t.f.store.ingest(fresh);const claim=await t.f.store.claim("fresh-loot-fixture",t.own.soul_id);
    expect(claim?.event.event_id).toBe(fresh.event_id);
    const o=hydrated!.offer,decision=SoulLifeDecisionSchema.parse({...t.f.decisions[0]!,decision_id:crypto.randomUUID(),
      disposition:"commit",motivation:{change:"retain",evidence:[fresh.event_id]},evidence:[fresh.event_id],
      activity:{activity_id:crypto.randomUUID(),adapter:"dungeon_loot",purpose:"My separate ordinary slot choice",
        scope:{objective:"One ordinary slot",target_ids:[o.target_entry],participant_soul_ids:[],item_id:o.item_id,
          quantity:o.quantity,max_price_copper:null,constraints:dungeonLootConstraints(o)},review_after_ms:5000,expires_after_ms:10000}});
    expect((await t.f.store.commit(claim!,decision,{model:"gpt-5.6-luna"})).committed).toBe(true);
    return {...t,fresh,decision,input:{boot_id:boot,soul_id:t.own.soul_id,fresh_event_id:fresh.event_id}};
  }
  test("fresh native read joins settled defeat without old corpse read and becomes independent Luna one-shot consent",async()=>{
    const f=await freshLootFixture(),lease=await claimDungeonLoot(fixture,f.input,f.cohort);
    expect(lease.offer.source_event_id).toBe(f.terminal.event_id);
    expect(lease.offer.observed_at_ms).toBe(f.fresh.occurred_at_ms);
    expect(lease.offer.expires_at_ms).toBe(f.terminal.occurred_at_ms+30000);
    expect(lease.lease_id).not.toBe(f.own.lease_id);expect(lease.execution_available).toBe(false);
    expect(await authorizeDungeonLootDispatch(fixture,{...f.input,lease_id:lease.lease_id},f.cohort)).toEqual(lease);
    await expect(authorizeDungeonLootDispatch(fixture,{...f.input,lease_id:lease.lease_id},f.cohort)).rejects.toThrow();
    const [[source]]=await db.query<any[]>("SELECT payload_json,occurred_at_ms FROM soul_life_event WHERE event_id=?",[f.terminal.event_id]);
    expect(source.payload_json).toEqual(f.terminal.payload);expect(Number(source.occurred_at_ms)).toBe(f.terminal.occurred_at_ms);
  });
  test("fresh consent transaction rereads immutable source; newer contradictory snapshot cannot revive an older offer",async()=>{
    const f=await freshLootFixture(),changed=structuredClone(f.fresh.payload);
    (changed.dungeon_loot_origin as any).event.dedupe_key="forged-original-identity";
    await db.query("UPDATE soul_life_event SET payload_json=? WHERE event_id=?",[JSON.stringify(changed),f.fresh.event_id]);
    await expect(claimDungeonLoot(fixture,f.input,f.cohort)).rejects.toThrow();
    await db.query("UPDATE soul_life_event SET payload_json=? WHERE event_id=?",[JSON.stringify(f.fresh.payload),f.fresh.event_id]);
    const later={...f.fresh,event_id:crypto.randomUUID(),dedupe_key:crypto.randomUUID(),
      occurred_at_ms:f.fresh.occurred_at_ms+1,observed_at_ms:f.fresh.observed_at_ms+1,payload:{}};
    await f.f.store.ingest(later);
    expect(await hydrateDungeonLootOffer(fixture,f.fresh,f.own.character_guid,f.cohort,true)).toBeNull();
    await expect(claimDungeonLoot(fixture,f.input,f.cohort)).rejects.toThrow();
    const [leases]=await db.query<any[]>("SELECT lease_id FROM soul_activity_execution_lease WHERE activity_id=?",[f.decision.activity!.activity_id]);
    expect(leases).toHaveLength(0);
  });
  async function custodyFixture(){
    const f=await freshLootFixture(),lease=await claimDungeonLoot(fixture,f.input,f.cohort);
    await authorizeDungeonLootDispatch(fixture,{...f.input,lease_id:lease.lease_id},f.cohort);
    const o=lease.offer,now=Date.now(),receipt={lease_id:lease.lease_id,boot_id:o.boot_id,encounter_id:o.encounter_id,
      dispatch_id:o.dispatch_id,defeat_lease_id:o.defeat_lease_id,defeat_action_id:o.defeat_action_id,
      character_guid:o.character_guid,native_generation:o.native_generation,actor_generation:o.actor_generation,
      defeat_observed_at_ms:o.defeat_observed_at_ms,expires_at_ms:lease.expires_at_ms,observed_at_ms:now,
      map_id:o.map_id,instance_id:o.instance_id,group_guid:o.group_guid,phase_mask:o.phase_mask,target_phase_mask:o.target_phase_mask,
      target_entry:o.target_entry,target_guid:o.target_guid,loot_method:o.loot_method,slot:o.slot,item_id:o.item_id,quantity:o.quantity,
      member_character_guids:lease.member_character_guids,phase:"completed",reason:"native_corpse_inventory_acquisition",
      item_guid:"4611686018427388003",in_inventory:true,custody_observed:true,dungeon_completion_observed:false,
      evidence_source:"native_corpse_inventory_acquisition"};
    const event=SoulLifeEventSchema.parse({...f.fresh,event_id:crypto.randomUUID(),dedupe_key:crypto.randomUUID(),
      kind:"dungeon.loot.completed",occurred_at_ms:now,observed_at_ms:now,payload:{execution_lease_id:lease.lease_id,
        activity_id:lease.activity_id,activity_version:lease.activity_version,
        reason:receipt.reason,dungeon_loot_receipt:receipt,available_adapters:[]}});
    return {...f,lease,event,receipt};
  }
  test("native own custody atomically settles the exact independent lease, preserves earned item GUID and reassesses once",async()=>{
    const f=await custodyFixture();expect((await f.f.store.ingest(f.event)).duplicate).toBe(false);
    expect((await f.f.store.ingest(f.event)).duplicate).toBe(true);
    const [[row]]=await db.query<any[]>("SELECT state,terminal_event_id FROM soul_activity_execution_lease WHERE lease_id=?",[f.lease.lease_id]);
    expect(row).toMatchObject({state:"completed",terminal_event_id:f.event.event_id});
    const [[plan]]=await db.query<any[]>("SELECT state,terminal_event_id FROM soul_activity_plan WHERE activity_id=?",[f.lease.activity_id]);
    expect(plan).toMatchObject({state:"completed",terminal_event_id:f.event.event_id});
    const [markers]=await db.query<any[]>("SELECT detail_json FROM soul_activity_event WHERE event_type='dungeon.loot.custody_observed' AND correlation_id=?",[f.lease.lease_id]);
    expect(markers).toHaveLength(1);expect(markers[0].detail_json).toMatchObject({item_guid:f.receipt.item_guid,quantity:2,dungeon_completion_observed:false});
    const claim=await f.f.store.claim("native-loot-reassessment",f.own.soul_id);expect(claim?.event.event_id).toBe(f.event.event_id);
    await expect(f.f.store.ingest({...f.event,event_id:crypto.randomUUID(),dedupe_key:crypto.randomUUID()})).rejects.toThrow("dungeon_loot_terminal_conflict");
  });
  test("custody rejection and inbox/marker failures roll back lease, plan and earned ledger; uncertainty is never custody",async()=>{
    const f=await custodyFixture();
    const bad={...f.event,payload:{...f.event.payload,dungeon_loot_receipt:{...f.receipt,slot:1}}};
    await expect(f.f.store.ingest(bad)).rejects.toThrow("dungeon_loot_terminal_scope_mismatch");
    const broken=(needle:string)=>new Proxy(fixture,{get(target,key){if(key==="getConnection")return async()=>{
      const c=await target.getConnection();return new Proxy(c,{get(connection,k){if(k==="execute")return(sql:string,args:any[])=>{
        if(sql.includes(needle)&&(needle.includes("inbox")||args[1]==="dungeon.loot.custody_observed"))throw new Error("synthetic custody transaction failure");
        return connection.execute(sql,args);};const value=Reflect.get(connection,k);return typeof value==="function"?value.bind(connection):value;}});
    };const value=Reflect.get(target,key);return typeof value==="function"?value.bind(target):value;}}) as Pool;
    for(const needle of ["INSERT INTO soul_event_inbox","INSERT INTO soul_activity_event"]){
      await expect(new ContinuousLifeStore(broken(needle)).ingest(f.event)).rejects.toThrow();
      const [[row]]=await db.query<any[]>("SELECT state,terminal_event_id FROM soul_activity_execution_lease WHERE lease_id=?",[f.lease.lease_id]);
      expect(row).toMatchObject({state:"acknowledged",terminal_event_id:null});
      const [markers]=await db.query<any[]>("SELECT event_id FROM soul_activity_event WHERE event_type='dungeon.loot.custody_observed' AND correlation_id=?",[f.lease.lease_id]);
      expect(markers).toHaveLength(0);
    }
    f.event.kind="dungeon.loot.failed";f.event.payload.reason="native_slot_attempt_without_custody";
    Object.assign(f.receipt,{phase:"indeterminate",reason:f.event.payload.reason,item_guid:"0",in_inventory:false,custody_observed:false});
    await f.f.store.ingest(f.event);
    const [[unknown]]=await db.query<any[]>("SELECT state,terminal_event_id FROM soul_activity_execution_lease WHERE lease_id=?",[f.lease.lease_id]);
    expect(unknown).toMatchObject({state:"indeterminate",terminal_event_id:f.event.event_id});
    const [markers]=await db.query<any[]>("SELECT event_id FROM soul_activity_event WHERE event_type='dungeon.loot.custody_observed' AND correlation_id=?",[f.lease.lease_id]);
    expect(markers).toHaveLength(0);expect((await f.f.store.claim("loot-uncertain-reassessment",f.own.soul_id))?.event.event_id).toBe(f.event.event_id);
  });
  async function lootFixture(){
    const t=await terminalFixture(true),o=t.terminal.payload.dungeon_loot_offer as any;
    const decision=SoulLifeDecisionSchema.parse({...t.f.decisions[0],decision_id:crypto.randomUUID(),disposition:"commit",
      motivation:{change:"retain",evidence:[t.terminal.event_id]},evidence:[t.terminal.event_id],
      activity:{activity_id:crypto.randomUUID(),adapter:"dungeon_loot",purpose:"Independently choose this ordinary item",
        scope:{objective:"This corpse slot only",target_ids:[o.target_entry],participant_soul_ids:[],
          item_id:o.item_id,quantity:o.quantity,max_price_copper:null,constraints:dungeonLootConstraints(o)},
        review_after_ms:5000,expires_after_ms:20000}});
    expect((await t.f.store.commit(t.claim,decision,{model:"gpt-5.6-luna"})).committed).toBe(true);
    const fresh=SoulLifeEventSchema.parse({...t.terminal,event_id:crypto.randomUUID(),dedupe_key:crypto.randomUUID(),
      kind:"quest.snapshot",occurred_at_ms:Date.now(),observed_at_ms:Date.now(),payload:{dungeon_loot_read:{
        character_guid:o.character_guid,native_generation:o.native_generation,actor_generation:o.actor_generation,
        encounter_id:o.encounter_id,dispatch_id:o.dispatch_id,defeat_lease_id:o.defeat_lease_id,
        defeat_action_id:o.defeat_action_id,defeat_observed_at_ms:o.defeat_observed_at_ms,
        member_character_guids:t.b.observation.instance.member_character_guids,
        loot_observation:{...(t.terminal.payload.dungeon_encounter_receipt as any).loot_observation,observed_at_ms:Date.now()}}}});
    (fresh.payload.dungeon_loot_read as any).loot_observation.observed_at_ms=fresh.occurred_at_ms;
    await t.f.store.ingest(fresh);
    return {...t,decision,fresh,input:{boot_id:boot,soul_id:t.own.soul_id,fresh_event_id:fresh.event_id}};
  }
  test("independent loot claims serialize one immutable lease and one-shot dispatch, never custody",async()=>{
    const f=await lootFixture();
    expect(await listDungeonLootCandidates(fixture,boot,new Set([f.own.soul_id]))).toEqual([]);
    const candidates=await listDungeonLootCandidates(fixture,boot,f.cohort);
    expect(candidates).toContainEqual({boot_id:boot,activity_id:f.decision.activity!.activity_id,activity_version:1,
      soul_id:f.own.soul_id,character_guid:f.own.character_guid,actor_generation:Number(f.fresh.actor_generation),
      fresh_event_id:f.fresh.event_id});
    const [a,b]=await Promise.all([claimDungeonLoot(fixture,f.input,f.cohort),claimDungeonLoot(fixture,f.input,f.cohort)]);
    expect(a).toEqual(b);expect(a.execution_available).toBe(false);expect(a.native_execution_observed).toBe(false);
    expect(a.expires_at_ms).toBeLessThanOrEqual(a.offer.expires_at_ms);
    expect((await listDungeonLootCandidates(fixture,boot,f.cohort)).some(c=>c.activity_id===a.activity_id)).toBe(true);
    const dispatched=await authorizeDungeonLootDispatch(fixture,{boot_id:boot,soul_id:f.own.soul_id,lease_id:a.lease_id},f.cohort);
    expect(dispatched).toEqual(a);
    expect((await listDungeonLootCandidates(fixture,boot,f.cohort)).some(c=>c.activity_id===a.activity_id)).toBe(false);
    await expect(authorizeDungeonLootDispatch(fixture,{...f.input,lease_id:a.lease_id},f.cohort)).rejects.toThrow();
    await expect(claimDungeonLoot(fixture,f.input,f.cohort)).rejects.toThrow();
    const [[row]]=await db.query<any[]>("SELECT state,terminal_event_id FROM soul_activity_execution_lease WHERE lease_id=?",[a.lease_id]);
    expect(row).toMatchObject({state:"acknowledged",terminal_event_id:null});
    const [markers]=await db.query<any[]>("SELECT detail_json FROM soul_activity_event WHERE correlation_id=? AND event_type='dungeon.loot.dispatch_committed'",[a.lease_id]);
    expect(markers).toHaveLength(1);expect(markers[0].detail_json.native_outcome_observed).toBe(false);
  });
  test("loot claim rechecks source proof, latest native slot, Luna, current boot/body and cancellation",async()=>{
    const f=await lootFixture();
    await expect(claimDungeonLoot(fixture,f.input,new Set([f.input.soul_id]))).rejects.toThrow();
    for(const [sql,args,restore,values] of [
      ["UPDATE soul_life_decision SET model='jev' WHERE decision_id=?",[f.decision.decision_id],"UPDATE soul_life_decision SET model='gpt-5.6-luna' WHERE decision_id=?",[f.decision.decision_id]],
      ["UPDATE encounter_fixture_characters SET online=0 WHERE guid=?",[f.own.character_guid],"UPDATE encounter_fixture_characters SET online=1 WHERE guid=?",[f.own.character_guid]],
      ["UPDATE soul_playerbot SET character_guid=999999 WHERE soul_id=?",[f.own.soul_id],"UPDATE soul_playerbot SET character_guid=? WHERE soul_id=?",[f.own.character_guid,f.own.soul_id]],
      ["UPDATE soul_native_runtime SET boot_id=? WHERE singleton=1",[crypto.randomUUID()],"UPDATE soul_native_runtime SET boot_id=? WHERE singleton=1",[boot]],
      ["UPDATE soul_activity_execution_lease SET terminal_event_id=NULL WHERE lease_id=?",[f.own.lease_id],"UPDATE soul_activity_execution_lease SET terminal_event_id=? WHERE lease_id=?",[f.terminal.event_id,f.own.lease_id]],
    ] as const){await db.query(sql,[...args]);await expect(claimDungeonLoot(fixture,f.input,f.cohort)).rejects.toThrow();await db.query(restore,[...values]);}
    const broken={...f.fresh,event_id:crypto.randomUUID(),dedupe_key:crypto.randomUUID(),
      occurred_at_ms:f.fresh.occurred_at_ms+1,observed_at_ms:f.fresh.observed_at_ms+1,payload:{}};
    await f.f.store.ingest(broken);
    await expect(claimDungeonLoot(fixture,f.input,f.cohort)).rejects.toThrow();
    await expect(claimDungeonLoot(fixture,{...f.input,fresh_event_id:broken.event_id},f.cohort)).rejects.toThrow();
    await db.query("DELETE FROM soul_event_inbox WHERE event_id=?",[broken.event_id]);await db.query("DELETE FROM soul_life_event WHERE event_id=?",[broken.event_id]);
    const lease=await claimDungeonLoot(fixture,f.input,f.cohort);
    await db.query("UPDATE soul_activity_plan SET state='cancelled' WHERE activity_id=?",[lease.activity_id]);
    await expect(authorizeDungeonLootDispatch(fixture,{...f.input,lease_id:lease.lease_id},f.cohort)).rejects.toThrow();
    const [[row]]=await db.query<any[]>("SELECT state FROM soul_activity_execution_lease WHERE lease_id=?",[lease.lease_id]);expect(row.state).toBe("issued");
  });
  async function consumedLootFixture(){
    const f=await lootFixture(),lease=await claimDungeonLoot(fixture,f.input,f.cohort);
    await authorizeDungeonLootDispatch(fixture,{...f.input,lease_id:lease.lease_id},f.cohort);
    return {...f,lease,current:{boot_id:boot,soul_id:f.own.soul_id,lease_id:lease.lease_id,wire:encodeDungeonLoot(lease).wire}};
  }
  test("loot own consume is one-shot under race and currency requires exact consume, never custody",async()=>{
    const f=await consumedLootFixture();
    expect(await currentDungeonLoot(fixture,f.current,f.cohort)).toBe(false);
    await expect(consumeDungeonLootOwner(fixture,{...f.current,wire:f.current.wire+"x"},f.cohort)).rejects.toThrow();
    const race=await Promise.allSettled([consumeDungeonLootOwner(fixture,f.current,f.cohort),consumeDungeonLootOwner(fixture,f.current,f.cohort)]);
    expect(race.filter(r=>r.status==="fulfilled")).toHaveLength(1);
    expect(await currentDungeonLoot(fixture,f.current,f.cohort)).toBe(true);
    const native={boot_id:boot,lease_id:f.lease.lease_id,character_guid:f.own.character_guid,wire:f.current.wire};
    expect(await currentDungeonLootNative(fixture,native,f.cohort)).toBe(true);
    expect(await currentDungeonLootNative(fixture,{...native,character_guid:native.character_guid+1},f.cohort)).toBe(false);
    expect(await currentDungeonLootNative(fixture,native,new Set([f.current.soul_id]))).toBe(false);
    await expect(consumeDungeonLootOwner(fixture,f.current,f.cohort)).rejects.toThrow();
    expect(await currentDungeonLoot(fixture,{...f.current,soul_id:f.current.soul_id+1},f.cohort)).toBe(false);
    expect(await currentDungeonLoot(fixture,f.current,new Set([f.current.soul_id]))).toBe(false);
    const [markers]=await db.query<any[]>("SELECT event_type FROM soul_activity_event WHERE correlation_id=? AND event_type IN ('dungeon.loot.owner_consumed','dungeon.loot.custody_observed')",[f.lease.lease_id]);
    expect(markers).toEqual([{event_type:"dungeon.loot.owner_consumed"}]);
  });
  test("loot currency rereads cancellation, model, mapping, boot, exact dispatch and newest contradictory snapshot",async()=>{
    const f=await consumedLootFixture();await consumeDungeonLootOwner(fixture,f.current,f.cohort);
    for(const [sql,args,restore,values] of [
      ["UPDATE soul_activity_plan SET state='cancelled' WHERE activity_id=?",[f.lease.activity_id],"UPDATE soul_activity_plan SET state='active' WHERE activity_id=?",[f.lease.activity_id]],
      ["UPDATE soul_life_decision SET model='jev' WHERE decision_id=?",[f.decision.decision_id],"UPDATE soul_life_decision SET model='gpt-5.6-luna' WHERE decision_id=?",[f.decision.decision_id]],
      ["UPDATE soul_playerbot SET character_guid=999999 WHERE soul_id=?",[f.own.soul_id],"UPDATE soul_playerbot SET character_guid=? WHERE soul_id=?",[f.own.character_guid,f.own.soul_id]],
      ["UPDATE soul_native_runtime SET boot_id=? WHERE singleton=1",[crypto.randomUUID()],"UPDATE soul_native_runtime SET boot_id=? WHERE singleton=1",[boot]],
      ["UPDATE soul_activity_event SET detail_json=JSON_SET(detail_json,'$.wire_hash','wrong') WHERE correlation_id=? AND event_type='dungeon.loot.dispatch_committed'",[f.lease.lease_id],"UPDATE soul_activity_event SET detail_json=JSON_SET(detail_json,'$.wire_hash',?) WHERE correlation_id=? AND event_type='dungeon.loot.dispatch_committed'",[lifeDigest(f.current.wire),f.lease.lease_id]],
    ] as const){await db.query(sql,[...args]);expect(await currentDungeonLoot(fixture,f.current,f.cohort)).toBe(false);await db.query(restore,[...values]);}
    expect(await currentDungeonLoot(fixture,f.current,f.cohort)).toBe(true);
    const broken={...f.fresh,event_id:crypto.randomUUID(),dedupe_key:crypto.randomUUID(),
      occurred_at_ms:Date.now(),observed_at_ms:Date.now(),payload:{}};
    await f.f.store.ingest(broken);expect(await currentDungeonLoot(fixture,f.current,f.cohort)).toBe(false);
  });
  test("loot consume marker failure rolls back and unavailable DB currency fails closed",async()=>{
    const f=await consumedLootFixture();
    const broken=new Proxy(fixture,{get(target,key){if(key==="getConnection")return async()=>{
      const c=await target.getConnection();return new Proxy(c,{get(connection,k){if(k==="execute")return(sql:string,args:any[])=>{
        if(sql.includes("INSERT INTO soul_activity_event")&&args[1]==="dungeon.loot.owner_consumed")throw new Error("synthetic consume marker failure");
        return connection.execute(sql,args);};const value=Reflect.get(connection,k);return typeof value==="function"?value.bind(connection):value;}});
    };const value=Reflect.get(target,key);return typeof value==="function"?value.bind(target):value;}}) as Pool;
    await expect(consumeDungeonLootOwner(broken,f.current,f.cohort)).rejects.toThrow();
    expect(await currentDungeonLoot(fixture,f.current,f.cohort)).toBe(false);
    expect((await consumeDungeonLootOwner(fixture,f.current,f.cohort)).native_execution_observed).toBe(false);
    const unavailable={getConnection:async()=>{throw new Error("unavailable");}} as unknown as Pool;
    expect(await currentDungeonLoot(unavailable,f.current,f.cohort)).toBe(false);
    await db.query("UPDATE soul_activity_execution_lease SET state='expired' WHERE lease_id=?",[f.lease.lease_id]);
    expect(await currentDungeonLoot(fixture,f.current,f.cohort)).toBe(false);
    await expect(consumeDungeonLootOwner(fixture,f.current,f.cohort)).rejects.toThrow();
  });
  test("loot claim/dispatch marker failures roll back all state; expired leases cannot be rearmed",async()=>{
    const f=await lootFixture();
    const broken=(kind:string)=>new Proxy(fixture,{get(target,key){if(key==="getConnection")return async()=>{
      const c=await target.getConnection();return new Proxy(c,{get(connection,k){if(k==="execute")return(sql:string,args:any[])=>{
        if(sql.includes("INSERT INTO soul_activity_event")&&args[1]===kind)throw new Error("synthetic loot marker failure");
        return connection.execute(sql,args);};const value=Reflect.get(connection,k);return typeof value==="function"?value.bind(connection):value;}});
    };const value=Reflect.get(target,key);return typeof value==="function"?value.bind(target):value;}}) as Pool;
    await expect(claimDungeonLoot(broken("dungeon.loot.claimed"),f.input,f.cohort)).rejects.toThrow();
    const [before]=await db.query<any[]>("SELECT lease_id FROM soul_activity_execution_lease WHERE activity_id=?",[f.decision.activity!.activity_id]);expect(before).toHaveLength(0);
    const lease=await claimDungeonLoot(fixture,f.input,f.cohort);
    await expect(authorizeDungeonLootDispatch(broken("dungeon.loot.dispatch_committed"),{...f.input,lease_id:lease.lease_id},f.cohort)).rejects.toThrow();
    const [[issued]]=await db.query<any[]>("SELECT state FROM soul_activity_execution_lease WHERE lease_id=?",[lease.lease_id]);expect(issued.state).toBe("issued");
    await db.query("UPDATE soul_activity_execution_lease SET state='expired' WHERE lease_id=?",[lease.lease_id]);
    await expect(claimDungeonLoot(fixture,f.input,f.cohort)).rejects.toThrow();
    await expect(authorizeDungeonLootDispatch(fixture,{...f.input,lease_id:lease.lease_id},f.cohort)).rejects.toThrow();
  });
});
