import "../test-env.ts";
import {beforeAll,afterAll,describe,test,expect} from "bun:test";
import mysql,{type Pool} from "mysql2/promise";
import {ContinuousLifeStore} from "./continuous-life-store.ts";
import {claimPartyDeparture,authorizePartyDepartureDispatch} from "./party-departure-store.ts";
import {lifeJudgment} from "./judgment.ts";

describe.skipIf(process.env.PARTY_DEPARTURE_DB_TEST!=="1")('party departure real MySQL lifecycle',()=>{
  const schema=`ai_mmo_party_test_${crypto.randomUUID().replaceAll('-','')}`,boot=crypto.randomUUID();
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
    for(const name of ['040_continuous_soul_lives.sql','041_continuous_soul_execution_leases.sql','042_continuous_soul_runtime_indexes.sql','043_snapshot_history_seek.sql'])
      await db.query((await Bun.file(new URL(`../../../sql/ai_mmo/${name}`,import.meta.url)).text()).replace('USE ai_mmo;',`USE \`${schema}\`;`));
    await db.query('CREATE TABLE party_fixture_characters(guid BIGINT PRIMARY KEY,online TINYINT NOT NULL)');
    await db.query('CREATE TABLE party_fixture_queststatus(guid BIGINT,quest BIGINT,status INT,PRIMARY KEY(guid,quest))');
    await db.query('INSERT INTO soul_native_runtime(singleton,boot_id,started_ms) VALUES(1,?,?)',[boot,Date.now()]);
    const rewrite=(sql:string)=>sql.replaceAll('acore_characters.characters','party_fixture_characters')
      .replaceAll('acore_characters.character_queststatus','party_fixture_queststatus');
    fixture=new Proxy(db,{get(target,key){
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
    if(admin){if(created&&/^ai_mmo_party_test_[a-f0-9]{32}$/.test(schema))await admin.query(`DROP DATABASE \`${schema}\``);await admin.end();}
  },30000);
  async function approved(model='gpt-5.6-luna'){
    const soul=++nextSoul,guid=100+soul,now=Date.now();
    await db.query(`INSERT INTO soul(id,creature_guid,creature_entry,name,persona_json,faction,spawn_zone)
      VALUES(?,?,1,'PartyFixture','{}','alliance','fixture')`,[soul,soul]);
    await db.query('INSERT INTO soul_playerbot(soul_id,character_guid,account_id,race,class,level) VALUES(?,?,1,1,1,20)',[soul,guid]);
    await db.query('INSERT INTO party_fixture_characters VALUES(?,1)',[guid]);
    const origin={boot_id:boot,soul_id:soul,character_guid:guid,actor_generation:7,native_generation:9,group_guid:55,
      map_id:189,instance_id:88,phase_mask:1,member_count:5,lfg_party:true,deserter_possible:true,observed_at_ms:now,
      execution_available:true as const,evidence_source:'native_party_departure_opportunity' as const,
      travel:{map_id:0,instance_id:0 as const,x:10,y:20,z:30,orientation:1,method:'normal_native_entry_point' as const}};
    const event={event_id:crypto.randomUUID(),soul_id:soul,source:{kind:'native',identity:'worldserver.quest',boot_id:boot},
      dedupe_key:crypto.randomUUID(),kind:'quest.snapshot',actor_soul_id:soul,actor_generation:7,occurred_at_ms:now,observed_at_ms:now,
      audience:'self',authority:'observed',payload_version:1,payload:{party_departure:origin,available_adapters:['leave_party']}};
    const decision={decision_id:crypto.randomUUID(),disposition:'commit',motivation:{change:'revise',evidence:[event.event_id],
      state:{aspirations:[],concerns:[],preferences:[],uncertainties:[],summary:'Independently reconsider after leaving this party.'}},
      relationships:[],speech:null,activity:{activity_id:crypto.randomUUID(),adapter:'leave_party',purpose:'Leave my own membership and reassess.',
        scope:{objective:'Leave only my membership with normal entry-point return.',target_ids:[55],participant_soul_ids:[],item_id:null,
          quantity:null,max_price_copper:null,constraints:['normal_native_entry_point_travel','normal_native_deserter_penalty']},
        review_after_ms:5000,expires_after_ms:30000},attention:{routine_event_kinds:[],review_after_ms:5000},rationale:'Reassess after recovery.',evidence:[event.event_id]};
    const store=new ContinuousLifeStore(fixture);await store.ingest(event);const claim=await store.claim('party-fixture',soul);
    expect((await store.commit(claim!,decision,{model})).committed).toBe(true);
    const input={soul_id:soul,boot_id:boot,character_guid:guid,actor_generation:7,party_departure:{...origin,observed_at_ms:Date.now()}};
    return{store,input,event,origin,decision};
  }
  test('concurrent claims share one finite lease; authorization is one-shot; native arrival settles and reassesses',async()=>{
    const f=await approved();const [a,b]=await Promise.all([claimPartyDeparture(fixture,f.input,cohort),claimPartyDeparture(fixture,f.input,cohort)]);
    expect(a).toEqual(b);expect(a.expires_at_ms-Date.now()).toBeLessThanOrEqual(30000);
    const dispatch={...f.input,lease_id:a.lease_id};expect(await authorizePartyDepartureDispatch(fixture,dispatch,cohort)).toEqual(a);
    await expect(authorizePartyDepartureDispatch(fixture,dispatch,cohort)).rejects.toThrow();
    const [[lease]]=await db.query<any[]>('SELECT UNIX_TIMESTAMP(issued_at)*1000 issued FROM soul_activity_execution_lease WHERE lease_id=?',[a.lease_id]);
    const now=Date.now(),receipt={lease_id:a.lease_id,boot_id:boot,character_guid:f.input.character_guid,native_generation:9,group_guid:55,
      map_id:189,instance_id:88,phase_mask:1,member_count_before:5,member_count_after:4,admitted_at_ms:Number(lease.issued),
      departed_at_ms:now,expires_at_ms:a.expires_at_ms,phase:'completed',reason:'native_self_departure',own_membership_removed:true,
      peers_retained:true,travel:f.origin.travel,deserter_applied:true,arrival:{map_id:0,instance_id:0,x:10,y:20,z:30},evidence_source:'native_party_membership_transition'};
    const terminal={...f.event,event_id:crypto.randomUUID(),dedupe_key:crypto.randomUUID(),kind:'party.departed',occurred_at_ms:now,observed_at_ms:now,
      payload:{execution_lease_id:a.lease_id,activity_id:a.activity_id,activity_version:a.activity_version,party_departure_receipt:receipt}};
    await expect(f.store.ingest({...terminal,payload:{...terminal.payload,party_departure_receipt:{...receipt,arrival:{...receipt.arrival,x:13}}}})).rejects.toThrow();
    const [[before]]=await db.query<any[]>('SELECT state FROM soul_activity_execution_lease WHERE lease_id=?',[a.lease_id]);expect(before.state).toBe('acknowledged');
    await f.store.ingest(terminal);expect((await f.store.ingest(terminal)).duplicate).toBe(true);
    const [[after]]=await db.query<any[]>('SELECT state,terminal_event_id FROM soul_activity_execution_lease WHERE lease_id=?',[a.lease_id]);
    expect(after).toEqual({state:'completed',terminal_event_id:terminal.event_id});
    const reflection=await f.store.claim('party-reflection',f.input.soul_id);expect(reflection?.event.event_id).toBe(terminal.event_id);
    expect((await f.store.commit(reflection!,{...f.decision,decision_id:crypto.randomUUID(),disposition:'wait',activity:null,
      motivation:{change:'retain',evidence:[terminal.event_id]},evidence:[terminal.event_id]} ,{model:'gpt-5.6-luna'})).committed).toBe(true);
  });
  test('JEV cannot originate consent; stale body/cohort cannot claim; cancellation before authorization denies dispatch',async()=>{
    const jev=await approved('jev');await expect(claimPartyDeparture(fixture,jev.input,cohort)).rejects.toThrow();
    const f=await approved();await expect(claimPartyDeparture(fixture,{...f.input,party_departure:{...f.input.party_departure,group_guid:56}},cohort)).rejects.toThrow();
    await expect(claimPartyDeparture(fixture,f.input,new Set(Array.from({length:100},(_,i)=>i+1001)))).rejects.toThrow();
    const lease=await claimPartyDeparture(fixture,f.input,cohort);
    await db.query("UPDATE soul_activity_plan SET state='cancelled' WHERE activity_id=?",[lease.activity_id]);
    await expect(authorizePartyDepartureDispatch(fixture,{...f.input,lease_id:lease.lease_id},cohort)).rejects.toThrow();
    const [[row]]=await db.query<any[]>('SELECT state FROM soul_activity_execution_lease WHERE lease_id=?',[lease.lease_id]);expect(row.state).toBe('issued');
  });
  test('retained-motivation typed solo quest commits through real life locks to one finite lease without peer consent',async()=>{
    const f=await approved();
    await db.query("UPDATE soul_activity_plan SET state='cancelled' WHERE activity_id=?",[f.decision.activity.activity_id]);
    await db.query('UPDATE soul_life_state SET active_activity_id=NULL,state_version=state_version+1 WHERE soul_id=?',[f.input.soul_id]);
    await db.query('INSERT INTO party_fixture_queststatus VALUES(?,44,3)',[f.input.character_guid]);
    const observed={...f.event,event_id:crypto.randomUUID(),dedupe_key:crypto.randomUUID(),occurred_at_ms:Date.now(),observed_at_ms:Date.now(),
      payload:{eligible_target_ids:[44],available_adapters:['quest'],
        eligible_quests:[{id:44,title:'Fixture supplies',stage:'objectives_incomplete',progress_source:'persisted_quest_log'}],
        recovery:{map_id:0,instance_id:0,generation:7,home_map_id:0,native_generation:9,in_dungeon:false,grouped:false,can_return_home:false,at_home:true},
        quest_execution_constraints:{lease_window_ms:300000,reward_route_same_map_only:true,native_path_required:true,recovery_teleport_allowed:false}}};
    await f.store.ingest(observed);const claim=(await f.store.claim('typed-quest',f.input.soul_id))!;
    const selected=lifeJudgment(claim,crypto.randomUUID(),crypto.randomUUID())!.candidates.quest_44!.value!;
    expect((await f.store.commit(claim,selected,{model:'jev-1.13.0'})).committed).toBe(true);
    const input={soul_id:f.input.soul_id,boot_id:boot,character_guid:f.input.character_guid,actor_generation:7};
    await expect(f.store.claimQuestExecution({...input,actor_generation:8})).rejects.toThrow();
    await expect(f.store.claimQuestExecution({...input,character_guid:999999})).rejects.toThrow();
    const lease=await f.store.claimQuestExecution(input);
    expect(lease).toMatchObject({activity_id:selected.activity!.activity_id,target_id:44,adapter:'quest',accept_quest:false});
    expect(lease.expires_at_ms-Date.now()).toBeLessThanOrEqual(300000);
    await expect(f.store.claimQuestExecution(input)).rejects.toThrow();
    const [[count]]=await db.query<any[]>('SELECT COUNT(*) n FROM soul_activity_execution_lease WHERE activity_id=?',[lease.activity_id]);
    expect(Number(count.n)).toBe(1);
    const [[plan]]=await db.query<any[]>('SELECT scope_json,state FROM soul_activity_plan WHERE activity_id=?',[lease.activity_id]);
    expect(plan.state).toBe('active');
    expect((typeof plan.scope_json==='string'?JSON.parse(plan.scope_json):plan.scope_json).participant_soul_ids).toEqual([]);
  });
  test('expired/restarted leases are not reissued or dispatched',async()=>{
    const f=await approved(),lease=await claimPartyDeparture(fixture,f.input,cohort);
    await db.query('UPDATE soul_activity_execution_lease SET expires_at=TIMESTAMPADD(SECOND,-1,NOW(3)) WHERE lease_id=?',[lease.lease_id]);
    await expect(claimPartyDeparture(fixture,f.input,cohort)).rejects.toThrow();
    await expect(authorizePartyDepartureDispatch(fixture,{...f.input,lease_id:lease.lease_id},cohort)).rejects.toThrow();
    await db.query('UPDATE soul_native_runtime SET boot_id=? WHERE singleton=1',[crypto.randomUUID()]);
    await expect(claimPartyDeparture(fixture,f.input,cohort)).rejects.toThrow();
    await db.query('UPDATE soul_native_runtime SET boot_id=? WHERE singleton=1',[boot]);
  });
  test('due cohort review outranks a full page of unobserved wider-population bodies',async()=>{
    const f=await approved();
    await db.query("UPDATE soul_activity_plan SET state='cancelled' WHERE activity_id=?",[f.decision.activity.activity_id]);
    await db.query('UPDATE soul_attention_schedule SET review_at=TIMESTAMPADD(SECOND,-1,NOW(3)) WHERE soul_id=?',[f.input.soul_id]);
    for(let soul=1001;soul<=1021;soul++){
      await db.query('INSERT INTO soul_playerbot(soul_id,character_guid,account_id,race,class,level) VALUES(?,?,1,1,1,20)',[soul,soul+100]);
      await db.query('INSERT INTO party_fixture_characters VALUES(?,1)',[soul+100]);
    }
    const wider=await f.store.listQuestBootstrapCandidates(boot);
    expect(wider).toHaveLength(20);
    expect(wider.some(row=>row.soul_id===f.input.soul_id)).toBe(false);
    const prioritized=await f.store.listQuestBootstrapCandidates(boot,[f.input.soul_id]);
    expect(prioritized[0]?.soul_id).toBe(f.input.soul_id);
    expect(prioritized[0]?.due_cohort_review).toBe(true);
    expect(prioritized.filter(row=>row.soul_id!==f.input.soul_id).every(row=>row.due_cohort_review===undefined)).toBe(true);
    await db.query('UPDATE soul_attention_schedule SET review_at=TIMESTAMPADD(HOUR,1,NOW(3)) WHERE soul_id=?',[f.input.soul_id]);
    expect((await f.store.listQuestBootstrapCandidates(boot,[f.input.soul_id])).some(row=>row.soul_id===f.input.soul_id)).toBe(false);
  });
  test('due active quest review outranks cohort cold bootstrap without bypassing recent snapshots or protected adapters',async()=>{
    const f=await approved();
    await db.query("UPDATE soul_activity_plan SET adapter='quest' WHERE activity_id=?",[f.decision.activity.activity_id]);
    await db.query('UPDATE soul_attention_schedule SET review_at=TIMESTAMPADD(SECOND,-1,NOW(3)) WHERE soul_id=?',[f.input.soul_id]);
    await db.query('UPDATE soul_life_event SET occurred_at_ms=UNIX_TIMESTAMP(NOW(3))*1000-61000,observed_at_ms=UNIX_TIMESTAMP(NOW(3))*1000-61000 WHERE event_id=?',[f.event.event_id]);
    for(let soul=71;soul<=91;soul++){
      await db.query('INSERT INTO soul_playerbot(soul_id,character_guid,account_id,race,class,level) VALUES(?,?,1,1,1,20)',[soul,soul+100]);
      await db.query('INSERT INTO party_fixture_characters VALUES(?,1)',[soul+100]);
    }
    // Last selector member must remain eligible; the final binding belongs
    // to the pending-inbox boot guard, not to this actor's cohort predicate.
    const ids=[...cohort].filter(id=>id!==f.input.soul_id);ids.push(f.input.soul_id);
    const page=await f.store.listQuestBootstrapCandidates(boot,ids);
    expect(page[0]?.soul_id).toBe(f.input.soul_id);
    expect(page[0]?.due_cohort_review).toBe(true);
    expect(page.filter(row=>row.soul_id>=71).every(row=>row.due_cohort_review===undefined)).toBe(true);
    // A plan's own due review is not postponed by general routine attention.
    await db.query('UPDATE soul_attention_schedule SET review_at=TIMESTAMPADD(HOUR,1,NOW(3)) WHERE soul_id=?',[f.input.soul_id]);
    await db.query('UPDATE soul_activity_plan SET review_at=TIMESTAMPADD(HOUR,1,NOW(3)) WHERE activity_id=?',[f.decision.activity.activity_id]);
    expect((await f.store.listQuestBootstrapCandidates(boot,ids)).some(row=>row.soul_id===f.input.soul_id)).toBe(false);
    await db.query('UPDATE soul_activity_plan SET review_at=TIMESTAMPADD(SECOND,-1,NOW(3)) WHERE activity_id=?',[f.decision.activity.activity_id]);
    const planDue=await f.store.listQuestBootstrapCandidates(boot,ids);
    expect(planDue[0]?.soul_id).toBe(f.input.soul_id);
    expect(planDue[0]?.due_cohort_review).toBe(true);
    expect((await f.store.listQuestBootstrapCandidates(boot,ids.filter(id=>id!==f.input.soul_id))).some(row=>row.soul_id===f.input.soul_id)).toBe(false);
    await db.query("UPDATE soul_event_inbox SET state='pending' WHERE event_id=? AND soul_id=?",[f.event.event_id,f.input.soul_id]);
    expect((await f.store.listQuestBootstrapCandidates(boot,ids)).some(row=>row.soul_id===f.input.soul_id)).toBe(false);
    await db.query("UPDATE soul_event_inbox SET state='considered' WHERE event_id=? AND soul_id=?",[f.event.event_id,f.input.soul_id]);
    await db.query('UPDATE soul_life_event SET observed_at_ms=UNIX_TIMESTAMP(NOW(3))*1000 WHERE event_id=?',[f.event.event_id]);
    expect((await f.store.listQuestBootstrapCandidates(boot,ids)).some(row=>row.soul_id===f.input.soul_id)).toBe(false);
    await db.query('UPDATE soul_life_event SET occurred_at_ms=UNIX_TIMESTAMP(NOW(3))*1000-61000,observed_at_ms=UNIX_TIMESTAMP(NOW(3))*1000-61000 WHERE event_id=?',[f.event.event_id]);
    for(const adapter of ['duel','leave_party','return_home','leave_instance']){
      await db.query('UPDATE soul_activity_plan SET adapter=? WHERE activity_id=?',[adapter,f.decision.activity.activity_id]);
      expect((await f.store.listQuestBootstrapCandidates(boot,ids)).some(row=>row.soul_id===f.input.soul_id)).toBe(false);
    }
  });
  test('concurrent cohort lanes serialize one soul, progress another, preserve human priority and recover expired claims',async()=>{
    const f=await approved(),g=await approved();
    const fresh=(base:typeof f.event)=>({...base,event_id:crypto.randomUUID(),dedupe_key:crypto.randomUUID(),
      occurred_at_ms:Date.now(),observed_at_ms:Date.now()});
    const first=fresh(f.event),second=fresh(f.event);
    await f.store.ingest(first);await f.store.ingest(second);
    const ids=[...cohort];
    const claims=await Promise.all([new ContinuousLifeStore(fixture).claim('lane-a',undefined,ids),
      new ContinuousLifeStore(fixture).claim('lane-b',undefined,ids)]);
    const active=claims.filter(claim=>claim!==null);
    expect(active).toHaveLength(1);
    expect(active[0]!.event.soul_id).toBe(f.input.soul_id);
    const third=fresh(g.event);await g.store.ingest(third);
    const peer=await new ContinuousLifeStore(fixture).claim('lane-c',undefined,ids);
    expect(peer?.event.soul_id).toBe(g.input.soul_id);
    const [[counts]]=await db.query<any[]>("SELECT MAX(n) maximum FROM (SELECT COUNT(*) n FROM soul_event_inbox WHERE state='claimed' GROUP BY soul_id) owners");
    expect(Number(counts.maximum)).toBe(1);
    await db.query('UPDATE soul_event_inbox SET lease_until=TIMESTAMPADD(SECOND,-1,NOW(3)) WHERE inbox_id=?',[active[0]!.inbox_id]);
    const recovered=await new ContinuousLifeStore(fixture).claim('lane-restart',undefined,ids);
    expect(recovered?.event.soul_id).toBe(f.input.soul_id);
    expect(recovered?.claim_token).not.toBe(active[0]!.claim_token);
    await expect(f.store.commit(active[0]!,{...f.decision,decision_id:crypto.randomUUID(),disposition:'wait',activity:null,
      motivation:{change:'retain',evidence:[active[0]!.event.event_id]},evidence:[active[0]!.event.event_id]},
      {model:'gpt-5.6-luna'})).rejects.toThrow('claim_not_current');
    const h=await approved(),snapshot=fresh(h.event);await h.store.ingest(snapshot);
    const human={...fresh(h.event),source:{kind:'human',identity:'synthetic-fixture',boot_id:boot},
      kind:'chat.received',actor_soul_id:null,actor_generation:null,audience:'private',payload:{text:'Synthetic greeting.'}};
    await h.store.ingest(human);
    expect(await new ContinuousLifeStore(fixture).claim('native-only',h.input.soul_id,ids)).toBeNull();
    const dialogue=await new ContinuousLifeStore(fixture).claim('dialogue',h.input.soul_id);
    expect(dialogue?.event.event_id).toBe(human.event_id);
    expect(await new ContinuousLifeStore(fixture).claim('invalid-cohort',undefined,[h.input.soul_id])).toBeNull();
    expect(await new ContinuousLifeStore(fixture).claim('outside',h.input.soul_id,Array.from({length:100},(_,i)=>i+2001))).toBeNull();
  });
});
