import "../test-env.ts";
import { beforeAll, afterAll, describe, test, expect } from "bun:test";
import mysql, { type Pool } from "mysql2/promise";
import { ContinuousLifeStore } from "./continuous-life-store.ts";
import { claimDuelPair, authorizeDuelPairDispatch, listDuelPairs } from "./continuous-duel-store.ts";
import { type DuelPeerObservation } from "./continuous-duel.ts";
import { type DuelPairLease } from "./continuous-duel-store.ts";
import {ingestNativeTime,inspectNativeTime} from './native-time.ts';
import {jevConfig} from '../jev.ts';

describe.skipIf(process.env.CONTINUOUS_DUEL_DB_TEST!=="1")('continuous duel real MySQL paired authority',()=>{
  const schema=`ai_mmo_duel_test_${crypto.randomUUID().replaceAll('-','')}`,boot=crypto.randomUUID();
  const cohort=new Set(Array.from({length:100},(_,i)=>i+1));
  let admin:Pool,db:Pool,fixture:Pool,created=false,nextSoul=0;
  beforeAll(async()=>{
    const config={host:process.env.MYSQL_HOST??'127.0.0.1',port:Number(process.env.MYSQL_PORT??3306),
      user:process.env.MYSQL_USER??'root',password:process.env.MYSQL_PASSWORD,connectionLimit:8,multipleStatements:true};
    admin=mysql.createPool(config);await admin.query(`CREATE DATABASE \`${schema}\``);created=true;
    db=mysql.createPool({...config,database:schema});
    for(const table of ['soul','soul_player_profile','soul_playerbot','soul_goal','soul_commitment','soul_commitment_participant',
      'soul_native_runtime','soul_native_actor_session','soul_duel_commitment','memory','soul_activity_event'])
      await db.query(`CREATE TABLE \`${table}\` LIKE ai_mmo.\`${table}\``);
    for(const name of ['040_continuous_soul_lives.sql','041_continuous_soul_execution_leases.sql','042_continuous_soul_runtime_indexes.sql'])
      await db.query((await Bun.file(new URL(`../../../sql/ai_mmo/${name}`,import.meta.url)).text()).replace('USE ai_mmo;',`USE \`${schema}\`;`));
    await db.query('CREATE TABLE duel_fixture_characters(guid BIGINT PRIMARY KEY,online TINYINT NOT NULL)');
    await db.query('INSERT INTO soul_native_runtime(singleton,boot_id,started_ms) VALUES(1,?,?)',[boot,Date.now()]);
    const rewrite=(sql:string)=>sql.replaceAll('acore_characters.characters','duel_fixture_characters');
    fixture=new Proxy(db,{get(target,key){
      if(key==='query')return(sql:string,args:any[])=>target.query(rewrite(sql),args);
      if(key==='execute')return(sql:string,args:any[])=>target.execute(rewrite(sql),args);
      if(key==='getConnection')return async()=>{
        const connection=await target.getConnection();return new Proxy(connection,{get(c,k){
          if(k==='execute')return(sql:string,args:any[])=>c.execute(rewrite(sql),args);
          const value=Reflect.get(c,k);return typeof value==='function'?value.bind(c):value;}});
      };
      const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
    }}) as Pool;
  },30000);
  afterAll(async()=>{
    if(db)await db.end();
    if(admin){if(created&&/^ai_mmo_duel_test_[a-f0-9]{32}$/.test(schema))await admin.query(`DROP DATABASE \`${schema}\``);await admin.end();}
  },30000);
  async function approvedPair(models=['gpt-5.6-luna','gpt-5.6-luna']) {
    const souls=[++nextSoul,++nextSoul],now=Date.now();
    const observations=souls.map((soul,i)=>({boot_id:boot,soul_id:soul,character_guid:soul+100,actor_generation:7,native_generation:9,
      peer_soul_id:souls[1-i]!,peer_character_guid:souls[1-i]!+100,peer_actor_generation:7,peer_native_generation:9,map_id:0,
      actor_phase_mask:1,peer_phase_mask:1,distance_yards:8,observed_at_ms:now,outdoor_solo_bot_pair:true,execution_available:true,
      evidence_source:'native_duel_peer'})) as [DuelPeerObservation,DuelPeerObservation];
    const decisions=[];
    for(let i=0;i<2;i++) {
      const soul=souls[i]!,observation=observations[i]!;
      await db.query(`INSERT INTO soul(id,creature_guid,creature_entry,name,persona_json,faction,spawn_zone)
        VALUES(?,?,1,'DuelFixture','{}','alliance','fixture')`,[soul,soul]);
      await db.query('INSERT INTO soul_playerbot(soul_id,character_guid,account_id,race,class,level) VALUES(?,?,1,1,1,20)',[soul,soul+100]);
      await db.query('INSERT INTO duel_fixture_characters VALUES(?,1)',[soul+100]);
      const event={event_id:crypto.randomUUID(),soul_id:soul,source:{kind:'native',identity:'worldserver.quest',boot_id:boot},
        dedupe_key:crypto.randomUUID(),kind:'quest.snapshot',actor_soul_id:soul,actor_generation:7,occurred_at_ms:now,observed_at_ms:now,
        audience:'self',authority:'observed',payload_version:1,payload:{duel_observations:[observation],available_adapters:['duel']}};
      const decision={decision_id:crypto.randomUUID(),disposition:'commit',motivation:{change:'revise',evidence:[event.event_id],
        state:{aspirations:[],concerns:[],preferences:[],uncertainties:[],summary:'Independently choose bounded practice.'}},
        relationships:[],speech:null,activity:{activity_id:crypto.randomUUID(),adapter:'duel',purpose:'Practice with this independently willing peer.',
          scope:{objective:'Bounded normal duel.',target_ids:[observation.peer_character_guid],participant_soul_ids:[observation.peer_soul_id],
            item_id:null,quantity:null,max_price_copper:null,constraints:[]},review_after_ms:30000,expires_after_ms:300000},
        attention:{routine_event_kinds:[],review_after_ms:30000},rationale:'Practice with this peer.',evidence:[event.event_id]};
      const store=new ContinuousLifeStore(fixture);await store.ingest(event);const claim=await store.claim('duel-fixture',soul);
      expect((await store.commit(claim!,decision,{model:models[i]})).committed).toBe(true);decisions.push(decision);
    }
    return {input:{boot_id:boot,observations},decisions};
  }
  function fresh(f:Awaited<ReturnType<typeof approvedPair>>) {
    return {...f.input,observations:f.input.observations.map(o=>({...o,observed_at_ms:Date.now()})) as [DuelPeerObservation,DuelPeerObservation]};
  }
  function terminals(pair:DuelPairLease,ended=Date.now()) {
    const requested=Math.max(...pair.bindings.map(b=>b.dispatchAuthorizedAtMs));
    const receipts=pair.bindings.map(b=>({pair_id:b.pairId,boot_id:b.bootId,lease_id:b.leaseId,peer_lease_id:b.peerLeaseId,
      character_guid:b.characterGuid,peer_character_guid:b.peerCharacterGuid,native_generation:b.nativeGeneration,
      peer_native_generation:b.peerNativeGeneration,map_id:b.mapId,actor_phase_mask:b.actorPhaseMask,peer_phase_mask:b.peerPhaseMask,
      expires_at_ms:b.expiresAtMs,admitted_at_ms:b.dispatchAuthorizedAtMs,requested_at_ms:requested,started_at_ms:requested,
      ended_at_ms:ended,phase:'completed',reason:'native_duel_damage_win',end_type:1,
      winner_character_guid:pair.bindings[0].characterGuid,arbiter_guid:'42',native_damage_finish:true,evidence_source:'native_duel_lifecycle'}));
    return pair.bindings.map((b,i)=>({event_id:crypto.randomUUID(),soul_id:b.soulId,
      source:{kind:'native',identity:'worldserver.quest',boot_id:b.bootId},dedupe_key:crypto.randomUUID(),kind:'duel.completed',
      actor_soul_id:b.soulId,actor_generation:b.actorGeneration,occurred_at_ms:ended,observed_at_ms:ended,
      authority:'observed',audience:'self',payload_version:1,payload:{execution_lease_id:b.leaseId,
        activity_id:b.activityId,activity_version:b.activityVersion,duel_receipt:receipts[i],peer_duel_receipt:receipts[1-i]}}));
  }
  test('v3 native time joins actual independent pair claims and both dispatch markers in MySQL',async()=>{
    const f=await approvedPair(),pair=await claimDuelPair(fixture,fresh(f),cohort);
    const authorized=await authorizeDuelPairDispatch(fixture,{...fresh(f),pair_id:pair.pair_id},cohort);
    const b=authorized.bindings[0],start=Math.ceil(Math.max(...authorized.bindings.map(x=>x.dispatchAuthorizedAtMs))/60000)*60000;
    // Isolated receipt fixture uses a completed-minute test clock; this neither
    // waits on nor mutates native gameplay and is not a live cast certificate.
    const r={format:'native-update-intervals-v3',boot_id:boot,soul_id:b.soulId,character_guid:b.characterGuid,
      actor_generation:b.actorGeneration,native_generation:b.nativeGeneration,start_ms:start,end_ms:start+60000,
      online_ms:2000,eligible_ms:1500,productive_navigation_ms:0,productive_casting_ms:500,productive_duel_casting_ms:500,
      discarded_samples:0,actions:[{kind:'duel_cast',adapter:'duel',lease_id:b.leaseId,peer_lease_id:b.peerLeaseId,
        pair_id:b.pairId,peer_native_generation:b.peerNativeGeneration,target_id:b.peerCharacterGuid,
        expires_at_ms:b.expiresAtMs,from_ms:start+100,to_ms:start+600,milliseconds:500}]};
    const config={...jevConfig(),mode:'hybrid' as const,samplePercent:0,cohort:[...cohort]},now=start+60001;
    const results=await Promise.all([ingestNativeTime(db,r,config,now),ingestNativeTime(db,r,config,now)]);
    expect(results[0].event_id).toBe(results[1].event_id);
    const measured=await inspectNativeTime(db,{bootId:boot,fromMs:start,toMs:start+60000,cohort:[...cohort]});
    expect(measured.observed_productive_duel_casting_hours).toBe(500/3600000);
    expect(measured.observed_productive_hours_lower_bound).toBe(500/3600000);
    expect(measured.lifecycle_certified).toBe(false);
    await expect(ingestNativeTime(db,{...r,actions:[{...r.actions[0],peer_native_generation:99}]},config,now)).rejects.toThrow('duel_pair');
    await db.query("DELETE FROM soul_activity_event WHERE event_type='duel.pair.dispatch_authorized' AND correlation_id=?",[b.peerLeaseId]);
    await expect(ingestNativeTime(db,r,config,now)).rejects.toThrow('duel_pair');
    const [events]=await db.query<any[]>("SELECT COUNT(*) n FROM soul_activity_event WHERE event_type='native.time.minute' AND soul_id=?",[b.soulId]);
    expect(Number(events[0].n)).toBe(1);
  });
  test('bilateral native receipts settle only each actual actor event; both independent reassessments and replay are atomic',async()=>{
    const f=await approvedPair(),pair=await claimDuelPair(fixture,fresh(f),cohort);
    const authorized=await authorizeDuelPairDispatch(fixture,{...fresh(f),pair_id:pair.pair_id},cohort);
    const events=terminals(authorized),store=new ContinuousLifeStore(fixture);
    await store.ingest(events[0]);
    const [one]=await db.query<any[]>('SELECT soul_id,state FROM soul_activity_execution_lease WHERE activity_id IN (?,?) ORDER BY soul_id',f.decisions.map(d=>d.activity.activity_id));
    expect(one.map(row=>row.state)).toEqual(['completed','acknowledged']);
    await store.ingest(events[1]);expect((await store.ingest(events[0])).duplicate).toBe(true);
    for(let i=0;i<2;i++) {
      const b=pair.bindings[i]!,reflection=await store.claim('duel-reassessment',b.soulId);
      expect(reflection?.event.event_id).toBe(events[i]!.event_id);
      const eventId=events[i]!.event_id;
      expect((await store.commit(reflection!,{...f.decisions[i]!,decision_id:crypto.randomUUID(),disposition:'wait',activity:null,
        motivation:{change:'retain',evidence:[eventId]},evidence:[eventId]},{model:'gpt-5.6-luna'})).committed).toBe(true);
    }
    const [states]=await db.query<any[]>('SELECT state FROM soul_activity_execution_lease WHERE activity_id IN (?,?)',f.decisions.map(d=>d.activity.activity_id));
    expect(states.map(row=>row.state)).toEqual(['completed','completed']);
  });
  test('invalid reciprocal proof and failed inbox insert roll back terminal state; simultaneous actor events do not deadlock',async()=>{
    const f=await approvedPair(),pair=await claimDuelPair(fixture,fresh(f),cohort);
    const authorized=await authorizeDuelPairDispatch(fixture,{...fresh(f),pair_id:pair.pair_id},cohort),events=terminals(authorized);
    const invalid=structuredClone(events[0]!);invalid.payload.peer_duel_receipt!.native_damage_finish=false;
    const store=new ContinuousLifeStore(fixture);await expect(store.ingest(invalid)).rejects.toThrow();
    const broken=new Proxy(fixture,{get(target,key){
      if(key==='getConnection')return async()=>{const c=await target.getConnection();return new Proxy(c,{get(connection,k){
        if(k==='execute')return(sql:string,args:any[])=>{if(sql.includes('INSERT INTO soul_event_inbox'))throw new Error('fixture inbox failure');return connection.execute(sql,args);};
        const v=Reflect.get(connection,k);return typeof v==='function'?v.bind(connection):v;}});};
      const v=Reflect.get(target,key);return typeof v==='function'?v.bind(target):v;}}) as Pool;
    await expect(new ContinuousLifeStore(broken).ingest(events[0])).rejects.toThrow();
    const [states]=await db.query<any[]>('SELECT state FROM soul_activity_execution_lease WHERE activity_id IN (?,?)',f.decisions.map(d=>d.activity.activity_id));
    expect(states.map(row=>row.state)).toEqual(['acknowledged','acknowledged']);
    await Promise.all(events.map(event=>store.ingest(event)));
    const [[count]]=await db.query<any[]>('SELECT COUNT(*) n FROM soul_event_inbox WHERE event_id IN (?,?)',events.map(event=>event.event_id));
    expect(Number(count.n)).toBe(2);
  });
  test('a new observed life generation fences original duel leases without fabricating a terminal outcome',async()=>{
    const f=await approvedPair(),pair=await claimDuelPair(fixture,fresh(f),cohort);
    const authorized=await authorizeDuelPairDispatch(fixture,{...fresh(f),pair_id:pair.pair_id},cohort),events=terminals(authorized);
    const store=new ContinuousLifeStore(fixture),b=pair.bindings[0]!,now=Date.now();
    await store.ingest({event_id:crypto.randomUUID(),soul_id:b.soulId,source:{kind:'native',identity:'worldserver.quest',boot_id:boot},
      dedupe_key:crypto.randomUUID(),kind:'quest.snapshot',actor_soul_id:b.soulId,actor_generation:b.actorGeneration+1,
      occurred_at_ms:now,observed_at_ms:now,audience:'self',authority:'observed',payload_version:1,payload:{available_adapters:[]}});
    await expect(store.ingest(events[0])).rejects.toThrow();
    const [[state]]=await db.query<any[]>('SELECT state,terminal_event_id FROM soul_activity_execution_lease WHERE lease_id=?',[b.leaseId]);
    expect(state).toEqual({state:'indeterminate',terminal_event_id:null});
  });
  test('contradictory terminal proof from the second actor cannot contradict the first native ledger',async()=>{
    const f=await approvedPair(),pair=await claimDuelPair(fixture,fresh(f),cohort);
    const authorized=await authorizeDuelPairDispatch(fixture,{...fresh(f),pair_id:pair.pair_id},cohort),events=terminals(authorized);
    const store=new ContinuousLifeStore(fixture);await store.ingest(events[0]);
    const changed=structuredClone(events[1]!);
    changed.payload.duel_receipt!.winner_character_guid=pair.bindings[1].characterGuid;
    changed.payload.peer_duel_receipt!.winner_character_guid=pair.bindings[1].characterGuid;
    await expect(store.ingest(changed)).rejects.toThrow();
    const [[state]]=await db.query<any[]>('SELECT state,terminal_event_id FROM soul_activity_execution_lease WHERE lease_id=?',[pair.bindings[1].leaseId]);
    expect(state).toEqual({state:'acknowledged',terminal_event_id:null});
    await store.ingest(events[1]);
  });
  test('opposite-order concurrent claims bind one immutable pair and two finite leases; dispatch is bilateral and one-shot',async()=>{
    const f=await approvedPair(),input=fresh(f);
    const candidates=await listDuelPairs(fixture,boot,cohort);
    expect(candidates.candidates.some(row=>row.soul_id===input.observations[0].soul_id && row.peer_soul_id===input.observations[1].soul_id)).toBe(true);
    const reverse={...input,observations:[input.observations[1],input.observations[0]] as [DuelPeerObservation,DuelPeerObservation]};
    const [a,b]=await Promise.all([claimDuelPair(fixture,input,cohort),claimDuelPair(fixture,reverse,cohort)]);
    expect(a).toEqual(b);expect(a.bindings[0].soulId).toBeLessThan(a.bindings[1].soulId);
    expect(a.bindings[0].expiresAtMs).toBe(a.bindings[1].expiresAtMs);
    expect(a.bindings[0].expiresAtMs-Date.now()).toBeLessThanOrEqual(120000);
    expect(a.bindings[0].peerLeaseId).toBe(a.bindings[1].leaseId);
    const [[count]]=await db.query<any[]>('SELECT COUNT(*) n FROM soul_activity_execution_lease WHERE activity_id IN (?,?)',f.decisions.map(d=>d.activity.activity_id));
    expect(Number(count.n)).toBe(2);
    expect((await listDuelPairs(fixture,boot,cohort)).candidates.some(row=>row.soul_id===input.observations[0].soul_id)).toBe(false);
    const dispatch={...fresh(f),pair_id:a.pair_id};
    const results=await Promise.allSettled([authorizeDuelPairDispatch(fixture,dispatch,cohort),authorizeDuelPairDispatch(fixture,dispatch,cohort)]);
    expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);expect(results.filter(r=>r.status==='rejected')).toHaveLength(1);
    const authorized=results.find(r=>r.status==='fulfilled')!;
    if(authorized.status!=='fulfilled')throw new Error('missing dispatch');
    for(const binding of authorized.value.bindings){expect(binding.dispatchAuthorizedAtMs).toBeGreaterThanOrEqual(binding.issuedAtMs);
      expect(binding.dispatchAuthorizedAtMs).toBeLessThan(binding.expiresAtMs);}
    expect(await claimDuelPair(fixture,fresh(f),cohort)).toEqual(a);
    const [states]=await db.query<any[]>('SELECT state FROM soul_activity_execution_lease WHERE activity_id IN (?,?)',f.decisions.map(d=>d.activity.activity_id));
    expect(states.map(row=>row.state)).toEqual(['acknowledged','acknowledged']);
  });
  test('JEV cannot originate either consent; no partial lease survives an unavailable peer',async()=>{
    const jev=await approvedPair(['gpt-5.6-luna','jev']);await expect(claimDuelPair(fixture,fresh(jev),cohort)).rejects.toThrow();
    const f=await approvedPair();await db.query('UPDATE duel_fixture_characters SET online=0 WHERE guid=?',[f.input.observations[1].character_guid]);
    await expect(claimDuelPair(fixture,fresh(f),cohort)).rejects.toThrow();
    const [[count]]=await db.query<any[]>('SELECT COUNT(*) n FROM soul_activity_execution_lease WHERE activity_id IN (?,?)',f.decisions.map(d=>d.activity.activity_id));
    expect(Number(count.n)).toBe(0);
  });
  test('cancellation before bilateral authorization denies both participants and leaves no permission marker',async()=>{
    const f=await approvedPair(),pair=await claimDuelPair(fixture,fresh(f),cohort);
    await db.query("UPDATE soul_activity_plan SET state='cancelled' WHERE activity_id=?",[f.decisions[1]!.activity.activity_id]);
    await expect(authorizeDuelPairDispatch(fixture,{...fresh(f),pair_id:pair.pair_id},cohort)).rejects.toThrow();
    const [states]=await db.query<any[]>('SELECT state FROM soul_activity_execution_lease WHERE activity_id IN (?,?)',f.decisions.map(d=>d.activity.activity_id));
    expect(states.map(row=>row.state)).toEqual(['issued','issued']);
    const [[count]]=await db.query<any[]>("SELECT COUNT(*) n FROM soul_activity_event WHERE event_type='duel.pair.dispatch_authorized' AND soul_id IN (?,?)",f.input.observations.map(o=>o.soul_id));
    expect(Number(count.n)).toBe(0);
    expect((await listDuelPairs(fixture,boot,cohort)).revocations.some(row=>row.lease_id===pair.bindings[1].leaseId)).toBe(true);
  });
  test('freshness, fixed cohort, generation, pair identity, original expiry and boot fence all deny changed authority',async()=>{
    const f=await approvedPair(),pair=await claimDuelPair(fixture,fresh(f),cohort);
    for(const change of [{observed_at_ms:Date.now()-5001},{native_generation:10},{actor_generation:8},
      {peer_native_generation:10},{peer_actor_generation:8},{map_id:1},{actor_phase_mask:3}]) {
      const input=fresh(f);Object.assign(input.observations[0],change);
      await expect(authorizeDuelPairDispatch(fixture,{...input,pair_id:pair.pair_id},cohort)).rejects.toThrow();
    }
    await expect(authorizeDuelPairDispatch(fixture,{...fresh(f),pair_id:crypto.randomUUID()},cohort)).rejects.toThrow();
    await expect(claimDuelPair(fixture,fresh(f),new Set(Array.from({length:100},(_,i)=>i+1001)))).rejects.toThrow();
    await db.query('UPDATE soul_activity_execution_lease SET expires_at=TIMESTAMPADD(SECOND,-1,NOW(3)) WHERE lease_id=?',[pair.bindings[0].leaseId]);
    await expect(claimDuelPair(fixture,fresh(f),cohort)).rejects.toThrow();
    await expect(authorizeDuelPairDispatch(fixture,{...fresh(f),pair_id:pair.pair_id},cohort)).rejects.toThrow();
    await db.query('UPDATE soul_native_runtime SET boot_id=? WHERE singleton=1',[crypto.randomUUID()]);
    await expect(claimDuelPair(fixture,fresh(f),cohort)).rejects.toThrow();
    await db.query('UPDATE soul_native_runtime SET boot_id=? WHERE singleton=1',[boot]);
  });
  test('failure inserting second dispatch marker rolls both acknowledgments back',async()=>{
    const f=await approvedPair(),pair=await claimDuelPair(fixture,fresh(f),cohort);let calls=0;
    const broken=new Proxy(fixture,{get(target,key){
      if(key==='getConnection')return async()=>{const c=await target.getConnection();return new Proxy(c,{get(connection,k){
        if(k==='execute')return(sql:string,args:any[])=>{
          if(sql.includes('INSERT INTO soul_activity_event')&&args[1]==='duel.pair.dispatch_authorized'&&++calls===2)
            throw new Error('fixture second marker failure');
          return connection.execute(sql,args);
        };
        const v=Reflect.get(connection,k);return typeof v==='function'?v.bind(connection):v;}});};
      const v=Reflect.get(target,key);return typeof v==='function'?v.bind(target):v;}}) as Pool;
    await expect(authorizeDuelPairDispatch(broken,{...fresh(f),pair_id:pair.pair_id},cohort)).rejects.toThrow();
    const [states]=await db.query<any[]>('SELECT state FROM soul_activity_execution_lease WHERE activity_id IN (?,?)',f.decisions.map(d=>d.activity.activity_id));
    expect(states.map(row=>row.state)).toEqual(['issued','issued']);
    const [[count]]=await db.query<any[]>("SELECT COUNT(*) n FROM soul_activity_event WHERE event_type='duel.pair.dispatch_authorized' AND soul_id IN (?,?)",f.input.observations.map(o=>o.soul_id));
    expect(Number(count.n)).toBe(0);
    expect((await authorizeDuelPairDispatch(fixture,{...fresh(f),pair_id:pair.pair_id},cohort)).pair_id).toBe(pair.pair_id);
  });
});
