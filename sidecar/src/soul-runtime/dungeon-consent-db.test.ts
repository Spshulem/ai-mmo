import "../test-env.ts";
import { beforeAll, afterAll, describe, test, expect } from "bun:test";
import mysql, { type Pool } from "mysql2/promise";
import { ContinuousLifeStore } from "./continuous-life-store.ts";
import { claimDungeonRun, claimDungeonRunFromNative, listDungeonPreparations, commitDungeonDispatch } from "./dungeon-consent-store.ts";
import { encodeDungeonPreparation } from "./dungeon-native-transport.ts";
import { createContinuousLifeRoute } from "./continuous-life-route.ts";
import { hydrateDungeonPreparationOffer, dungeonPreparationOfferingEnabled } from "./dungeon-offer.ts";
import { hydrateDungeonEncounterOffer } from "./dungeon-encounter-offer.ts";
import {inspectDungeonLifecycles} from "./dungeon-lifecycle.ts";

describe.skipIf(process.env.DUNGEON_CONSENT_DB_TEST !== "1")("dungeon five-consent real MySQL transaction", () => {
  const schema = `ai_mmo_dungeon_test_${crypto.randomUUID().replaceAll("-", "")}`, boot = crypto.randomUUID();
  const cohort = new Set(Array.from({ length: 100 }, (_, i) => i + 1));
  let admin: Pool, db: Pool, fixture: Pool, created = false, nextSoul = 0;
  beforeAll(async () => {
    const config = { host: process.env.MYSQL_HOST ?? "127.0.0.1", port: Number(process.env.MYSQL_PORT ?? 3306),
      user: process.env.MYSQL_USER ?? "root", password: process.env.MYSQL_PASSWORD, connectionLimit: 8, multipleStatements: true };
    admin = mysql.createPool(config); await admin.query(`CREATE DATABASE \`${schema}\``); created = true;
    db = mysql.createPool({ ...config, database: schema });
    for (const table of ["soul", "soul_player_profile", "soul_playerbot", "soul_goal", "soul_commitment", "soul_commitment_participant",
      "soul_native_runtime", "soul_native_actor_session", "soul_duel_commitment", "memory", "soul_activity_event"])
      await db.query(`CREATE TABLE \`${table}\` LIKE ai_mmo.\`${table}\``);
    for (const name of ["040_continuous_soul_lives.sql", "041_continuous_soul_execution_leases.sql", "042_continuous_soul_runtime_indexes.sql", "043_snapshot_history_seek.sql"])
      await db.query((await Bun.file(new URL(`../../../sql/ai_mmo/${name}`, import.meta.url)).text()).replace("USE ai_mmo;", `USE \`${schema}\`;`));
    await db.query("CREATE TABLE dungeon_fixture_characters(guid BIGINT PRIMARY KEY,online TINYINT NOT NULL)");
    await db.query("INSERT INTO soul_native_runtime(singleton,boot_id,started_ms) VALUES(1,?,?)", [boot, Date.now()]);
    fixture = new Proxy(db, { get(target, key) {
      if (key === "getConnection") return async () => {
        const c = await target.getConnection(); return new Proxy(c, { get(connection, k) {
          if (k === "execute") return (sql: string, args: any[]) => connection.execute(sql.replaceAll("acore_characters.characters", "dungeon_fixture_characters"), args);
          const value = Reflect.get(connection, k); return typeof value === "function" ? value.bind(connection) : value;
        } });
      };
      if (key === "query") return (sql:string,args:any[])=>target.query(sql.replaceAll("acore_characters.characters","dungeon_fixture_characters"),args);
      const value = Reflect.get(target, key); return typeof value === "function" ? value.bind(target) : value;
    } }) as Pool;
  }, 30000);
  afterAll(async () => {
    if (db) await db.end();
    if (admin) { if (created && /^ai_mmo_dungeon_test_[a-f0-9]{32}$/.test(schema)) await admin.query(`DROP DATABASE \`${schema}\``); await admin.end(); }
  }, 30000);
  async function approvedRun(model = "gpt-5.6-luna", firstSoul?: number) {
    const souls = Array.from({ length: 5 }, (_, i) => firstSoul === undefined ? ++nextSoul : firstSoul + i),
      run = `dungeon_run:${crypto.randomUUID()}`;
    const store = new ContinuousLifeStore(fixture), events: any[] = [], decisions: any[] = [], started=Date.now();
    const observations= souls.map((soul,i)=>({ character_guid:soul+100,actor_generation:7,native_generation:22+i,
      dungeon_id:6,dungeon_map_id:36,level:20,minimum_level:15,maximum_level:25,team_id:0,talent_points:11,
      native_role:["tank","healer","damage","damage","damage"][i],level_in_catalog_range:true,native_lock_present:false,
      idle_for_lfg:true,execution_available:false,evidence_source:"native_lfg_readiness" }));
    for (let i = 0; i < 5; i++) {
      const soul = souls[i]!, now = Date.now();
      await db.query(`INSERT INTO soul(id,creature_guid,creature_entry,name,persona_json,faction,spawn_zone)
        VALUES(?,?,1,'DungeonFixture','{}','alliance','fixture')`, [soul, soul]);
      await db.query("INSERT INTO soul_playerbot(soul_id,character_guid,account_id,race,class,level) VALUES(?,?,1,1,1,20)", [soul, soul + 100]);
      await db.query("INSERT INTO dungeon_fixture_characters VALUES(?,1)", [soul + 100]);
      const observation = { character_guid: soul + 100, actor_generation: 7, native_generation: 22 + i,
        dungeon_id: 6, dungeon_map_id: 36, level: 20, minimum_level: 15, maximum_level: 25, team_id: 0,
        talent_points: 11, native_role: ["tank", "healer", "damage", "damage", "damage"][i],
        level_in_catalog_range: true, native_lock_present: false, idle_for_lfg: true,
        execution_available: false, evidence_source: "native_lfg_readiness" };
      // Synthetic independent choices, NOT an enabled production offering.
      const event = { event_id: crypto.randomUUID(), soul_id: soul, source: { kind: "native", identity: "worldserver.quest", boot_id: boot },
        dedupe_key: crypto.randomUUID(), kind: "quest.snapshot", actor_soul_id: soul, actor_generation: 7,
        occurred_at_ms: now, observed_at_ms: now, audience: "self", authority: "observed", payload_version: 1,
        payload: { dungeon_observation: observation, available_adapters: ["dungeon"],dungeon_preparation_offer:{
          run_id:run.slice(12),boot_id:boot,dungeon_id:6,dungeon_map_id:36,window_start_ms:started,
          expires_at_ms:started+300000,members:observations.map((observation,j)=>({soul_id:souls[j],observation})),
          preparation_available:true,execution_available:false,evidence_source:"persisted_native_roster" } } };
      const decision = { decision_id: crypto.randomUUID(), disposition: "commit", motivation: { change: "revise", evidence: [event.event_id],
        state: { aspirations: [], concerns: [], preferences: [], uncertainties: [], summary: "Choose one bounded run independently." } },
        relationships: [], speech: null, activity: { activity_id: crypto.randomUUID(), adapter: "dungeon", purpose: "One Deadmines attempt",
          scope: { objective: "Exact one-run scope", target_ids: [6], participant_soul_ids: souls.filter(id => id !== soul),
            item_id: null, quantity: null, max_price_copper: null, constraints: [run] }, review_after_ms: 5000, expires_after_ms: 240000 },
        attention: { routine_event_kinds: [], review_after_ms: 5000 }, rationale: "My own choice", evidence: [event.event_id] };
      await store.ingest(event); const claim = await store.claim("dungeon-fixture", soul);
      expect((await store.commit(claim!, decision, { model: i === 4 ? model : "gpt-5.6-luna" })).committed).toBe(true);
      events.push(event); decisions.push(decision);
    }
    return { events, decisions, input: { boot_id: boot, fresh_event_ids: events.map(e => e.event_id) } };
  }
  async function states(f: Awaited<ReturnType<typeof approvedRun>>) {
    const [rows] = await db.query<any[]>("SELECT state FROM soul_activity_execution_lease WHERE activity_id IN (?) ORDER BY soul_id", [f.decisions.map(d => d.activity.activity_id)]);
    return rows.map(row => row.state);
  }
  test("window-bounded roster lookup preserves exact historical ordering and cannot resurrect an older ready peer",async()=>{
    const f=await approvedRun("gpt-5.6-luna",50001);
    const scoped=new Set(Array.from({length:100},(_,i)=>50001+i));
    const start=(Math.floor(Date.now()/300000)+1)*300000,now=start+10000;
    const fresh=f.events.map(e=>({...structuredClone(e),event_id:crypto.randomUUID(),dedupe_key:crypto.randomUUID(),
      occurred_at_ms:start+1000,observed_at_ms:start+1000}));
    const historical=fresh.flatMap(e=>Array.from({length:20},(_,i)=>({...structuredClone(e),
      event_id:crypto.randomUUID(),dedupe_key:crypto.randomUUID(),occurred_at_ms:start-(i+1)*300000,
      observed_at_ms:start-(i+1)*300000})));
    const insert=async(events:any[])=>db.query(`INSERT INTO soul_life_event(event_id,source_kind,source_identity,source_boot_id,
      dedupe_key,event_kind,actor_soul_id,actor_generation,occurred_at_ms,observed_at_ms,audience,authority,
      payload_version,payload_hash,payload_json) VALUES ?`,[events.map(e=>[e.event_id,e.source.kind,e.source.identity,
        e.source.boot_id,e.dedupe_key,e.kind,e.actor_soul_id,e.actor_generation,e.occurred_at_ms,e.observed_at_ms,
        e.audience,e.authority,e.payload_version,"0".repeat(64),JSON.stringify(e.payload)])]);
    await insert([...historical,...fresh]);
    const original={query:(sql:string,args:any[])=>fixture.query(
      sql.replace("AND latest.observed_at_ms>=? AND latest.occurred_at_ms>=?",""),[args[0],args[3]])} as any;
    const offer=()=>hydrateDungeonPreparationOffer(fixture,fresh[0],50101,scoped,true,now);
    const reference=()=>hydrateDungeonPreparationOffer(original,fresh[0],50101,scoped,true,now);
    const result=await offer();expect(result?.members.map(m=>m.soul_id)).toEqual(fresh.map(e=>e.soul_id));
    expect(result).toEqual(await reference());expect(result?.execution_available).toBe(false);
    // The newest peer is not currently observable. Neither implementation may
    // look past it to the older ready observation and fabricate a roster.
    await insert([{...structuredClone(fresh[1]),event_id:crypto.randomUUID(),dedupe_key:crypto.randomUUID(),
      occurred_at_ms:now+1,observed_at_ms:now+1}]);
    expect(await offer()).toBeNull();expect(await reference()).toBeNull();
    expect(await states(f)).toEqual([]);
  });
  test("persisted online readiness creates one shared offer without minting leases; changed epoch retires preparation",async()=>{
    const f=await approvedRun(), now=Date.now();
    const offered=await hydrateDungeonPreparationOffer(fixture,f.events[0],f.events[0].soul_id+100,cohort,true,now);
    // Builder deliberately withholds offers during the last ten seconds of a
    // window, when even the minimum decision lifetime cannot fit.
    if(now%300000<290000){
      expect(offered?.members.map(m=>m.soul_id)).toEqual(f.events.map(e=>e.soul_id));
      expect(offered?.execution_available).toBe(false);
      expect(await hydrateDungeonPreparationOffer(fixture,f.events[1],f.events[1].soul_id+100,cohort,true,now)).toEqual(offered);
    }else expect(offered).toBeNull();
    expect(await states(f)).toEqual([]);
    // Five durable independent fixture choices still cannot dispatch while the
    // pilot is consent-only. No native flags or production choices are changed.
    const controls={AI_MMO_SOUL_DUNGEON_ENABLED:"0",AI_MMO_SOUL_DUNGEON_CONSENT_ENABLED:"1",
      SOUL_JEV_MODE:"hybrid",SOUL_JEV_SAMPLE_PERCENT:"0",SOUL_JEV_COHORT:[...cohort].join(",")};
    const previous=Object.fromEntries(Object.keys(controls).map(key=>[key,process.env[key]]));
    try{
      Object.assign(process.env,controls);
      expect(dungeonPreparationOfferingEnabled({mode:"hybrid",samplePercent:0,cohort:[...cohort]})).toBe(true);
      const app=createContinuousLifeRoute(()=>fixture);
      const response=await app.request("/dungeon-preparations/claim",{method:"POST",
        headers:{"Content-Type":"application/json"},body:JSON.stringify(f.input)});
      expect(response.status).toBe(404);expect(await states(f)).toEqual([]);
      const [[approvals]]=await db.query<any[]>(`SELECT COUNT(*) n FROM soul_life_decision
        WHERE decision_id IN (?) AND state='committed' AND model='gpt-5.6-luna'`,[f.decisions.map(d=>d.decision_id)]);
      expect(Number(approvals.n)).toBe(5);
    }finally{for(const [key,value] of Object.entries(previous)){if(value===undefined)delete process.env[key];else process.env[key]=value;}}
    const candidates=await listDungeonPreparations(fixture,boot,cohort);
    expect(candidates).toHaveLength(1);expect(candidates[0]?.run_id).toBe(f.decisions[0].activity.scope.constraints[0].slice(12));
    expect(candidates[0]?.native_execution_observed).toBe(false);
    const fresh=f.events.map(e=>({...structuredClone(e),event_id:crypto.randomUUID(),kind:"dungeon.preparation.snapshot",
      occurred_at_ms:Date.now(),observed_at_ms:Date.now(),payload:{dungeon_observation:e.payload.dungeon_observation}}));
    for(const e of fresh)e.dedupe_key=`dungeon-readiness:${e.event_id}`;
    const nativeInput={boot_id:boot,run_constraint:f.decisions[0].activity.scope.constraints[0],events:fresh};
    for(const patch of [{events:fresh.slice(0,4)},{run_constraint:`dungeon_run:${crypto.randomUUID()}`},
      {events:fresh.map((e,i)=>i===4?{...e,occurred_at_ms:Date.now()-6000,observed_at_ms:Date.now()-6000}:e)},
      {events:fresh.map((e,i)=>i===4?{...e,payload:{...e.payload,consent:true}}:e)}]){
      await expect(claimDungeonRunFromNative(fixture,{...nativeInput,...patch},cohort)).rejects.toThrow();
      expect(await states(f)).toEqual([]);
    }
    let inserts=0;
    const broken=new Proxy(fixture,{get(target,key){if(key==="getConnection")return async()=>{
      const c=await target.getConnection();return new Proxy(c,{get(connection,k){
        if(k==="execute")return(sql:string,args:any[])=>{if(sql.includes("INSERT INTO soul_life_event")&&++inserts===5)
          throw new Error("synthetic fifth native observation insert failure");return connection.execute(sql,args);};
        const v=Reflect.get(connection,k);return typeof v==="function"?v.bind(connection):v;}});};
      const v=Reflect.get(target,key);return typeof v==="function"?v.bind(target):v;}}) as Pool;
    await expect(claimDungeonRunFromNative(broken,nativeInput,cohort)).rejects.toThrow();
    const [[rolledBack]]=await db.query<any[]>("SELECT COUNT(*) n FROM soul_life_event WHERE event_id IN (?)",[fresh.map(e=>e.event_id)]);
    expect(Number(rolledBack.n)).toBe(0);expect(await states(f)).toEqual([]);
    const run=await claimDungeonRunFromNative(fixture,nativeInput,cohort);
    expect(await claimDungeonRunFromNative(fixture,nativeInput,cohort)).toEqual(run);
    const [[observed]]=await db.query<any[]>("SELECT COUNT(*) n FROM soul_life_event WHERE event_id IN (?)",[fresh.map(e=>e.event_id)]);
    const [[appraised]]=await db.query<any[]>("SELECT COUNT(*) n FROM soul_event_inbox WHERE event_id IN (?)",[fresh.map(e=>e.event_id)]);
    expect(Number(observed.n)).toBe(5);expect(Number(appraised.n)).toBe(0);
    const store=new ContinuousLifeStore(fixture), changed=structuredClone(f.events[0]);
    changed.event_id=crypto.randomUUID();changed.dedupe_key=crypto.randomUUID();changed.actor_generation++;
    changed.occurred_at_ms=Date.now();changed.observed_at_ms=changed.occurred_at_ms;
    await store.ingest(changed);
    const [life]=await db.query<any[]>("SELECT active_activity_id FROM soul_life_state WHERE soul_id=?",[changed.soul_id]);
    expect(life[0].active_activity_id).toBeNull();
    const [leases]=await db.query<any[]>("SELECT state FROM soul_activity_execution_lease WHERE soul_id=?",[changed.soul_id]);
    expect(leases.map(l=>l.state)).toEqual(["indeterminate"]);
    await expect(commitDungeonDispatch(fixture,{...f.input,run_constraint:f.decisions[0].activity.scope.constraints[0]},cohort)).rejects.toThrow();
  });
  test("reversed concurrent rosters produce the same exact five immutable leases, never native permission", async () => {
    const f = await approvedRun();
    const [a, b] = await Promise.all([claimDungeonRun(fixture, f.input, cohort),
      claimDungeonRun(fixture, { ...f.input, fresh_event_ids: f.input.fresh_event_ids.slice().reverse() }, cohort)]);
    expect(a).toEqual(b); expect(a.execution_available).toBe(false); expect(a.bindings).toHaveLength(5);
    expect(a.team_id).toBe(0);
    expect(a.bindings.map(b => b.native_role)).toEqual(["tank","healer","damage","damage","damage"]);
    expect(new Set(a.bindings.map(b => b.expires_at_ms)).size).toBe(1);
    expect(a.bindings.map(b => b.soul_id)).toEqual(f.events.map(e => e.soul_id));
    expect(await states(f)).toEqual(Array(5).fill("issued"));
    expect(await claimDungeonRun(fixture, f.input, cohort)).toEqual(a);
  });
  test("missing consent, JEV, offline or remapped peer and cancellation deny the entire roster", async () => {
    const jev = await approvedRun("jev"); await expect(claimDungeonRun(fixture, jev.input, cohort)).rejects.toThrow(); expect(await states(jev)).toEqual([]);
    for (const mutation of ["offline", "remapped", "cancelled"]) {
      const f = await approvedRun(), peer = f.events[4]!;
      if (mutation === "offline") await db.query("UPDATE dungeon_fixture_characters SET online=0 WHERE guid=?", [peer.soul_id + 100]);
      if (mutation === "remapped") await db.query("UPDATE soul_playerbot SET character_guid=9999 WHERE soul_id=?", [peer.soul_id]);
      if (mutation === "cancelled") await db.query("UPDATE soul_activity_plan SET state='cancelled' WHERE activity_id=?", [f.decisions[4].activity.activity_id]);
      await expect(claimDungeonRun(fixture, f.input, cohort)).rejects.toThrow(); expect(await states(f)).toEqual([]);
    }
    const f = await approvedRun(); await expect(claimDungeonRun(fixture, { ...f.input, fresh_event_ids: f.input.fresh_event_ids.slice(0, 4) }, cohort)).rejects.toThrow();
    expect(await states(f)).toEqual([]);
  });
  test("fifth lease or marker insertion failure rolls back every lease and plan activation", async () => {
    for (const needle of ["INSERT INTO soul_activity_execution_lease", "INSERT INTO soul_activity_event"]) {
      const f = await approvedRun(); let count = 0;
      const broken = new Proxy(fixture, { get(target, key) {
        if (key === "getConnection") return async () => {
          const c = await target.getConnection(); return new Proxy(c, { get(connection, k) {
            if (k === "execute") return (sql: string, args: any[]) => {
              if (sql.includes(needle) && ++count === 5) throw new Error("synthetic fifth insert failure");
              return connection.execute(sql, args);
            };
            const value = Reflect.get(connection, k); return typeof value === "function" ? value.bind(connection) : value;
          } });
        };
        const value = Reflect.get(target, key); return typeof value === "function" ? value.bind(target) : value;
      } }) as Pool;
      await expect(claimDungeonRun(broken, f.input, cohort)).rejects.toThrow(); expect(await states(f)).toEqual([]);
      const [plans] = await db.query<any[]>("SELECT state FROM soul_activity_plan WHERE activity_id IN (?)", [f.decisions.map(d => d.activity.activity_id)]);
      expect(plans.map(p => p.state)).toEqual(Array(5).fill("approved"));
    }
  });
  test("all-five dispatch is one-shot across opposite-order concurrency and cannot masquerade as native execution", async () => {
    const f = await approvedRun(), run = await claimDungeonRun(fixture, f.input, cohort);
    const input = { ...f.input, run_constraint: run.run_constraint };
    const results = await Promise.allSettled([commitDungeonDispatch(fixture, input, cohort),
      commitDungeonDispatch(fixture, { ...input, fresh_event_ids: input.fresh_event_ids.slice().reverse() }, cohort)]);
    expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter(r => r.status === "rejected")).toHaveLength(1);
    const success = results.find(r => r.status === "fulfilled")!;
    if (success.status !== "fulfilled") throw new Error("missing dispatch");
    expect(success.value.run).toEqual(run); expect(success.value.native_execution_observed).toBe(false);
    expect(success.value.run.execution_available).toBe(false);
    const native=encodeDungeonPreparation(success.value);
    expect(native.native_execution_observed).toBe(false);
    expect(native.members.map(m => m.role_mask)).toEqual([2,4,8,8,8]);
    expect(native.members.map(m => m.native_generation)).toEqual([22,23,24,25,26]);
    expect(native.members.map(m => m.actor_generation)).toEqual(Array(5).fill(7));
    expect(await states(f)).toEqual(Array(5).fill("acknowledged"));
    const [records] = await db.query<any[]>(`SELECT detail_json FROM soul_activity_event
      WHERE event_type='dungeon.run.dispatch_committed' AND soul_id IN (?)`, [f.events.map(e => e.soul_id)]);
    expect(records).toHaveLength(5);
    const details = records.map(r => typeof r.detail_json === "string" ? JSON.parse(r.detail_json) : r.detail_json);
    expect(new Set(details.map(d => d.dispatch_id)).size).toBe(1);
    expect(details.every(d => d.native_outcome_observed === false && d.dispatch_id === success.value.dispatch_id)).toBe(true);
    await expect(commitDungeonDispatch(fixture, input, cohort)).rejects.toThrow();
    await expect(claimDungeonRun(fixture, f.input, cohort)).rejects.toThrow();
    const member=native.members[0]!,at=Date.now();
    const terminal={...f.events[0],event_id:crypto.randomUUID(),dedupe_key:crypto.randomUUID(),
      kind:"dungeon.preparation.ended",occurred_at_ms:at,observed_at_ms:at,payload:{
        execution_lease_id:member.lease_id,activity_id:member.activity_id,activity_version:member.activity_version,
        dungeon_id:6,reason:"formed_group_or_instance_observed",available_adapters:[],dungeon_preparation_receipt:{
          lease_id:member.lease_id,run_id:native.run_id,dispatch_id:native.dispatch_id,boot_id:boot,
          character_guid:member.character_guid,native_generation:member.native_generation,
          expires_at_ms:member.expires_at_ms,observed_at_ms:at,queued_at_ms:at-1,phase:"preparation_ended",
          reason:"formed_group_or_instance_observed",evidence_source:"native_dungeon_preparation",gameplay_completion_observed:false}}};
    const store=new ContinuousLifeStore(fixture);
    const broken=new Proxy(fixture,{get(target,key){
      if(key==="getConnection")return async()=>{const c=await target.getConnection();return new Proxy(c,{get(conn,k){
        if(k==="execute")return(sql:string,args:any[])=>{if(sql.includes("INSERT INTO soul_event_inbox"))throw new Error("fixture_inbox_failure");return conn.execute(sql,args);};
        const value=Reflect.get(conn,k);return typeof value==="function"?value.bind(conn):value;
      }});};
      const value=Reflect.get(target,key);return typeof value==="function"?value.bind(target):value;
    }}) as Pool;
    await expect(new ContinuousLifeStore(broken).ingest(terminal)).rejects.toThrow("fixture_inbox_failure");
    expect(await states(f)).toEqual(Array(5).fill("acknowledged"));
    expect((await store.ingest(terminal)).duplicate).toBe(false);
    expect((await store.ingest(terminal)).duplicate).toBe(true);
    expect(await states(f)).toEqual(["failed",...Array(4).fill("acknowledged")]);
    const [plans]=await db.query<any[]>("SELECT state FROM soul_activity_plan WHERE activity_id=?",[member.activity_id]);
    expect(plans[0].state).toBe("suspended");
    await expect(store.ingest({...terminal,event_id:crypto.randomUUID(),dedupe_key:crypto.randomUUID()})).rejects.toThrow();
    const reassessment=await store.claim("terminal-fixture",member.soul_id);
    expect(reassessment?.event.kind).toBe("dungeon.preparation.ended");
    const choice={...f.decisions[0],decision_id:crypto.randomUUID(),disposition:"wait",activity:null,
      motivation:{change:"retain",evidence:[terminal.event_id]},evidence:[terminal.event_id]};
    expect((await store.commit(reassessment!,choice,{model:"gpt-5.6-luna"})).committed).toBe(true);
  });
  test("historical expiry and delayed preparation outcomes reach one own reassessment without replay", async () => {
    // This case has its own fixed100 in the isolated schema. Do not consume
    // the existing suite's finite 100 fixture identities or widen any cohort.
    const cohort=new Set(Array.from({length:100},(_,i)=>1001+i));
    const f=await approvedRun("gpt-5.6-luna",1001),run=await claimDungeonRun(fixture,f.input,cohort);
    const input={...f.input,run_constraint:run.run_constraint};
    const dispatch=await commitDungeonDispatch(fixture,input,cohort);
    // Isolated historical fixture: move the complete original authority window
    // into the past, including its immutable run and admission timestamps.
    // No wall-clock mocks or changes to any live database are involved.
    const issued=Date.now()-360000,expires=issued+240000;
    for(const b of dispatch.run.bindings)b.expires_at_ms=expires;
    const leases=dispatch.run.bindings.map(b=>b.lease_id);
    await db.query(`UPDATE soul_activity_execution_lease SET state='expired',issued_at=FROM_UNIXTIME(?/1000),
      expires_at=FROM_UNIXTIME(?/1000) WHERE lease_id IN (?)`,[issued,expires,leases]);
    await db.query(`UPDATE soul_activity_event SET detail_json=JSON_SET(detail_json,'$.run_json',?),
      occurred_at=FROM_UNIXTIME(?/1000) WHERE correlation_id IN (?)
      AND event_type IN ('dungeon.run.claimed','dungeon.run.dispatch_committed')`,
      [JSON.stringify(dispatch.run),issued,leases]);
    await db.query(`UPDATE soul_life_decision SET committed_at=FROM_UNIXTIME(?/1000) WHERE decision_id IN (?)`,
      [issued-1,f.decisions.map(d=>d.decision_id)]);
    await db.query(`UPDATE soul_activity_plan SET expires_at=FROM_UNIXTIME(?/1000) WHERE activity_id IN (?)`,
      [expires,f.decisions.map(d=>d.activity.activity_id)]);
    const native=encodeDungeonPreparation(dispatch,issued),store=new ContinuousLifeStore(fixture);
    for(let i=0;i<2;i++){
      const member=native.members[i]!,expired=i===0,at=expired?expires:expires-1;
      const reason=expired?"preparation_lease_expired":"formed_group_or_instance_observed";
      const terminal={...f.events[i],event_id:crypto.randomUUID(),dedupe_key:crypto.randomUUID(),
        kind:expired?"dungeon.preparation.failed":"dungeon.preparation.ended",
        occurred_at_ms:at,observed_at_ms:Date.now(),payload:{
          execution_lease_id:member.lease_id,activity_id:member.activity_id,activity_version:member.activity_version,
          dungeon_id:6,reason,available_adapters:[],dungeon_preparation_receipt:{
            lease_id:member.lease_id,run_id:native.run_id,dispatch_id:native.dispatch_id,boot_id:boot,
            character_guid:member.character_guid,native_generation:member.native_generation,
            expires_at_ms:expires,observed_at_ms:at,queued_at_ms:issued+1,
            phase:expired?"expired":"preparation_ended",reason,
            evidence_source:"native_dungeon_preparation",gameplay_completion_observed:false}}};
      expect((await store.ingest(terminal)).duplicate).toBe(false);
      expect((await store.ingest(terminal)).duplicate).toBe(true);
      await expect(store.ingest({...terminal,event_id:crypto.randomUUID(),dedupe_key:crypto.randomUUID()})).rejects.toThrow();
      const reassessment=await store.claim("late-preparation-fixture",member.soul_id);
      expect(reassessment?.event.event_id).toBe(terminal.event_id);
      const choice={...f.decisions[i],decision_id:crypto.randomUUID(),disposition:"wait",activity:null,
        motivation:{change:"retain",evidence:[terminal.event_id]},evidence:[terminal.event_id]};
      expect((await store.commit(reassessment!,choice,{model:"gpt-5.6-luna"})).committed).toBe(true);
      const [[lease]]=await db.query<any[]>(`SELECT state,terminal_event_id,UNIX_TIMESTAMP(expires_at)*1000 expiry_ms
        FROM soul_activity_execution_lease WHERE lease_id=?`,[member.lease_id]);
      expect(lease.state).toBe("failed");expect(lease.terminal_event_id).toBe(terminal.event_id);
      expect(Number(lease.expiry_ms)).toBe(expires);
      const [[inbox]]=await db.query<any[]>("SELECT COUNT(*) n FROM soul_event_inbox WHERE event_id=? AND soul_id=?",
        [terminal.event_id,member.soul_id]);expect(Number(inbox.n)).toBe(1);
      if(!expired){
        const observed=Date.now();
        const progress={...terminal,event_id:crypto.randomUUID(),dedupe_key:crypto.randomUUID(),kind:"dungeon.run.completed",
          occurred_at_ms:observed,observed_at_ms:observed,payload:{available_adapters:[],gameplay_certified:false,
            completion_scope:"own_native_catalog_observation",dungeon_run_observation:{
              character_guid:member.character_guid,actor_generation:member.actor_generation,native_generation:member.native_generation,
              dungeon_id:6,map_id:36,instance_id:44,group_guid:55,actor_phase_mask:1,
              member_character_guids:native.members.map(m=>m.character_guid),native_role:member.native_role,
              alive:true,in_combat:false,encounter_authority_available:false,gameplay_completion_observed:false,
              evidence_source:"native_dungeon_instance_membership",run_progress:{run_id:native.run_id,dispatch_id:native.dispatch_id,
                boot_id:boot,preparation_lease_id:member.lease_id,preparation_expires_at_ms:expires,
                queued_at_ms:issued+1,preparation_ended_at_ms:at,observed_at_ms:observed,difficulty:0,
                required_mask:1,completed_mask:1,final_mask:1,execution_available:false,
                evidence_source:"native_loaded_encounter_catalog_and_mask",
                encounters:[{encounter_id:123,encounter_index:0,credit_type:0,credit_entry:456,last_encounter_dungeon:6}]}}}};
        expect((await store.ingest(progress)).duplicate).toBe(false);
        expect((await store.ingest(progress)).duplicate).toBe(true);
        const own=await store.claim("run-own-observation-fixture",member.soul_id);
        expect(own?.event.event_id).toBe(progress.event_id);
        expect((await store.commit(own!,{...choice,decision_id:crypto.randomUUID(),
          motivation:{change:"retain",evidence:[progress.event_id]},evidence:[progress.event_id]},
          {model:"gpt-5.6-luna"})).committed).toBe(true);
        const changed=structuredClone(progress);changed.event_id=crypto.randomUUID();changed.dedupe_key=crypto.randomUUID();
        changed.payload.dungeon_run_observation.run_progress.run_id=crypto.randomUUID();
        await expect(store.ingest(changed)).rejects.toThrow("dungeon_run_event_origin_mismatch");
        const [[preserved]]=await db.query<any[]>("SELECT state,terminal_event_id FROM soul_activity_execution_lease WHERE lease_id=?",[member.lease_id]);
        expect(preserved).toEqual({state:"failed",terminal_event_id:terminal.event_id});
        const report=await inspectDungeonLifecycles(fixture,{fromMs:issued-1000,toMs:Date.now()+1000,bootId:boot,cohort:[...cohort]});
        expect(report.lifecycle_certified).toBe(false); // One mask never certifies a five-member run.
      }
    }
    await expect(commitDungeonDispatch(fixture,input,cohort)).rejects.toThrow();
    await expect(claimDungeonRun(fixture,f.input,cohort)).rejects.toThrow();
    expect(await states(f)).toEqual(["failed","failed","expired","expired","expired"]);
  });
  test("dispatch denies unclaimed, wrong-run, cancelled and freshly changed native identity", async () => {
    const f = await approvedRun();
    await expect(commitDungeonDispatch(fixture, { ...f.input, run_constraint: f.decisions[0].activity.scope.constraints[0] }, cohort)).rejects.toThrow();
    expect(await states(f)).toEqual([]);
    const run = await claimDungeonRun(fixture, f.input, cohort), input = { ...f.input, run_constraint: run.run_constraint };
    await expect(commitDungeonDispatch(fixture, { ...input, run_constraint: `dungeon_run:${crypto.randomUUID()}` }, cohort)).rejects.toThrow();
    const changed = structuredClone(f.events[4]); changed.event_id = crypto.randomUUID(); changed.dedupe_key = crypto.randomUUID();
    changed.payload.dungeon_observation.native_generation++;
    changed.occurred_at_ms = Date.now(); changed.observed_at_ms = changed.occurred_at_ms;
    await new ContinuousLifeStore(fixture).ingest(changed);
    await expect(commitDungeonDispatch(fixture, { ...input, fresh_event_ids: [...input.fresh_event_ids.slice(0, 4), changed.event_id] }, cohort)).rejects.toThrow();
    await expect(commitDungeonDispatch(fixture, input, cohort)).rejects.toThrow(); // Old sample remains under 5s, but is known stale.
    expect(await states(f)).toEqual(Array(5).fill("issued"));
    // Isolate cancellation from the already-known identity contradiction.
    const g = await approvedRun(), other = await claimDungeonRun(fixture, g.input, cohort);
    await db.query("UPDATE soul_activity_plan SET state='cancelled' WHERE activity_id=?", [g.decisions[4].activity.activity_id]);
    await expect(commitDungeonDispatch(fixture, { ...g.input, run_constraint: other.run_constraint }, cohort)).rejects.toThrow();
    expect(await states(g)).toEqual(Array(5).fill("issued"));
  });
  test("fifth dispatch marker failure leaves all five leases issued with zero partial dispatch records", async () => {
    const f = await approvedRun(), run = await claimDungeonRun(fixture, f.input, cohort); let count = 0;
    const broken = new Proxy(fixture, { get(target, key) {
      if (key === "getConnection") return async () => {
        const c = await target.getConnection(); return new Proxy(c, { get(connection, k) {
          if (k === "execute") return (sql: string, args: any[]) => {
            if (sql.includes("INSERT INTO soul_activity_event") && ++count === 5) throw new Error("synthetic fifth dispatch marker failure");
            return connection.execute(sql, args);
          };
          const value = Reflect.get(connection, k); return typeof value === "function" ? value.bind(connection) : value;
        } });
      };
      const value = Reflect.get(target, key); return typeof value === "function" ? value.bind(target) : value;
    } }) as Pool;
    await expect(commitDungeonDispatch(broken, { ...f.input, run_constraint: run.run_constraint }, cohort)).rejects.toThrow();
    expect(await states(f)).toEqual(Array(5).fill("issued"));
    const [[records]] = await db.query<any[]>(`SELECT COUNT(*) n FROM soul_activity_event
      WHERE event_type='dungeon.run.dispatch_committed' AND soul_id IN (?)`, [f.events.map(e => e.soul_id)]);
    expect(Number(records.n)).toBe(0);
  });
  test("persisted roles and faction cannot be substituted, omitted or silently upgraded on replay", async () => {
    for (const mutation of ["team","role","missing-role"]) {
      const f=await approvedRun(), run=await claimDungeonRun(fixture,f.input,cohort);
      const corrupt:any=structuredClone(run);
      if(mutation==="team")corrupt.team_id=1;
      if(mutation==="role")corrupt.bindings[0].native_role="damage";
      if(mutation==="missing-role")delete corrupt.bindings[0].native_role;
      await db.query(`UPDATE soul_activity_event SET detail_json=JSON_SET(detail_json,'$.run_json',?)
        WHERE event_type='dungeon.run.claimed' AND soul_id IN (?)`,[JSON.stringify(corrupt),f.events.map(e=>e.soul_id)]);
      await expect(claimDungeonRun(fixture,f.input,cohort)).rejects.toThrow();
      await expect(commitDungeonDispatch(fixture,{...f.input,run_constraint:run.run_constraint},cohort)).rejects.toThrow();
      expect(await states(f)).toEqual(Array(5).fill("issued"));
    }
  });
  test("internal preparation HTTP path binds persisted Luna consent through atomic dispatch to native values", async () => {
    const keys=["AI_MMO_SOUL_DUNGEON_ENABLED","SOUL_JEV_MODE","SOUL_JEV_COHORT"],old=keys.map(k=>process.env[k]);
    try {
      process.env.AI_MMO_SOUL_DUNGEON_ENABLED="1";process.env.SOUL_JEV_MODE="hybrid";
      process.env.SOUL_JEV_COHORT=[...cohort].join(",");
      const f=await approvedRun(), app=createContinuousLifeRoute(()=>fixture);
      const post=(path:string,input:unknown)=>app.request(path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(input)});
      const claimed=await post("/dungeon-preparations/claim",f.input);expect(claimed.status).toBe(200);
      const run:any=await claimed.json();expect(run.team_id).toBe(0);expect(run.execution_available).toBe(false);
      const input={...f.input,run_constraint:run.run_constraint};
      const response=await post("/dungeon-preparations/dispatch",input);expect(response.status).toBe(200);
      const transport:any=await response.json();expect(transport.boot_id).toBe(boot);
      expect(transport.native_execution_observed).toBe(false);expect(transport.members).toHaveLength(5);
      expect(transport.members.map((m:any)=>m.role_mask)).toEqual([2,4,8,8,8]);
      expect(await states(f)).toEqual(Array(5).fill("acknowledged"));
      expect((await post("/dungeon-preparations/dispatch",input)).status).toBe(409);
      const currentInput={boot_id:boot,run_id:transport.run_id,dispatch_id:transport.dispatch_id,
        lease_ids:transport.members.map((m:any)=>m.lease_id)};
      const before=await post("/dungeon-preparations/current",currentInput);
      expect((await before.json() as any).current).toBe(true);
      for(const patch of [{boot_id:crypto.randomUUID()},{run_id:crypto.randomUUID()},{dispatch_id:crypto.randomUUID()},
        {lease_ids:[...currentInput.lease_ids.slice(0,4),crypto.randomUUID()]}]) {
        const wrong=await post("/dungeon-preparations/current",{...currentInput,...patch});
        expect((await wrong.json() as any).current).toBe(false);
      }
      await db.query("UPDATE soul_activity_execution_lease SET state='expired' WHERE lease_id=?",[run.bindings[2].lease_id]);
      const terminal=await post("/dungeon-preparations/current",currentInput);
      expect((await terminal.json() as any).current).toBe(false);
      await db.query("UPDATE soul_activity_execution_lease SET state='acknowledged' WHERE lease_id=?",[run.bindings[2].lease_id]);
      await db.query("UPDATE soul_activity_plan SET state='cancelled' WHERE activity_id=?",[f.decisions[2].activity.activity_id]);
      const after=await post("/dungeon-preparations/current",currentInput);
      expect((await after.json() as any).current).toBe(false);
    } finally {keys.forEach((key,i)=>{if(old[i]===undefined)delete process.env[key];else process.env[key]=old[i];});}
  });
  test("encounter hydration uses latest persisted exact-five native reads without leases", async()=>{
    const f=await approvedRun(), now=Date.now()+1, store=new ContinuousLifeStore(fixture);
    const bodies=f.events.map(e=>e.soul_id+100);
    const events=f.events.map((e,i)=>({...e,event_id:crypto.randomUUID(),dedupe_key:crypto.randomUUID(),
      occurred_at_ms:now,observed_at_ms:now,payload:{dungeon_encounter_observation:{
        instance:{character_guid:bodies[i],actor_generation:7,native_generation:22+i,dungeon_id:6,map_id:36,
          instance_id:44,group_guid:55,actor_phase_mask:1,member_character_guids:bodies,
          native_role:["tank","healer","damage","damage","damage"][i],alive:true,in_combat:false,
          encounter_authority_available:false,gameplay_completion_observed:false,evidence_source:"native_dungeon_instance_membership"},
        target:{guid:"f130000284000064",entry:644,phase_mask:1,distance_yards:12,alive:true,hostile:true,
          attackable:true,evidence_source:"native_dungeon_hostile_creature"}}}}));
    for(const e of events) await store.ingest(e);
    // Outstanding preparation cannot be silently replaced with encounter consent.
    expect(await hydrateDungeonEncounterOffer(fixture,events[0],bodies[0],cohort,true,now)).toBeNull();
    await db.query("UPDATE soul_activity_plan SET state='cancelled' WHERE activity_id IN (?)",
      [f.decisions.map(d=>d.activity.activity_id)]);
    const offer=await hydrateDungeonEncounterOffer(fixture,events[0],bodies[0],cohort,true,now);
    if(now%120000<110000) {
      expect(offer?.members.map(m=>m.soul_id)).toEqual(events.map(e=>e.soul_id));
      expect(offer?.execution_available).toBe(false);
    } else expect(offer).toBeNull();
    expect(await states(f)).toEqual([]);
    await db.query("UPDATE dungeon_fixture_characters SET online=0 WHERE guid=?",[bodies[4]]);
    expect(await hydrateDungeonEncounterOffer(fixture,events[0],bodies[0],cohort,true,now)).toBeNull();
    await db.query("UPDATE dungeon_fixture_characters SET online=1 WHERE guid=?",[bodies[4]]);
    const changed={...events[4],event_id:crypto.randomUUID(),dedupe_key:crypto.randomUUID(),
      occurred_at_ms:now+1,observed_at_ms:now+1,payload:{}};
    await store.ingest(changed);
    expect(await hydrateDungeonEncounterOffer(fixture,events[0],bodies[0],cohort,true,now+1)).toBeNull();
  });
  test("expiry, restart and acknowledged attempts cannot be renewed or replayed", async () => {
    const f = await approvedRun(), run = await claimDungeonRun(fixture, f.input, cohort);
    await db.query("UPDATE soul_activity_execution_lease SET state='acknowledged' WHERE lease_id=?", [run.bindings[0]!.lease_id]);
    await expect(claimDungeonRun(fixture, f.input, cohort)).rejects.toThrow();
    const g = await approvedRun(), other = await claimDungeonRun(fixture, g.input, cohort);
    await db.query("UPDATE soul_activity_execution_lease SET expires_at=TIMESTAMPADD(SECOND,-1,NOW(3)) WHERE lease_id=?", [other.bindings[0]!.lease_id]);
    await expect(claimDungeonRun(fixture, g.input, cohort)).rejects.toThrow();
    await expect(commitDungeonDispatch(fixture, { ...g.input, run_constraint: other.run_constraint }, cohort)).rejects.toThrow();
    await db.query("UPDATE soul_native_runtime SET boot_id=? WHERE singleton=1", [crypto.randomUUID()]);
    await expect(claimDungeonRun(fixture, g.input, cohort)).rejects.toThrow();
    await expect(commitDungeonDispatch(fixture, { ...g.input, run_constraint: other.run_constraint }, cohort)).rejects.toThrow();
  });
});
