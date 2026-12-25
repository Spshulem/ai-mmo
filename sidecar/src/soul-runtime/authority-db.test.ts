import '../test-env.ts';
import {afterAll,beforeAll,describe,expect,test} from 'bun:test';
import mysql,{type Pool} from 'mysql2/promise';
import {createAuthorityRoute as authorityRoute} from './authority-route.ts';
import {CURRENT_NATIVE_BODY_SQL,readCurrentNativeBody} from './current-native-body.ts';
import {inspectAuthority} from './authority-inspector.ts';
import {digest} from './authority.ts';
import {ContinuousLifeStore} from './continuous-life-store.ts';
import type {completeStructured} from '../llm.ts';
import {ModelBudgetExceededError,reserveModelBudget} from '../model-budget.ts';
import type {AuctionSnapshot} from '../owned-auction-receipt.ts';
import {inspectGameplayCoverage} from './gameplay-coverage.ts';
import type {PurchaseSnapshot} from './auction-purchase.ts';
import type {PickupSnapshot} from './auction-pickup.ts';
import {chatSnapshot} from './chat-delivery.ts';
import {inspectCoordinationFollows} from './coordination-follow.ts';
import {inspectCoordinationAttacks} from './coordination-attack.ts';

// Exercise the real native-body query against an owned character fixture,
// never a real realm row or a fabricated legacy session registration.
const createAuthorityRoute:typeof authorityRoute=(...args)=>{
  args[6]=async(db,soul,body)=>readCurrentNativeBody({execute:((sql:string,values:any[])=>{
    if(sql!==CURRENT_NATIVE_BODY_SQL)throw new Error('unexpected_native_fixture_query');
    return db.execute(sql.replace('acore_characters.characters','authority_native_body_fixture'),values);
  }) as any},soul,body);
  return authorityRoute(...args);
};

// Opt-in remote integration suite. Copies TABLE STRUCTURE, never realm rows.
// All mutations occur in a randomly named test database that this process owns.
describe.skipIf(process.env.AUTHORITY_DB_TEST!=='1')('authority MySQL lifecycle',()=>{
  const schema=`ai_mmo_authority_test_${crypto.randomUUID().replaceAll('-','')}`;
  let admin:Pool,db:Pool,created=false;
  beforeAll(async()=>{
    const config={host:process.env.MYSQL_HOST??'127.0.0.1',port:Number(process.env.MYSQL_PORT??3306),
      user:process.env.MYSQL_USER??'root',password:process.env.MYSQL_PASSWORD,connectionLimit:8};
    admin=mysql.createPool(config);
    await admin.query(`CREATE DATABASE \`${schema}\``);created=true;
    db=mysql.createPool({...config,database:schema});
    for(const table of ['soul','soul_player_profile','soul_playerbot','soul_goal','memory','soul_commitment',
      'soul_commitment_participant','soul_commitment_event','soul_world_event','soul_native_runtime',
      'soul_native_actor_session','soul_life_state','soul_life_event','soul_event_inbox',
      'soul_motivation_revision','soul_relationship_revision','soul_activity_plan','soul_activity_event',
      'soul_activity_execution_lease','soul_refusal_context','soul_attention_schedule','soul_life_decision','model_budget_daily'])
      await db.query(`CREATE TABLE \`${table}\` LIKE ai_mmo.\`${table}\``);
    const migration=await Bun.file(process.env.AUTHORITY_MIGRATION_PATH??new URL('../../../sql/ai_mmo/039_soul_decision_authority.sql',import.meta.url)).text();
    await db.query(migration);
    await db.query('CREATE TABLE authority_native_body_fixture(guid BIGINT UNSIGNED PRIMARY KEY,online TINYINT NOT NULL)');
    await db.query("INSERT INTO soul(id,creature_guid,creature_entry,name,persona_json,faction,spawn_zone) VALUES(1,1,1,'AuthorityFixture',?,'alliance','fixture')",[JSON.stringify({vibe:'cautious'})]);
    // Derive required mapping defaults from native schema; no live character is used.
    await db.query("INSERT INTO soul_playerbot(soul_id,character_guid,account_id,race,class) VALUES(1,101,1,1,1)");
    await db.query(`INSERT INTO soul_player_profile(soul_id,fictional_region,timezone_name,age_band,
      fictional_occupation,life_context,play_schedule_json,preferred_content_json,preferred_roles_json,
      skill_level,chat_style,chat_cadence,rp_intensity,social_openness,helpfulness,competitiveness,generator_version,generation_seed)
      VALUES(1,'fixture','Etc/UTC','25_34','fixture','fixture','[]','["professions","pvp"]','["tank"]',
      'experienced','fixture','quiet',0,40,50,68,'living-player-v1','fixture')`);
  },30_000);
  afterAll(async()=>{
    if(db)await db.end();
    if(admin){if(created&&/^ai_mmo_authority_test_[a-f0-9]{32}$/.test(schema))await admin.query(`DROP DATABASE \`${schema}\``);await admin.end();}
  },30_000);
  const request=(id=crypto.randomUUID())=>({decision_id:id,character_guid:101,player_guid:202,
    channel:'whisper',message:'Would you invite me?',snapshot:'session1|alive|solo',context:'No current activity verified.',
    options:[{action:'invite',description:'Attempt a party invitation to this player'}]});
  const post=(app:ReturnType<typeof createAuthorityRoute>,path:string,body:unknown)=>app.request(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const infer=(choice='accept')=>(async()=>({parsed:{choice,action:choice==='accept'?'invite':null,say:choice==='accept'?'I can try inviting you.':'Not right now.',reason:'current preference'},tokensIn:12,tokensOut:8})) as typeof completeStructured;
  const nativeBody=async(boot:string,now:number)=>{
    await db.query('INSERT INTO authority_native_body_fixture(guid,online) VALUES(101,1) ON DUPLICATE KEY UPDATE online=1');
    await db.query("DELETE FROM soul_life_event WHERE dedupe_key LIKE 'authority-body-fixture:%'");
    await db.query(`INSERT INTO soul_native_runtime(singleton,boot_id,started_ms) VALUES(1,?,?)
      ON DUPLICATE KEY UPDATE boot_id=VALUES(boot_id),started_ms=VALUES(started_ms)`,[boot,now-20000]);
    const id=crypto.randomUUID(),payload={recovery:{map_id:0,instance_id:0,generation:3,native_generation:7,
      home_map_id:0,in_dungeon:false,grouped:false,can_return_home:true,at_home:true},
      dungeon_observation:{character_guid:101,actor_generation:3,native_generation:7}};
    await db.query(`INSERT INTO soul_life_event(event_id,source_kind,source_identity,source_boot_id,dedupe_key,
      event_kind,actor_soul_id,actor_generation,occurred_at_ms,observed_at_ms,audience,authority,
      payload_version,payload_hash,payload_json) VALUES(?,'native','worldserver.quest',?,?,'quest.snapshot',1,3,?,?,'self','observed',1,?,?)`,
      [id,boot,'authority-body-fixture:'+boot,now,now,digest(payload),JSON.stringify(payload)]);
    const [[legacy]]=await db.query<any[]>('SELECT COUNT(*) n FROM soul_native_actor_session WHERE soul_id=1');
    expect(Number(legacy.n)).toBe(0);
  };
  test('coordination claim returns its exact durable one-use native deadline',async()=>{
    const id=crypto.randomUUID(),q={...request(id),channel:'party',message:'Attack my target',
      snapshot:'original-group|native-body-boot-target-scope',
      options:[{action:'coordinate',description:'One exact observed leader-target attempt'}]};
    const result={choice:'accept',action:'coordinate',say:'I can try that target.',reason:'fixture independent choice'};
    try{
      await db.execute(`INSERT INTO soul_authority_decision(decision_id,soul_id,character_guid,player_guid,
        request_hash,snapshot_hash,request_json,result_json,state,deadline)
        VALUES(?,1,101,202,?,?,?,?,'ready',TIMESTAMPADD(SECOND,15,NOW(3)))`,
        [id,digest(q),digest(q.snapshot),JSON.stringify(q),JSON.stringify(result)]);
      const app=createAuthorityRoute(()=>db,(async()=>{throw Error('claim must not infer')}) as typeof completeStructured);
      const claim={decision_id:id,character_guid:101,player_guid:202,snapshot:q.snapshot};
      expect((await post(app,'/claim',{...claim,snapshot:'other-native-target'})).status).toBe(409);
      const response=await post(app,'/claim',claim);expect(response.status).toBe(200);
      const value=await response.json() as {expires_at_ms:number;action:string};
      const [[row]]=await db.query<any[]>('SELECT state,UNIX_TIMESTAMP(deadline)*1000 expires_ms,UNIX_TIMESTAMP(NOW(3))*1000 now_ms FROM soul_authority_decision WHERE decision_id=?',[id]);
      expect(value.action).toBe('coordinate');expect(row.state).toBe('claimed');
      expect(value.expires_at_ms).toBe(Number(row.expires_ms));
      expect(value.expires_at_ms-Number(row.now_ms)).toBeGreaterThan(40000);
      expect(value.expires_at_ms-Number(row.now_ms)).toBeLessThanOrEqual(45000);
      expect((await post(app,'/claim',claim)).status).toBe(409);
    }finally{await db.execute('DELETE FROM soul_authority_decision WHERE decision_id=?',[id]);}
  });
  test('native agreed follow atomically survives dispatch races, retry and own inbox failure',async()=>{
    const settings={SOUL_JEV_MODE:process.env.SOUL_JEV_MODE,SOUL_JEV_COHORT:process.env.SOUL_JEV_COHORT,
      SOUL_JEV_SAMPLE_PERCENT:process.env.SOUL_JEV_SAMPLE_PERCENT};
    const id=crypto.randomUUID(),boot=crypto.randomUUID(),now=Date.now(),reassessment=crypto.randomUUID();
    const snapshot=`${boot}:101:7:202:8:0:0:1:1:18446744073709551614:202:do follow`;
    const q={...request(id),channel:'party',message:'Follow me',snapshot:'original-callout|'+snapshot,
      options:[{action:'coordinate',description:'Attempt one observed follow'}]};
    const w={format:'native-consented-follow-arrival-v1',decision_id:id,boot_id:boot,snapshot,character_guid:101,
      player_guid:202,native_generation:7,peer_native_generation:8,actor_generation:3,target_guid:'202',
      observed_at_ms:now-3000,started_at_ms:now-2000,arrived_at_ms:now-1000,expires_at_ms:now+43000,
      initial_distance:20,final_distance:9,actor_displacement:11,spline_id:900};
    try{
      process.env.SOUL_JEV_MODE='hybrid';process.env.SOUL_JEV_SAMPLE_PERCENT='0';
      process.env.SOUL_JEV_COHORT=Array.from({length:100},(_,i)=>i+1).join(',');
      await nativeBody(boot,now);
      await db.execute(`INSERT INTO soul_authority_decision(decision_id,soul_id,character_guid,player_guid,
        request_hash,snapshot_hash,request_json,result_json,state,created_at,deadline)
        VALUES(?,1,101,202,?,?,?,?,'claimed',FROM_UNIXTIME(?/1000),FROM_UNIXTIME(?/1000))`,
        [id,digest(q),digest(q.snapshot),JSON.stringify(q),JSON.stringify({choice:'accept',action:'coordinate',say:'I can try.',reason:'own choice'}),now-2900,w.expires_at_ms]);
      const app=createAuthorityRoute(()=>db,(async()=>{throw Error('evidence must not infer')}) as typeof completeStructured);
      const send=(witness=w)=>post(app,'/coordination-follow',{decision_id:id,character_guid:101,player_guid:202,native_witness:witness});
      expect((await send({...w,boot_id:crypto.randomUUID()})).status).toBe(409);
      expect((await send({...w,expires_at_ms:w.expires_at_ms+1})).status).toBe(409);
      await db.query(`CREATE TRIGGER coordination_follow_fixture_failure BEFORE INSERT ON soul_event_inbox
        FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='fixture follow inbox failure'`);
      expect((await send()).status).toBe(500);
      const [[rolled]]=await db.query<any[]>('SELECT state,result_json FROM soul_authority_decision WHERE decision_id=?',[id]);
      expect(rolled.state).toBe('claimed');
      expect((typeof rolled.result_json==='string'?JSON.parse(rolled.result_json):rolled.result_json).native_follow).toBeUndefined();
      await db.query('DROP TRIGGER coordination_follow_fixture_failure');
      const replies=await Promise.all([send(),send()]);expect(replies.map(r=>r.status)).toEqual([200,200]);
      expect(await(await send()).json()).toMatchObject({already_recorded:true,native_follow_verified:true});
      expect((await send({...w,arrived_at_ms:w.arrived_at_ms+1})).status).toBe(409);
      expect(await(await post(app,'/receipt',{decision_id:id,character_guid:101,player_guid:202,outcome:'rejected'})).json()).toMatchObject({recorded:false});
      const window={fromMs:now-4000,toMs:Date.now()+1000,bootId:boot,cohort:[1]};
      expect(await inspectCoordinationFollows(db,window)).toMatchObject({native_follow_arrivals:1,grounded_action_links:0});
      const [events]=await db.query<any[]>(`SELECT e.event_id,i.inbox_id FROM soul_life_event e JOIN soul_event_inbox i
        ON i.event_id=e.event_id AND i.soul_id=1 WHERE e.source_identity='authority.coordination_follow' AND e.source_boot_id=?`,[id]);
      expect(events).toHaveLength(1);const event=events[0],result={evidence:[event.event_id]};
      await db.query(`INSERT INTO soul_life_decision(decision_id,soul_id,inbox_id,trigger_event_id,
        expected_state_version,expected_motivation_version,result_json,result_hash,state,model,committed_at)
        VALUES(?,1,?,?,0,0,?,?,'committed','gpt-5.6-luna',NOW(3))`,
        [reassessment,event.inbox_id,event.event_id,JSON.stringify(result),digest(result)]);
      expect((await inspectCoordinationFollows(db,window)).grounded_action_links).toBe(1);
      await db.query("UPDATE soul_life_decision SET model='typed-fixture' WHERE decision_id=?",[reassessment]);
      expect((await inspectCoordinationFollows(db,window)).grounded_action_links).toBe(0);
    }finally{
      await db.query('DROP TRIGGER IF EXISTS coordination_follow_fixture_failure');
      await db.query('DELETE FROM soul_life_decision WHERE decision_id=?',[reassessment]);
      await db.execute(`DELETE i FROM soul_event_inbox i JOIN soul_life_event e ON e.event_id=i.event_id
        WHERE e.source_identity='authority.coordination_follow' AND e.source_boot_id=?`,[id]);
      await db.execute("DELETE FROM soul_life_event WHERE source_identity='authority.coordination_follow' AND source_boot_id=?",[id]);
      await db.execute('DELETE FROM soul_authority_decision WHERE decision_id=?',[id]);
      for(const [key,value] of Object.entries(settings)){if(value===undefined)delete process.env[key];else process.env[key]=value;}
    }
  });
  test('native agreed attack atomically survives dispatch races, retry and own inbox failure',async()=>{
    const settings={SOUL_JEV_MODE:process.env.SOUL_JEV_MODE,SOUL_JEV_COHORT:process.env.SOUL_JEV_COHORT,
      SOUL_JEV_SAMPLE_PERCENT:process.env.SOUL_JEV_SAMPLE_PERCENT};
    const id=crypto.randomUUID(),boot=crypto.randomUUID(),now=Date.now(),reassessment=crypto.randomUUID();
    const snapshot=`${boot}:101:7:202:8:0:0:1:1:18446744073709551614:202:do attack my target`;
    const q={...request(id),channel:'party',message:'Attack my target',snapshot:'original-callout|'+snapshot,
      options:[{action:'coordinate',description:'Attempt one observed attack'}]};
    const w={format:'native-consented-target-damage-v1',decision_id:id,boot_id:boot,snapshot,character_guid:101,
      player_guid:202,native_generation:7,peer_native_generation:8,actor_generation:3,target_guid:'202',
      observed_at_ms:now-3000,started_at_ms:now-2000,damage_at_ms:now-1000,expires_at_ms:now+43000,
      health_before:100,health_after:90,damage:10,spell_id:0,cast_after_dispatch_ms:0,impact_elapsed_ms:1000,source:'native_weapon_health_loss'};
    try{
      process.env.SOUL_JEV_MODE='hybrid';process.env.SOUL_JEV_SAMPLE_PERCENT='0';
      process.env.SOUL_JEV_COHORT=Array.from({length:100},(_,i)=>i+1).join(',');
      await nativeBody(boot,now);
      await db.execute(`INSERT INTO soul_authority_decision(decision_id,soul_id,character_guid,player_guid,
        request_hash,snapshot_hash,request_json,result_json,state,created_at,deadline)
        VALUES(?,1,101,202,?,?,?,?,'claimed',FROM_UNIXTIME(?/1000),FROM_UNIXTIME(?/1000))`,
        [id,digest(q),digest(q.snapshot),JSON.stringify(q),JSON.stringify({choice:'accept',action:'coordinate',say:'I can try.',reason:'own choice'}),now-2900,w.expires_at_ms]);
      const app=createAuthorityRoute(()=>db,(async()=>{throw Error('evidence must not infer')}) as typeof completeStructured);
      const send=(witness=w)=>post(app,'/coordination-attack',{decision_id:id,character_guid:101,player_guid:202,native_witness:witness});
      expect((await send({...w,boot_id:crypto.randomUUID()})).status).toBe(409);
      expect((await send({...w,expires_at_ms:w.expires_at_ms+1})).status).toBe(409);
      await db.query(`CREATE TRIGGER coordination_attack_fixture_failure BEFORE INSERT ON soul_event_inbox
        FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='fixture attack inbox failure'`);
      expect((await send()).status).toBe(500);
      const [[rolled]]=await db.query<any[]>('SELECT state,result_json FROM soul_authority_decision WHERE decision_id=?',[id]);
      expect(rolled.state).toBe('claimed');
      expect((typeof rolled.result_json==='string'?JSON.parse(rolled.result_json):rolled.result_json).native_attack).toBeUndefined();
      await db.query('DROP TRIGGER coordination_attack_fixture_failure');
      const replies=await Promise.all([send(),send()]);expect(replies.map(r=>r.status)).toEqual([200,200]);
      expect(await(await send()).json()).toMatchObject({already_recorded:true,native_attack_verified:true});
      expect((await send({...w,damage_at_ms:w.damage_at_ms+1})).status).toBe(409);
      expect(await(await post(app,'/receipt',{decision_id:id,character_guid:101,player_guid:202,outcome:'rejected'})).json()).toMatchObject({recorded:false});
      const window={fromMs:now-4000,toMs:Date.now()+1000,bootId:boot,cohort:[1]};
      expect(await inspectCoordinationAttacks(db,window)).toMatchObject({native_target_impacts:1,grounded_action_links:0});
      const [events]=await db.query<any[]>(`SELECT e.event_id,i.inbox_id FROM soul_life_event e JOIN soul_event_inbox i
        ON i.event_id=e.event_id AND i.soul_id=1 WHERE e.source_identity='authority.coordination_attack' AND e.source_boot_id=?`,[id]);
      expect(events).toHaveLength(1);const event=events[0],result={evidence:[event.event_id]};
      await db.query(`INSERT INTO soul_life_decision(decision_id,soul_id,inbox_id,trigger_event_id,
        expected_state_version,expected_motivation_version,result_json,result_hash,state,model,committed_at)
        VALUES(?,1,?,?,0,0,?,?,'committed','gpt-5.6-luna',NOW(3))`,
        [reassessment,event.inbox_id,event.event_id,JSON.stringify(result),digest(result)]);
      expect((await inspectCoordinationAttacks(db,window)).grounded_action_links).toBe(1);
      await db.query("UPDATE soul_life_decision SET model='typed-fixture' WHERE decision_id=?",[reassessment]);
      expect((await inspectCoordinationAttacks(db,window)).grounded_action_links).toBe(0);
    }finally{
      await db.query('DROP TRIGGER IF EXISTS coordination_attack_fixture_failure');
      await db.query('DELETE FROM soul_life_decision WHERE decision_id=?',[reassessment]);
      await db.execute(`DELETE i FROM soul_event_inbox i JOIN soul_life_event e ON e.event_id=i.event_id
        WHERE e.source_identity='authority.coordination_attack' AND e.source_boot_id=?`,[id]);
      await db.execute("DELETE FROM soul_life_event WHERE source_identity='authority.coordination_attack' AND source_boot_id=?",[id]);
      await db.execute('DELETE FROM soul_authority_decision WHERE decision_id=?',[id]);
      for(const [key,value] of Object.entries(settings)){if(value===undefined)delete process.env[key];else process.env[key]=value;}
    }
  });
  test('native listing origin, committed custody and own inbox are atomic without legacy enrollment',async()=>{
    const settings={SOUL_JEV_MODE:process.env.SOUL_JEV_MODE,SOUL_JEV_COHORT:process.env.SOUL_JEV_COHORT,
      SOUL_JEV_SAMPLE_PERCENT:process.env.SOUL_JEV_SAMPLE_PERCENT};
    const id=crypto.randomUUID(),reassessmentId=crypto.randomUUID(),boot=crypto.randomUUID(),now=Math.floor(Date.now()/1000)-5;
    const journal={decision_id:id,source:'native_loot_event',owner:101,item:9020,entry:2589,count:2,
      bid:40,buyout:80,observed_at:now-10,attempt_at:now,money_before:2000,
      native_origin:{source:'native_loot_body',boot_id:boot,character_guid:101,actor_generation:3,
        native_generation:7,observed_at_ms:(now-10)*1000}};
    const q={decision_id:id,character_guid:101,player_guid:101,channel:'activity',
      snapshot:`101|9020|2|255|23|${now-10}|40|80|2000|90|scope`,
      economic_observation:{source:'native_loot_and_inventory',item_id:2589,stack_count:2,wallet_copper:2000,retained_count:40}};
    const snapshot:AuctionSnapshot={now:now+5,nowMs:Date.now(),sellerWalletCopper:null,
      auctions:[{id:9030,itemguid:9020,itemowner:101,startbid:40,buyoutprice:80,deposit:10}],
      item:{guid:9020,owner_guid:101,itemEntry:2589,count:2},inventoryOwners:[],mails:[],attachments:[]};
    const witness={format:'native-auction-listing-v1',evidence_source:'native_auction_sell_item',boot_id:boot,
      character_guid:101,actor_generation:3,native_generation:7,observed_at_ms:now*1000+500,
      auction_id:9030,item_guid:9020,item_id:2589,quantity:2,bid_copper:40,buyout_copper:80,
      deposit_copper:10,wallet_before_copper:2000,wallet_after_copper:1990,durability_verified:false};
    try{
      process.env.SOUL_JEV_MODE='hybrid';process.env.SOUL_JEV_SAMPLE_PERCENT='0';
      process.env.SOUL_JEV_COHORT=Array.from({length:100},(_,i)=>i+1).join(',');
      await nativeBody(boot,Date.now());
      await db.execute(`INSERT INTO soul_authority_decision(decision_id,soul_id,character_guid,player_guid,
        request_hash,snapshot_hash,request_json,result_json,state,created_at,deadline)
        VALUES(?,1,101,101,?,?,?,?,'observed',FROM_UNIXTIME(?),NOW(3))`,
        [id,digest(q),digest(q.snapshot),JSON.stringify(q),JSON.stringify({choice:'accept',action:'list_auction',dispatch_outcome:'issued'}),now]);
      const app=createAuthorityRoute(()=>db,(async()=>{throw Error('listing evidence must not infer')}) as typeof completeStructured,
        undefined,async()=>snapshot);
      const send=(w=witness,j:any=journal)=>post(app,'/auction-reconcile',{intent_json:JSON.stringify(j),native_listing:w});
      expect(await(await send()).json()).toMatchObject({recorded:false,phase:'listing_wallet_persistence_unconfirmed'});
      expect((await send({...witness,boot_id:crypto.randomUUID()})).status).toBe(409);
      expect((await send({...witness,item_guid:9021})).status).toBe(409);
      expect((await send(witness,{...journal,native_origin:undefined})).status).toBe(409);
      snapshot.sellerWalletCopper=1990;
      await db.query(`CREATE TRIGGER auction_listing_fixture_failure BEFORE INSERT ON soul_event_inbox
        FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='fixture listing inbox failure'`);
      expect((await send()).status).toBe(500);
      const [[rolledBack]]=await db.query<any[]>('SELECT result_json FROM soul_authority_decision WHERE decision_id=?',[id]);
      const value=typeof rolledBack.result_json==='string'?JSON.parse(rolledBack.result_json):rolledBack.result_json;
      expect(value.auction_native_listing).toBeUndefined();expect(value.auction_phase).toBeUndefined();
      await db.query('DROP TRIGGER auction_listing_fixture_failure');
      expect((await send()).status).toBe(200);
      expect(await(await send()).json()).toMatchObject({already_recorded:true,native_listing_verified:true});
      expect((await send({...witness,observed_at_ms:witness.observed_at_ms+1})).status).toBe(409);
      const [[rows]]=await db.query<any[]>(`SELECT COUNT(*) n FROM soul_life_event e JOIN soul_event_inbox i ON i.event_id=e.event_id
        WHERE e.source_identity='authority.auction' AND e.source_boot_id=? AND i.soul_id=1`,[id]);
      expect(Number(rows.n)).toBe(2);
      const coverage=await inspectGameplayCoverage(db);
      expect(coverage.auction_settlement.native_boot_body_listings).toBe(1);
      expect(coverage.auction_settlement.listing_reassessed).toBe(0);
      expect(coverage.auction_settlement.rejected_listing_witnesses).toBe(0);
      expect(coverage.auction_settlement.missing_witnesses).not.toContain('native_listing_boot_body_attribution');
      expect(coverage.auction_settlement.missing_witnesses).toContain('joined_single_auction_settlement_and_all_reassessments');
      expect(coverage.exact_head_gameplay_certified).toBe(false);
      const [[event]]=await db.query<any[]>(`SELECT e.event_id,e.observed_at_ms,i.inbox_id FROM soul_life_event e
        JOIN soul_event_inbox i ON i.event_id=e.event_id AND i.soul_id=1
        WHERE e.source_boot_id=? AND e.event_kind='auction.native_listing_verified'`,[id]);
      const result={evidence:[event.event_id]};
      await db.query(`INSERT INTO soul_life_decision(decision_id,soul_id,inbox_id,trigger_event_id,
        expected_state_version,expected_motivation_version,result_json,result_hash,state,model,committed_at)
        VALUES(?,1,?,?,0,0,?,?,'evaluated','gpt-5.6-luna',NOW(3))`,
        [reassessmentId,event.inbox_id,event.event_id,JSON.stringify(result),digest(result)]);
      expect((await inspectGameplayCoverage(db)).auction_settlement.listing_reassessed).toBe(0);
      await db.query("UPDATE soul_life_decision SET state='committed',model='typed-fixture' WHERE decision_id=?",[reassessmentId]);
      expect((await inspectGameplayCoverage(db)).auction_settlement.listing_reassessed).toBe(0);
      await db.query("UPDATE soul_life_decision SET model='gpt-5.6-luna',result_json=? WHERE decision_id=?",
        [JSON.stringify({evidence:[]}),reassessmentId]);
      expect((await inspectGameplayCoverage(db)).auction_settlement.listing_reassessed).toBe(0);
      await db.query('UPDATE soul_life_decision SET result_json=? WHERE decision_id=?',[JSON.stringify(result),reassessmentId]);
      expect((await inspectGameplayCoverage(db)).auction_settlement.listing_reassessed).toBe(1);
      await db.query('UPDATE soul_life_decision SET committed_at=FROM_UNIXTIME(?/1000) WHERE decision_id=?',
        [Number(event.observed_at_ms)-1,reassessmentId]);
      expect((await inspectGameplayCoverage(db)).auction_settlement.listing_reassessed).toBe(0);
    }finally{
      await db.query('DROP TRIGGER IF EXISTS auction_listing_fixture_failure');
      await db.query('DELETE FROM soul_life_decision WHERE decision_id=?',[reassessmentId]);
      await db.execute(`DELETE i FROM soul_event_inbox i JOIN soul_life_event e ON e.event_id=i.event_id
        WHERE e.source_identity='authority.auction' AND e.source_boot_id=?`,[id]);
      await db.execute("DELETE FROM soul_life_event WHERE source_identity='authority.auction' AND source_boot_id=?",[id]);
      await db.execute('DELETE FROM soul_authority_decision WHERE decision_id=?',[id]);
      for(const [key,value] of Object.entries(settings)){if(value===undefined)delete process.env[key];else process.env[key]=value;}
    }
  });
  test('earned auction native outcomes and own reassessment commit once without dispatch or inference',async()=>{
    const settings={SOUL_JEV_MODE:process.env.SOUL_JEV_MODE,SOUL_JEV_COHORT:process.env.SOUL_JEV_COHORT,
      SOUL_JEV_SAMPLE_PERCENT:process.env.SOUL_JEV_SAMPLE_PERCENT};
    const id=crypto.randomUUID(),collectionId=crypto.randomUUID(),now=Math.floor(Date.now()/1000)-200;
    const journal={decision_id:id,source:'native_loot_event',owner:101,item:9020,entry:2589,count:2,
      bid:40,buyout:80,observed_at:now-10,attempt_at:now,money_before:2000};
    const q={decision_id:id,character_guid:101,player_guid:101,channel:'activity',
      message:'Consider exact earned stock',context:'Native loot fixture',
      options:[{action:'list_auction',description:'List only this earned stack'}],
      snapshot:`101|9020|2|255|23|${now-10}|40|80|2000|90|scope`,
      economic_observation:{source:'native_loot_and_inventory',item_id:2589,stack_count:2,wallet_copper:2000,retained_count:40,
        bag_slots:16,occupied_slots:1,free_slots:15,buyer_demand:'unknown'}};
    let snapshot:AuctionSnapshot={now:now+1,auctions:[{id:9030,itemguid:9020,itemowner:101,startbid:40,buyoutprice:80,deposit:10}],
      item:{guid:9020,owner_guid:101,itemEntry:2589,count:2},inventoryOwners:[],mails:[],attachments:[]};
    let reads=0;
    try{
      process.env.SOUL_JEV_MODE='hybrid';process.env.SOUL_JEV_SAMPLE_PERCENT='0';
      process.env.SOUL_JEV_COHORT=Array.from({length:100},(_,i)=>i+1).join(',');
      await db.execute(`INSERT INTO soul_authority_decision(decision_id,soul_id,character_guid,player_guid,
        request_hash,snapshot_hash,request_json,result_json,state,created_at,deadline)
        VALUES(?,1,101,101,?,?,?,?,'observed',FROM_UNIXTIME(?),NOW(3))`,
        [id,digest(q),digest(q.snapshot),JSON.stringify(q),JSON.stringify({choice:'accept',action:'list_auction',dispatch_outcome:'issued'}),now]);
      const app=createAuthorityRoute(()=>db,(async()=>{throw new Error('reconciliation must not infer')}) as typeof completeStructured,
        undefined,async()=>{reads++;return snapshot;});
      const body={intent_json:JSON.stringify(journal)};
      const send=()=>post(app,'/auction-reconcile',body);
      process.env.SOUL_JEV_SAMPLE_PERCENT='10';
      expect(await (await send()).json()).toMatchObject({recorded:false,reason:'outside_fixed_cohort'});
      expect(reads).toBe(0);
      process.env.SOUL_JEV_SAMPLE_PERCENT='0';
      await db.query(`CREATE TRIGGER auction_inbox_fixture_failure BEFORE INSERT ON soul_event_inbox
        FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='fixture own inbox failure'`);
      const failedListing=await send();
      expect({status:failedListing.status,body:await failedListing.text()}).toMatchObject({status:500});
      const [[rolledBack]]=await db.query<any[]>('SELECT result_json FROM soul_authority_decision WHERE decision_id=?',[id]);
      const unchanged=typeof rolledBack.result_json==='string'?JSON.parse(rolledBack.result_json):rolledBack.result_json;
      expect(unchanged.auction_phase).toBeUndefined();
      const [[eventsBefore]]=await db.query<any[]>("SELECT COUNT(*) n FROM soul_life_event WHERE source_identity='authority.auction' AND source_boot_id=?",[id]);
      expect(Number(eventsBefore.n)).toBe(0);
      await db.query('DROP TRIGGER auction_inbox_fixture_failure');
      expect((await send()).status).toBe(200);
      expect(await (await send()).json()).toMatchObject({already_recorded:true,phase:'listing_verified'});
      const count=async()=>Number((await db.query<any[]>("SELECT COUNT(*) n FROM soul_life_event WHERE source_identity='authority.auction' AND source_boot_id=?",[id]))[0][0].n);
      expect(await count()).toBe(1);
      const [[inbox]]=await db.query<any[]>(`SELECT COUNT(*) n FROM soul_event_inbox i JOIN soul_life_event e ON e.event_id=i.event_id
        WHERE e.source_identity='authority.auction' AND e.source_boot_id=? AND i.soul_id=1`,[id]);
      expect(Number(inbox.n)).toBe(1);
      expect((await post(app,'/auction-reconcile',{intent_json:JSON.stringify({...journal,buyout:81})})).status).toBe(409);
      process.env.SOUL_JEV_COHORT=Array.from({length:100},(_,i)=>i+2).join(',');
      const before=reads;expect((await send()).status).toBe(409);expect(reads).toBe(before);
      process.env.SOUL_JEV_COHORT=Array.from({length:100},(_,i)=>i+1).join(',');
      snapshot={...snapshot,now:now+100,auctions:[],item:{...snapshot.item!,owner_guid:102},
        mails:[{id:9040,messageType:2,receiver:102,subject:'2589:0:1:9030:2',body:'65:80:80:0:0:0:0',money:0,deliver_time:now+2},
          {id:9041,messageType:2,receiver:101,subject:'2589:0:2:9030:2',body:'66:80:80:10:4:0:0',money:86,deliver_time:now+90}],
        attachments:[{mail_id:9040,receiver:102,item_guid:9020}]};
      expect(await (await send()).json()).toMatchObject({recorded:true,phase:'sale_mail_verified',full_lifecycle_certified:false});
      expect(await count()).toBe(2);
      const terminalReads=reads;expect(await (await send()).json()).toMatchObject({already_recorded:true});
      expect(reads).toBe(terminalReads);
      const [[outcome]]=await db.query<any[]>("SELECT payload_json FROM soul_life_event WHERE source_identity='authority.auction' AND source_boot_id=? AND event_kind='auction.sale_mail_verified'",[id]);
      const payload=typeof outcome.payload_json==='string'?JSON.parse(outcome.payload_json):outcome.payload_json;
      expect(payload.wallet_collection_verified).toBe(false);expect(payload.available_adapters).toEqual([]);
      // Native collection is a distinct stage. A boot-bound handler receipt,
      // exact consumed mail and persisted wallet must all agree in one read.
      const boot=crypto.randomUUID(),current=Date.now();
      await db.query(`INSERT INTO soul_native_runtime(singleton,boot_id,started_ms) VALUES(1,?,?)
        ON DUPLICATE KEY UPDATE boot_id=VALUES(boot_id),started_ms=VALUES(started_ms)`,[boot,current-20000]);
      await nativeBody(boot,current);
      const collectionOffer={source:'native_auction_mail',listing_decision_id:id,boot_id:boot,
        character_guid:101,native_generation:7,actor_generation:3,observed_at_ms:current,
        native_snapshot:'fixture-exact-mail-and-wallet',mailbox_guid:'123',mail_id:9041,auction_id:9030,
        item_id:2589,quantity:2,buyer_character_guid:102,sale_copper:80,buyout_copper:80,
        deposit_returned_copper:10,fee_copper:4,collect_copper:86,wallet_copper:1000};
      const collectionRequest={decision_id:collectionId,character_guid:101,player_guid:101,channel:'activity',
        message:'Independently consider available proceeds',snapshot:'fixture-exact-mail-and-wallet|3',context:'',
        collection_observation:collectionOffer,options:[{action:'collect_auction',description:'Take exact proceeds once'}]};
      let collectionInferences=0;
      const choiceApp=createAuthorityRoute(()=>db,(async(args)=>{
        collectionInferences++;expect(args.budgetClass).toBe('background');
        expect(JSON.parse(args.user).collection_observation).toEqual(collectionOffer);
        return {parsed:{choice:'accept',action:'collect_auction',say:'',reason:'Independent fixture choice'},tokensIn:12,tokensOut:8};
      }) as typeof completeStructured,undefined,async()=>snapshot);
      expect((await post(choiceApp,'/decide',{...collectionRequest,
        collection_observation:{...collectionOffer,mail_id:9042}})).status).toBe(409);
      expect((await post(choiceApp,'/decide',{...collectionRequest,
        collection_observation:{...collectionOffer,observed_at_ms:current-45001}})).status).toBe(409);
      expect(collectionInferences).toBe(0);
      expect((await post(choiceApp,'/decide',collectionRequest)).status).toBe(200);
      expect(collectionInferences).toBe(1);
      const claimBody={decision_id:collectionId,character_guid:101,player_guid:101,snapshot:collectionRequest.snapshot};
      expect((await post(choiceApp,'/claim',claimBody)).status).toBe(200);
      expect((await post(choiceApp,'/claim',claimBody)).status).toBe(409);
      expect((await post(choiceApp,'/receipt',{decision_id:collectionId,character_guid:101,player_guid:101,outcome:'issued'})).status).toBe(200);
      expect(await (await post(choiceApp,'/decide',{...collectionRequest,decision_id:crypto.randomUUID()})).json())
        .toMatchObject({error:'collection_previous_attempt_consumed'});
      const collectionTime=Date.now();
      const witness={format:'native-auction-collection-v1',evidence_source:'native_mail_take_money',boot_id:boot,
        character_guid:101,actor_generation:3,native_generation:7,observed_at_ms:collectionTime,
        mail_id:9041,auction_id:9030,item_id:2589,quantity:2,buyer_character_guid:102,sale_copper:80,buyout_copper:80,
        deposit_returned_copper:10,fee_copper:4,collected_copper:86,wallet_before_copper:1000,wallet_after_copper:1086,
        durability_verified:false,collection_decision_id:collectionId,collection_snapshot:collectionOffer.native_snapshot};
      const collect=(w=witness)=>post(app,'/auction-reconcile',{...body,native_collection:w});
      snapshot={...snapshot,now:Math.floor(collectionTime/1000),nowMs:collectionTime,
        mails:snapshot.mails.map(m=>m.id===9041?{...m,money:0}:m),sellerWalletCopper:1000};
      expect((await collect({...witness,boot_id:crypto.randomUUID()})).status).toBe(409);
      expect((await collect({...witness,collection_decision_id:id})).status).toBe(409);
      expect(await (await collect()).json()).toMatchObject({recorded:false,phase:'collection_persistence_unconfirmed'});
      snapshot.sellerWalletCopper=1086;
      await db.query(`CREATE TRIGGER auction_inbox_fixture_failure BEFORE INSERT ON soul_event_inbox
        FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='fixture collection inbox failure'`);
      expect((await collect()).status).toBe(500);
      expect(await count()).toBe(2);
      await db.query('DROP TRIGGER auction_inbox_fixture_failure');
      expect(await (await collect()).json()).toMatchObject({recorded:true,phase:'seller_wallet_collected',full_lifecycle_certified:false});
      expect(await (await collect()).json()).toMatchObject({already_recorded:true,phase:'seller_wallet_collected'});
      expect(await count()).toBe(3);
      const [[collected]]=await db.query<any[]>(`SELECT e.payload_json,i.state FROM soul_life_event e
        JOIN soul_event_inbox i ON i.event_id=e.event_id AND i.soul_id=e.actor_soul_id
        WHERE e.source_boot_id=? AND e.event_kind='auction.seller_wallet_collected'`,[id]);
      expect(collected.state).toBe('pending');
      const collectionPayload=typeof collected.payload_json==='string'?JSON.parse(collected.payload_json):collected.payload_json;
      expect(collectionPayload.wallet_collection_verified).toBe(true);
      expect(collectionPayload.full_economy_lifecycle_certified).toBe(false);
      const [[independent]]=await db.query<any[]>(`SELECT COUNT(*) n FROM soul_life_event e
        JOIN soul_event_inbox i ON i.event_id=e.event_id AND i.soul_id=e.actor_soul_id
        WHERE e.source_identity='authority.auction_collection' AND e.source_boot_id=?
        AND e.event_kind='auction.collection_settled' AND i.state='pending'`,[collectionId]);
      expect(Number(independent.n)).toBe(1);
      const coverage=await inspectGameplayCoverage(db);
      expect(coverage.auction_settlement.native_seller_wallet_collections).toBe(1);
      expect(coverage.auction_settlement.collection_reassessed).toBe(0);
      expect(coverage.auction_settlement.independently_consented_collections).toBe(1);
      expect(coverage.auction_settlement.independent_collection_reassessed).toBe(0);
      expect(coverage.auction_settlement.missing_witnesses).not.toContain('independent_collection_choice');
      expect(coverage.auction_settlement.missing_witnesses).toContain('buyer_need_and_funded_purchase');
    }finally{
      await db.query('DROP TRIGGER IF EXISTS auction_inbox_fixture_failure');
      await db.execute(`DELETE i FROM soul_event_inbox i JOIN soul_life_event e ON e.event_id=i.event_id
        WHERE e.source_identity='authority.auction' AND e.source_boot_id=?`,[id]);
      await db.execute("DELETE FROM soul_life_event WHERE source_identity='authority.auction' AND source_boot_id=?",[id]);
      await db.execute('DELETE FROM soul_authority_decision WHERE decision_id=?',[id]);
      await db.execute(`DELETE i FROM soul_event_inbox i JOIN soul_life_event e ON e.event_id=i.event_id
        WHERE e.source_identity='authority.auction_collection' AND e.source_boot_id=?`,[collectionId]);
      await db.execute("DELETE FROM soul_life_event WHERE source_identity='authority.auction_collection' AND source_boot_id=?",[collectionId]);
      await db.execute('DELETE FROM soul_authority_decision WHERE decision_id=?',[collectionId]);
      await db.query('DELETE FROM soul_native_actor_session WHERE soul_id=1');
      await db.query('DELETE FROM soul_native_runtime WHERE singleton=1');
      for(const [key,value] of Object.entries(settings)){if(value===undefined)delete process.env[key];else process.env[key]=value;}
    }
  });
  test('buyer decision, one-shot claim, persisted payment/mail and own outcome commit atomically',async()=>{
    const keys=['SOUL_JEV_MODE','SOUL_JEV_COHORT','SOUL_JEV_SAMPLE_PERCENT','AI_MMO_SOUL_AUCTION_PURCHASE_ENABLED'];
    const settings=Object.fromEntries(keys.map(k=>[k,process.env[k]]));
    const listingId=crypto.randomUUID(),id=crypto.randomUUID(),boot=crypto.randomUUID(),now=Date.now();
    const offer={source:'native_recipe_deficit_and_auction',listing_decision_id:listingId,boot_id:boot,
      character_guid:101,native_generation:7,actor_generation:3,observed_at_ms:now,native_snapshot:'exact-buyer-fixture',
      auctioneer_guid:'900',seller_character_guid:102,auction_id:30,item_guid:20,item_id:2589,quantity:2,
      buyout_copper:80,wallet_copper:2000,reserve_copper:1000,recipe_spell_id:3275,output_item_id:1251,
      required_reagent_count:1,carried_reagent_count:0,carried_output_count:0,deficit_count:1,excess_quantity:1};
    const q={decision_id:id,character_guid:101,player_guid:101,channel:'activity',message:'Consider the whole lot',
      snapshot:'exact-buyer-fixture|3',context:'',purchase_observation:offer,
      options:[{action:'buy_auction',description:'Two units offered, one unit is excess'}]};
    let native:PurchaseSnapshot={nowMs:now,auctions:[{id:30,itemguid:20,itemowner:102,buyoutprice:80,buyguid:0,lastbid:0,time:Math.floor(now/1000)+999}],
      items:[{guid:20,owner_guid:102,itemEntry:2589,count:2}],wallets:[{guid:101,money:2000}],inventory:[],mails:[],attachments:[]};
    let calls=0,reads=0;
    const app=createAuthorityRoute(()=>db,(async args=>{
      calls++;expect(args.budgetClass).toBe('background');expect(JSON.parse(args.user).purchase_observation).toEqual(offer);
      return {parsed:{choice:'accept',action:'buy_auction',say:'',reason:'Independent fixture preference'},tokensIn:10,tokensOut:5};
    }) as typeof completeStructured,undefined,undefined,async()=>{reads++;return native;});
    try{
      process.env.SOUL_JEV_MODE='hybrid';process.env.SOUL_JEV_SAMPLE_PERCENT='0';
      process.env.SOUL_JEV_COHORT=Array.from({length:100},(_,i)=>i+1).join(',');
      process.env.AI_MMO_SOUL_AUCTION_PURCHASE_ENABLED='0';
      await db.query("INSERT INTO soul(id,creature_guid,creature_entry,name,persona_json,faction,spawn_zone) VALUES(2,2,1,'SellerFixture','{}','alliance','fixture')");
      const listing={choice:'accept',action:'list_auction',dispatch_outcome:'issued',auction_intent_hash:'fixture',
        auction_phase:'listing_verified',auction_listing_receipt:{source:'native_listing_snapshot',auction:30,owner:102,
          item:20,entry:2589,count:2,bid:40,buyout:80,deposit:10,observed_at:Math.floor(now/1000)-1}};
      await db.query(`INSERT INTO soul_authority_decision(decision_id,soul_id,character_guid,player_guid,
        request_hash,snapshot_hash,request_json,result_json,state,deadline) VALUES(?,2,102,102,?,?,'{}',?,'observed',NOW(3))`,
        [listingId,'0'.repeat(64),'0'.repeat(64),JSON.stringify(listing)]);
      await db.query(`INSERT INTO soul_native_runtime(singleton,boot_id,started_ms) VALUES(1,?,?)
        ON DUPLICATE KEY UPDATE boot_id=VALUES(boot_id),started_ms=VALUES(started_ms)`,[boot,now-10000]);
      await nativeBody(boot,now);
      expect((await post(app,'/decide',q)).status).toBe(409);expect(reads).toBe(0);
      process.env.AI_MMO_SOUL_AUCTION_PURCHASE_ENABLED='1';
      for(const change of [{auction_id:31},{boot_id:crypto.randomUUID()},{observed_at_ms:now-45001}])
        expect((await post(app,'/decide',{...q,purchase_observation:{...offer,...change}})).status).toBe(409);
      expect(calls).toBe(0);expect(reads).toBe(0);
      native.wallets[0].money=1999;
      expect((await post(app,'/decide',q)).status).toBe(409);expect(calls).toBe(0);
      native.wallets[0].money=2000;
      expect((await post(app,'/decide',q)).status).toBe(200);expect(calls).toBe(1);
      const claim={decision_id:id,character_guid:101,player_guid:101,snapshot:q.snapshot};
      expect((await post(app,'/claim',claim)).status).toBe(200);
      expect((await post(app,'/claim',claim)).status).toBe(409);
      expect((await post(app,'/receipt',{decision_id:id,character_guid:101,player_guid:101,outcome:'issued'})).status).toBe(200);
      expect(await (await post(app,'/decide',{...q,decision_id:crypto.randomUUID()})).json())
        .toMatchObject({error:'purchase_previous_attempt_consumed'});
      const paidAt=Date.now(),w={...offer,observed_at_ms:paidAt,format:'native-auction-purchase-v1',
        purchase_decision_id:id,wallet_after_copper:1920,durability_verified:false};
      const send=(witness=w)=>post(app,'/auction-purchase-reconcile',witness);
      native={...native,nowMs:paidAt,auctions:[],items:[{guid:20,owner_guid:101,itemEntry:2589,count:2}],
        mails:[{id:40,messageType:2,receiver:101,subject:'2589:0:1:30:2',body:'66:80:80:0:0:0:0',
          money:0,cod:0,deliver_time:Math.floor(paidAt/1000),expire_time:Math.floor(paidAt/1000)+999}],
        attachments:[{mail_id:40,receiver:101,item_guid:20}]};
      expect((await send({...w,boot_id:crypto.randomUUID()})).status).toBe(409);
      expect(await (await send()).json()).toMatchObject({recorded:false,phase:'purchase_persistence_unconfirmed'});
      native.wallets=[{guid:101,money:1920}];
      await db.query(`CREATE TRIGGER purchase_inbox_fixture_failure BEFORE INSERT ON soul_event_inbox
        FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='fixture buyer inbox failure'`);
      expect((await send()).status).toBe(500);
      const [[rolledBack]]=await db.query<any[]>('SELECT result_json FROM soul_authority_decision WHERE decision_id=?',[id]);
      expect((typeof rolledBack.result_json==='string'?JSON.parse(rolledBack.result_json):rolledBack.result_json).purchase_phase).toBeUndefined();
      await db.query('DROP TRIGGER purchase_inbox_fixture_failure');
      expect(await (await send()).json()).toMatchObject({recorded:true,phase:'buyer_paid_mail_delivered',
        usable_inventory_verified:false,full_lifecycle_certified:false});
      expect(await (await send()).json()).toMatchObject({already_recorded:true});
      expect((await send({...w,observed_at_ms:paidAt+1})).status).toBe(409);
      const [[event]]=await db.query<any[]>(`SELECT COUNT(*) n FROM soul_life_event e JOIN soul_event_inbox i
        ON i.event_id=e.event_id AND i.soul_id=e.actor_soul_id WHERE e.source_identity='authority.auction_purchase'
        AND e.source_boot_id=? AND i.state='pending'`,[id]);
      expect(Number(event.n)).toBe(1);
      const coverage=await inspectGameplayCoverage(db);
      expect(coverage.auction_settlement.need_grounded_native_purchases).toBe(1);
      expect(coverage.auction_settlement.purchase_reassessed).toBe(0);
      expect(coverage.auction_settlement.missing_witnesses).not.toContain('buyer_need_and_funded_purchase');
      expect(coverage.auction_settlement.missing_witnesses).toContain('independently_chosen_buyer_mail_pickup_and_usable_inventory');
      expect(calls).toBe(1);
    }finally{
      await db.query('DROP TRIGGER IF EXISTS purchase_inbox_fixture_failure');
      await db.query(`DELETE i FROM soul_event_inbox i JOIN soul_life_event e ON e.event_id=i.event_id
        WHERE e.source_identity='authority.auction_purchase' AND e.source_boot_id=?`,[id]);
      await db.query("DELETE FROM soul_life_event WHERE source_identity='authority.auction_purchase' AND source_boot_id=?",[id]);
      await db.query('DELETE FROM soul_authority_decision WHERE decision_id IN (?,?)',[id,listingId]);
      await db.query('DELETE FROM soul_native_actor_session WHERE soul_id=1');
      await db.query('DELETE FROM soul_native_runtime WHERE singleton=1');
      await db.query('DELETE FROM soul WHERE id=2');
      for(const [k,v] of Object.entries(settings)){if(v===undefined)delete process.env[k];else process.env[k]=v;}
    }
  });
  test('buyer pickup requires independent choice and atomically records real custody with its own reassessment',async()=>{
    const keys=['SOUL_JEV_MODE','SOUL_JEV_COHORT','SOUL_JEV_SAMPLE_PERCENT','AI_MMO_SOUL_AUCTION_PICKUP_ENABLED'];
    const settings=Object.fromEntries(keys.map(k=>[k,process.env[k]]));
    const listingId=crypto.randomUUID(),purchaseId=crypto.randomUUID(),id=crypto.randomUUID(),boot=crypto.randomUUID(),now=Date.now();
    const po={source:'native_recipe_deficit_and_auction',listing_decision_id:listingId,boot_id:boot,
      character_guid:101,native_generation:7,actor_generation:3,observed_at_ms:now-11000,native_snapshot:'prior-purchase',
      auctioneer_guid:'800',seller_character_guid:102,auction_id:30,item_guid:20,item_id:2589,quantity:2,
      buyout_copper:80,wallet_copper:2000,reserve_copper:1000,recipe_spell_id:3275,output_item_id:1251,
      required_reagent_count:1,carried_reagent_count:0,carried_output_count:0,deficit_count:1,excess_quantity:1};
    const pq={decision_id:purchaseId,character_guid:101,player_guid:101,channel:'activity',message:'Prior independent purchase',
      context:'',snapshot:'prior-purchase|3',purchase_observation:po,options:[{action:'buy_auction',description:'exact lot'}]};
    const purchase={choice:'accept',action:'buy_auction',dispatch_outcome:'issued',purchase_phase:'buyer_paid_mail_delivered',
      purchase_mail_id:40,native_purchase:{...po,observed_at_ms:now-9000,format:'native-auction-purchase-v1',
        purchase_decision_id:purchaseId,wallet_after_copper:1920,durability_verified:false}};
    const offer={source:'native_auction_item_mail',listing_decision_id:listingId,boot_id:boot,character_guid:101,
      native_generation:7,actor_generation:3,observed_at_ms:now,native_snapshot:'exact-pickup',mailbox_guid:'900',
      seller_character_guid:102,mail_id:40,auction_id:30,item_guid:20,item_id:2589,quantity:2,buyout_copper:80,
      wallet_copper:1920,carried_before:0,bag_guid:0,slot:23};
    const q={decision_id:id,character_guid:101,player_guid:101,channel:'activity',message:'Choose pickup',context:'',
      snapshot:'exact-pickup|3',pickup_observation:offer,options:[{action:'take_auction_item',description:'Take exact paid item once'}]};
    let native:PickupSnapshot={nowMs:now,items:[{guid:20,owner_guid:101,itemEntry:2589,count:2}],inventory:[],
      mails:[{id:40,messageType:2,receiver:101,subject:'2589:0:1:30:2',body:'66:80:80:0:0:0:0',money:0,cod:0,
        deliver_time:Math.floor(now/1000)-9,expire_time:Math.floor(now/1000)+999}],
      attachments:[{mail_id:40,receiver:101,item_guid:20}],wallets:[{guid:101,money:1920}],carriedCount:0};
    let calls=0,reads=0;
    const app=createAuthorityRoute(()=>db,(async args=>{
      calls++;expect(args.budgetClass).toBe('background');expect(JSON.parse(args.user).pickup_observation).toEqual(offer);
      return {parsed:{choice:'accept',action:'take_auction_item',say:'',reason:'Own fixture choice'},tokensIn:10,tokensOut:5};
    }) as typeof completeStructured,undefined,undefined,undefined,async()=>{reads++;return native;});
    try{
      process.env.SOUL_JEV_MODE='hybrid';process.env.SOUL_JEV_SAMPLE_PERCENT='0';
      process.env.SOUL_JEV_COHORT=Array.from({length:100},(_,i)=>i+1).join(',');process.env.AI_MMO_SOUL_AUCTION_PICKUP_ENABLED='0';
      // This is a prior, independently verified purchase, not a pickup choice.
      await db.query(`INSERT INTO soul_authority_decision(decision_id,soul_id,character_guid,player_guid,
        request_hash,snapshot_hash,request_json,result_json,state,created_at,deadline)
        VALUES(?,1,101,101,?,?,?,?,'observed',FROM_UNIXTIME(?/1000),FROM_UNIXTIME(?/1000))`,
        [purchaseId,digest(pq),digest(pq.snapshot),JSON.stringify(pq),JSON.stringify(purchase),now-10000,now+45000]);
      await db.query(`INSERT INTO soul_native_runtime(singleton,boot_id,started_ms) VALUES(1,?,?)
        ON DUPLICATE KEY UPDATE boot_id=VALUES(boot_id),started_ms=VALUES(started_ms)`,[boot,now-20000]);
      await nativeBody(boot,now);
      expect((await post(app,'/decide',q)).status).toBe(409);expect(reads).toBe(0);
      process.env.AI_MMO_SOUL_AUCTION_PICKUP_ENABLED='1';
      for(const change of [{mail_id:41},{boot_id:crypto.randomUUID()},{observed_at_ms:now-45001}])
        expect((await post(app,'/decide',{...q,pickup_observation:{...offer,...change}})).status).toBe(409);
      expect(calls).toBe(0);expect(reads).toBe(0);
      native.attachments=[];expect((await post(app,'/decide',q)).status).toBe(409);expect(calls).toBe(0);
      native.attachments=[{mail_id:40,receiver:101,item_guid:20}];
      // Normal activity admission still applies. The previous opportunity was
      // considered more than 60 seconds ago; its native claim times stay exact.
      await db.query('UPDATE soul_authority_decision SET created_at=FROM_UNIXTIME(?/1000) WHERE decision_id=?',[now-61000,purchaseId]);
      expect((await post(app,'/decide',q)).status).toBe(200);expect(calls).toBe(1);
      const claim={decision_id:id,character_guid:101,player_guid:101,snapshot:q.snapshot};
      expect((await post(app,'/claim',claim)).status).toBe(200);expect((await post(app,'/claim',claim)).status).toBe(409);
      await post(app,'/receipt',{decision_id:id,character_guid:101,player_guid:101,outcome:'issued'});
      expect(await (await post(app,'/decide',{...q,decision_id:crypto.randomUUID()})).json()).toMatchObject({error:'pickup_previous_attempt_consumed'});
      const takenAt=Date.now(),w={...offer,observed_at_ms:takenAt,format:'native-auction-pickup-v1',
        pickup_decision_id:id,carried_after:2,durability_verified:false};
      const send=(witness=w)=>post(app,'/auction-pickup-reconcile',witness);
      native.nowMs=takenAt;
      expect((await send({...w,boot_id:crypto.randomUUID()})).status).toBe(409);
      expect(await (await send()).json()).toMatchObject({recorded:false,phase:'pickup_custody_unconfirmed'});
      native={...native,attachments:[],inventory:[{guid:101,item:20,bag:0,slot:23}],carriedCount:2};
      await db.query(`CREATE TRIGGER pickup_inbox_fixture_failure BEFORE INSERT ON soul_event_inbox
        FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='fixture pickup inbox failure'`);
      expect((await send()).status).toBe(500);
      const [[rolledBack]]=await db.query<any[]>('SELECT result_json FROM soul_authority_decision WHERE decision_id=?',[id]);
      expect((typeof rolledBack.result_json==='string'?JSON.parse(rolledBack.result_json):rolledBack.result_json).pickup_phase).toBeUndefined();
      await db.query('DROP TRIGGER pickup_inbox_fixture_failure');
      expect(await (await send()).json()).toMatchObject({recorded:true,phase:'buyer_usable_inventory',
        usable_inventory_verified:true,full_lifecycle_certified:false});
      expect(await (await send()).json()).toMatchObject({already_recorded:true});
      expect((await send({...w,observed_at_ms:takenAt+1})).status).toBe(409);
      const [[event]]=await db.query<any[]>(`SELECT COUNT(*) n FROM soul_life_event e JOIN soul_event_inbox i
        ON i.event_id=e.event_id AND i.soul_id=e.actor_soul_id WHERE e.source_identity='authority.auction_pickup'
        AND e.source_boot_id=? AND i.state='pending'`,[id]);expect(Number(event.n)).toBe(1);
      const coverage=await inspectGameplayCoverage(db);
      expect(coverage.auction_settlement.native_usable_inventory_pickups).toBe(1);
      expect(coverage.auction_settlement.pickup_reassessed).toBe(0);
      expect(coverage.auction_settlement.missing_witnesses).toContain('buyer_pickup_reassessment');
      expect(calls).toBe(1);
    }finally{
      await db.query('DROP TRIGGER IF EXISTS pickup_inbox_fixture_failure');
      await db.query(`DELETE i FROM soul_event_inbox i JOIN soul_life_event e ON e.event_id=i.event_id
        WHERE e.source_identity='authority.auction_pickup' AND e.source_boot_id=?`,[id]);
      await db.query("DELETE FROM soul_life_event WHERE source_identity='authority.auction_pickup' AND source_boot_id=?",[id]);
      await db.query('DELETE FROM soul_authority_decision WHERE decision_id IN (?,?)',[id,purchaseId]);
      await db.query('DELETE FROM soul_native_actor_session WHERE soul_id=1');await db.query('DELETE FROM soul_native_runtime WHERE singleton=1');
      for(const [k,v] of Object.entries(settings)){if(v===undefined)delete process.env[k];else process.env[k]=v;}
    }
  });
  test('background cannot spend reply reserve and concurrent replies retain the total hard cap',async()=>{
    const settings={AI_MMO_DAILY_MODEL_BUDGET_USD:'10',AI_MMO_INTERACTIVE_MODEL_RESERVE_FRACTION:'0.1',
      AI_MMO_MODEL_BUDGET_OVERRIDE_UTC_DAY:undefined,AI_MMO_MODEL_BUDGET_OVERRIDE_USD:undefined};
    const prior=Object.fromEntries(Object.keys(settings).map(key=>[key,process.env[key]]));
    try {
      for(const [key,value] of Object.entries(settings)) {
        if(value===undefined)delete process.env[key];else process.env[key]=value;
      }
      await db.query('INSERT INTO model_budget_daily(budget_day,budget_usd,spent_usd,reserved_usd) VALUES(UTC_DATE(),10,9,0)');
      await expect(reserveModelBudget('gpt-5.6-luna',0,500000,'background',db)).rejects.toBeInstanceOf(ModelBudgetExceededError);
      const [[before]]=await db.query<any[]>('SELECT spent_usd,reserved_usd FROM model_budget_daily');
      expect(Number(before.spent_usd)).toBe(9);expect(Number(before.reserved_usd)).toBe(0);
      const results=await Promise.allSettled([1,2].map(()=>reserveModelBudget('gpt-5.6-luna',0,500000,'interactive',db)));
      expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);
      const rejected=results.find(r=>r.status==='rejected') as PromiseRejectedResult;
      expect(rejected.reason).toBeInstanceOf(ModelBudgetExceededError);
      const [[after]]=await db.query<any[]>('SELECT budget_usd,spent_usd,reserved_usd FROM model_budget_daily');
      expect(Number(after.budget_usd)).toBe(10);expect(Number(after.spent_usd)).toBe(9);
      expect(Number(after.reserved_usd)).toBe(0.6);
    } finally {
      for(const [key,value] of Object.entries(prior)) {
        if(value===undefined)delete process.env[key];else process.env[key]=value;
      }
    }
  });
  test('native directed speech atomically persists exact metadata, inbox and private-only memory without replay',async()=>{
    const settings={SOUL_JEV_MODE:process.env.SOUL_JEV_MODE,SOUL_JEV_COHORT:process.env.SOUL_JEV_COHORT,
      SOUL_JEV_SAMPLE_PERCENT:process.env.SOUL_JEV_SAMPLE_PERCENT};
    const ids:string[]=[],boots:string[]=[];
    try{
      process.env.SOUL_JEV_MODE='hybrid';process.env.SOUL_JEV_SAMPLE_PERCENT='0';
      process.env.SOUL_JEV_COHORT=Array.from({length:100},(_,i)=>i+1).join(',');
      for(const channel of ['whisper','say'] as const){
        const now=Date.now(),boot=crypto.randomUUID(),id=crypto.randomUUID();ids.push(id);boots.push(boot);
        await nativeBody(boot,now);
        const o={format:'native-directed-chat-context-v1' as const,boot_id:boot,channel,snapshot:'',
          character_guid:101,native_generation:7,recipient_guid:202,recipient_native_generation:8,
          actor_generation:3,map_id:0,instance_id:0,phase_mask:1,recipient_map_id:0,recipient_instance_id:0,
          recipient_phase_mask:1,observed_at_ms:now-2000};o.snapshot=chatSnapshot(o);
        const q={...request(id),channel,message:'speech transaction fixture',snapshot:'scope|'+o.snapshot,
          chat_observation:o,options:[]};
        const w={...o,format:'native-directed-chat-delivery-v1',decision_id:id,observed_at_ms:now-500,
          evidence_source:channel==='whisper'?'native_target_whisper_packet':'native_public_say_dispatch',client_read_verified:false};
        await db.execute(`INSERT INTO soul_authority_decision(decision_id,soul_id,character_guid,player_guid,
          request_hash,snapshot_hash,request_json,result_json,state,created_at,deadline)
          VALUES(?,1,101,202,?,?,?,?,'ready',FROM_UNIXTIME(?/1000),TIMESTAMPADD(SECOND,45,NOW(3)))`,
          [id,digest(q),digest(q.snapshot),JSON.stringify(q),JSON.stringify({choice:'decline',action:null,
            say:'speech reply fixture',reason:'Own choice'}),now-1500]);
        const app=createAuthorityRoute(()=>db,(async()=>{throw Error('delivery must not infer')}) as typeof completeStructured);
        const receipt={decision_id:id,character_guid:101,player_guid:202,outcome:'native_accepted',native_witness:w};
        expect((await post(app,'/delivery',{...receipt,native_witness:{...w,recipient_guid:203}})).status).toBe(409);
        await db.query(`CREATE TRIGGER chat_delivery_fixture_failure BEFORE INSERT ON soul_event_inbox
          FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='fixture speech inbox failure'`);
        expect((await post(app,'/delivery',receipt)).status).toBe(500);
        const [[rolledBack]]=await db.query<any[]>('SELECT result_json FROM soul_authority_decision WHERE decision_id=?',[id]);
        const value=typeof rolledBack.result_json==='string'?JSON.parse(rolledBack.result_json):rolledBack.result_json;
        expect(value.chat_native_delivery).toBeUndefined();expect(value.delivery_outcome).toBeUndefined();
        await db.query('DROP TRIGGER chat_delivery_fixture_failure');
        expect(await(await post(app,'/delivery',receipt)).json()).toMatchObject({recorded:true,native_delivery_verified:true,client_read_certified:false});
        expect(await(await post(app,'/delivery',receipt)).json()).toMatchObject({recorded:false,already_recorded:true,native_delivery_verified:true});
        expect((await post(app,'/delivery',{...receipt,native_witness:{...w,observed_at_ms:now-499}})).status).toBe(409);
        const coverage=(await inspectGameplayCoverage(db)).chat_to_action;
        expect(coverage[channel==='whisper'?'targeted_whisper_native_dispatches':'public_say_native_dispatches']).toBe(1);
        expect(coverage.own_committed_reassessments).toBe(0);expect(coverage.grounded_action_links).toBe(0);
        const [[inboxes]]=await db.query<any[]>(`SELECT COUNT(*) n FROM soul_life_event e JOIN soul_event_inbox i
          ON i.event_id=e.event_id WHERE e.source_identity='authority.chat_delivery' AND e.source_boot_id=?`,[id]);
        expect(Number(inboxes.n)).toBe(1);
      }
      const [[memory]]=await db.query<any[]>("SELECT COUNT(*) n FROM memory WHERE content IN ('speech transaction fixture','speech reply fixture')");
      expect(Number(memory.n)).toBe(2); // Whisper pair only, not public say and not retries.
    }finally{
      await db.query('DROP TRIGGER IF EXISTS chat_delivery_fixture_failure');
      for(const id of ids){
        await db.query(`DELETE i FROM soul_event_inbox i JOIN soul_life_event e ON e.event_id=i.event_id
          WHERE e.source_identity='authority.chat_delivery' AND e.source_boot_id=?`,[id]);
        await db.query("DELETE FROM soul_life_event WHERE source_identity='authority.chat_delivery' AND source_boot_id=?",[id]);
        await db.query('DELETE FROM soul_authority_decision WHERE decision_id=?',[id]);
      }
      await db.query("DELETE FROM memory WHERE content IN ('speech transaction fixture','speech reply fixture')");
      for(const boot of boots){
        await db.query('DELETE FROM soul_life_event WHERE dedupe_key=?',['authority-body-fixture:'+boot]);
        await db.query('DELETE FROM soul_native_runtime WHERE singleton=1 AND boot_id=?',[boot]);
      }
      for(const [key,value] of Object.entries(settings)){if(value===undefined)delete process.env[key];else process.env[key]=value;}
    }
  });
  test('serialized inference, single claim, duplicate receipt and private delivery memory',async()=>{
    let release!:()=>void;
    let started!:()=>void;
    const entered=new Promise<void>(resolve=>started=resolve);
    const barrier=new Promise<void>(resolve=>release=resolve);
    const app=createAuthorityRoute(()=>db,(async(input)=>{
      expect(JSON.parse(input.user).player_profile).toMatchObject({preferred_content:['professions','pvp'],competitiveness:68});
      started();await barrier;return infer()({} as never);
    }) as typeof completeStructured);
    const q=request(),first=post(app,'/decide',q);
    await entered;
    const competing=await post(app,'/decide',{...request(),player_guid:303});
    expect(competing.status).toBe(409);
    expect((await competing.json() as {error:string}).error).toBe('soul_decision_busy');
    release();expect((await first).status).toBe(200);
    expect((await post(app,'/decide',q)).status).toBe(409);
    const claim={decision_id:q.decision_id,character_guid:101,player_guid:202,snapshot:q.snapshot};
    expect((await post(app,'/claim',{...claim,snapshot:'stale'})).status).toBe(409);
    expect((await post(app,'/claim',{...claim,player_guid:303})).status).toBe(409);
    const claims=await Promise.all([post(app,'/claim',claim),post(app,'/claim',claim)]);
    expect(claims.map(r=>r.status).sort()).toEqual([200,409]);
    const delivery={decision_id:q.decision_id,character_guid:101,player_guid:202,outcome:'native_accepted'};
    const deliveries=await Promise.all([post(app,'/delivery',delivery),post(app,'/delivery',delivery)]);
    expect((await Promise.all(deliveries.map(r=>r.json() as Promise<{recorded:boolean}>))).filter(r=>r.recorded)).toHaveLength(1);
    const [memory]=await db.query<any[]>('SELECT speaker FROM memory ORDER BY id');
    expect(memory.map(r=>r.speaker)).toEqual(['player','soul']);
    const receipt={...delivery,outcome:'issued'};
    expect((await (await post(app,'/receipt',receipt)).json() as {recorded:boolean}).recorded).toBe(true);
    expect((await (await post(app,'/receipt',receipt)).json() as {recorded:boolean}).recorded).toBe(false);
    const inspection=await inspectAuthority(db,1);
    expect(inspection.completion_certified).toBe(false);
    expect(inspection.native_plan_authority).toBe(false);
    expect(JSON.stringify(inspection)).not.toContain(q.message);
    expect(JSON.stringify(inspection)).not.toContain('current preference');
  });
  test('decline cannot claim; public delivery never becomes private memory',async()=>{
    const app=createAuthorityRoute(()=>db,infer('decline')),q={...request(),channel:'say'};
    expect((await post(app,'/decide',q)).status).toBe(200);
    expect((await post(app,'/claim',{decision_id:q.decision_id,character_guid:101,player_guid:202,snapshot:q.snapshot})).status).toBe(409);
    await post(app,'/delivery',{decision_id:q.decision_id,character_guid:101,player_guid:202,outcome:'native_accepted'});
    const [rows]=await db.query<any[]>('SELECT COUNT(*) total FROM memory');
    expect(rows[0].total).toBe(2);
  });
  test('provider failure is durable and expired acceptance cannot dispatch',async()=>{
    const fail=createAuthorityRoute(()=>db,(async()=>{throw new Error('fixture outage');}) as typeof completeStructured);
    fail.onError((_e,c)=>c.json({error:'model_unavailable'},503));
    const q=request();expect((await post(fail,'/decide',q)).status).toBe(503);
    const [rows]=await db.query<any[]>('SELECT state FROM soul_authority_decision WHERE decision_id=?',[q.decision_id]);
    expect(rows[0].state).toBe('failed');
    const good=createAuthorityRoute(()=>db,infer()),q2=request();
    expect((await post(good,'/decide',q2)).status).toBe(200);
    await db.query('UPDATE soul_authority_decision SET deadline=TIMESTAMPADD(SECOND,-1,NOW(3)) WHERE decision_id=?',[q2.decision_id]);
    expect((await post(good,'/claim',{decision_id:q2.decision_id,character_guid:101,player_guid:202,snapshot:q2.snapshot})).status).toBe(409);
    expect(digest(q2.snapshot)).not.toBe(digest('other session'));
  });
  test('economic admission survives route recreation, respects refusal and leaves human messages uncoalesced',async()=>{
    let calls=0;
    const decline=(async()=>{calls++;return infer('decline')({} as never);}) as typeof completeStructured;
    const q={...request(),player_guid:101,channel:'activity',snapshot:'earned-stack:77|session:1',
      options:[{action:'list_auction',description:'Attempt an earned-stack listing'}],
      economic_observation:{source:'native_loot_and_inventory',item_id:2589,stack_count:3,
        retained_count:40,wallet_copper:2000,bag_slots:16,occupied_slots:16,free_slots:0,buyer_demand:'unknown'}};
    const app=createAuthorityRoute(()=>db,decline);
    expect((await post(app,'/decide',q)).status).toBe(200);
    expect((await post(app,'/claim',{decision_id:q.decision_id,character_guid:101,player_guid:101,snapshot:q.snapshot})).status).toBe(409);
    const restarted=createAuthorityRoute(()=>db,decline);
    const blocked=await post(restarted,'/decide',{...q,decision_id:crypto.randomUUID()});
    expect(blocked.status).toBe(409);
    expect((await blocked.json() as {error:string}).error).toBe('activity_cooldown');
    await db.query('UPDATE soul_authority_decision SET created_at=TIMESTAMPADD(SECOND,-61,NOW(3)) WHERE decision_id=?',[q.decision_id]);
    const unchanged=await post(restarted,'/decide',{...q,decision_id:crypto.randomUUID()});
    expect((await unchanged.json() as {error:string}).error).toBe('activity_already_considered');
    expect(calls).toBe(1);
    expect((await post(restarted,'/decide',request())).status).toBe(200);
    expect(calls).toBe(2);
    const changed={...q,decision_id:crypto.randomUUID(),economic_observation:{...q.economic_observation,occupied_slots:1,free_slots:15}};
    expect((await post(restarted,'/decide',changed)).status).toBe(200);
    expect(calls).toBe(3);
    const failure={...changed,decision_id:crypto.randomUUID(),snapshot:'new-earned-stack:78'};
    await db.query("UPDATE soul_authority_decision SET created_at=TIMESTAMPADD(SECOND,-61,NOW(3)) WHERE decision_id=?",[changed.decision_id]);
    const failing=createAuthorityRoute(()=>db,(async()=>{throw new Error('fixture outage');}) as typeof completeStructured);
    failing.onError((_e,c)=>c.json({error:'model_unavailable'},503));
    expect((await post(failing,'/decide',failure)).status).toBe(503);
    expect((await post(restarted,'/decide',{...failure,decision_id:crypto.randomUUID()})).status).toBe(409);
    expect(calls,'provider failure must not create retry storms').toBe(3);
  });
  test('Warsong cycles require independent consent and persisted exact-instance completion',async()=>{
    let calls=0;
    const choose=(async()=>{calls++;return {parsed:{choice:'accept',action:'queue_warsong',say:'I will try one match.',reason:'one match fits'},tokensIn:12,tokensOut:8};}) as typeof completeStructured;
    const q={...request(),player_guid:101,channel:'activity',snapshot:'generation:1|warsong:4',
      options:[{action:'queue_warsong',description:'Attempt one solo Warsong queue'}]};
    // The prior admission fixture deliberately leaves a fresh failure. Advance
    // only fixture history, never a live realm timestamp or authority permit.
    await db.query("UPDATE soul_authority_decision SET created_at=TIMESTAMPADD(SECOND,-901,NOW(3))");
    const app=createAuthorityRoute(()=>db,choose);
    const accepted=await post(app,'/decide',q);
    expect(accepted.status).toBe(200);
    const acceptedBody=await accepted.json() as {claim_expires_at_ms:number};
    const [[readyDeadline]]=await db.query<any[]>(`SELECT UNIX_TIMESTAMP(deadline)*1000 expires_ms,
      UNIX_TIMESTAMP(NOW(3))*1000 now_ms FROM soul_authority_decision WHERE decision_id=?`,[q.decision_id]);
    expect(acceptedBody.claim_expires_at_ms).toBe(Number(readyDeadline.expires_ms));
    expect(acceptedBody.claim_expires_at_ms-Number(readyDeadline.now_ms)).toBeGreaterThan(0);
    expect(acceptedBody.claim_expires_at_ms-Number(readyDeadline.now_ms)).toBeLessThanOrEqual(15000);
    const claim={decision_id:q.decision_id,character_guid:101,player_guid:101,snapshot:q.snapshot};
    expect((await post(app,'/claim',claim)).status).toBe(200);
    expect((await post(app,'/receipt',{...claim,snapshot:undefined,outcome:'issued'})).status).toBe(200);
    await db.query("UPDATE soul_authority_decision SET created_at=TIMESTAMPADD(SECOND,-901,NOW(3))");
    let verified:unknown[]=[];
    const restart=createAuthorityRoute(()=>db,choose,async(_conn,instance,guid,enteredAt)=>{verified=[instance,guid,enteredAt];return instance===17&&guid===101&&typeof enteredAt==='string';});
    let blocked=await post(restart,'/decide',{...q,decision_id:crypto.randomUUID()});
    expect((await blocked.json() as any).error).toBe('pvp_previous_attempt_unresolved');
    expect(calls).toBe(1);
    const progress={...claim,source:'native_bg_snapshot',instance_id:17,phase:'completed'};
    expect((await post(restart,'/pvp-progress',progress)).status).toBe(409);
    expect((await post(restart,'/pvp-progress',{...progress,phase:'entered',snapshot:'other-session'})).status).toBe(409);
    // Inject a real transaction failure in this disposable schema. The phase
    // cannot advance unless the outcome also reaches the durable soul inbox.
    restart.onError((_error,c)=>c.json({error:'fixture_storage_failure'},503));
    await db.query(`CREATE TRIGGER reject_pvp_inbox BEFORE INSERT ON soul_event_inbox
      FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='fixture inbox unavailable'`);
    try {
      expect((await post(restart,'/pvp-progress',{...progress,phase:'entered'})).status).toBe(503);
      const [phase]=await db.query<any[]>("SELECT JSON_EXTRACT(result_json,'$.pvp_phase') phase FROM soul_authority_decision WHERE decision_id=?",[q.decision_id]);
      expect(phase[0].phase).toBeNull();
      const [events]=await db.query<any[]>("SELECT COUNT(*) n FROM soul_life_event WHERE source_boot_id=?",[q.decision_id]);
      expect(Number(events[0].n)).toBe(0);
    } finally { await db.query('DROP TRIGGER reject_pvp_inbox'); }
    expect((await post(restart,'/pvp-progress',{...progress,phase:'entered'})).status).toBe(200);
    expect((await post(restart,'/pvp-progress',{...progress,phase:'entered'})).status).toBe(200);
    expect((await post(restart,'/pvp-progress',{...progress,instance_id:18})).status).toBe(409);
    expect((await post(restart,'/pvp-progress',{...progress,source:'native_pvpstats',instance_id:18})).status).toBe(409);
    expect((await post(restart,'/pvp-progress',{...progress,source:'native_pvpstats'})).status).toBe(200);
    expect(verified.slice(0,2)).toEqual([17,101]);
    expect(typeof verified[2]).toBe('string');
    expect((await post(restart,'/pvp-progress',progress)).status).toBe(200);
    const [events]=await db.query<any[]>(`SELECT e.event_kind,e.source_kind,i.state FROM soul_life_event e
      JOIN soul_event_inbox i ON i.event_id=e.event_id WHERE e.source_boot_id=? ORDER BY i.sequence_no`,[q.decision_id]);
    expect(events).toEqual([
      {event_kind:'pvp.entered',source_kind:'system',state:'pending'},
      {event_kind:'pvp.completed',source_kind:'system',state:'pending'},
    ]);
    const life=new ContinuousLifeStore(db),reassessment=await life.claim('pvp-reassessment',1);
    expect(reassessment?.event.kind).toBe('pvp.completed');
    expect(reassessment?.event.payload).toMatchObject({authority_decision_id:q.decision_id,
      available_adapters:[],fresh_choice_required:true,persisted_match_receipt_verified:true});
    // A scripted model fixture validates reassessment persistence only, not
    // live gameplay or permission to queue another match.
    const eventId=reassessment!.event.event_id;
    expect((await life.commit(reassessment!,{decision_id:crypto.randomUUID(),disposition:'wait',
      motivation:{change:'revise',state:{aspirations:[],concerns:[],preferences:[],uncertainties:[],
        summary:'Consider the observed match outcome before choosing again.'},evidence:[eventId]},
      relationships:[],activity:null,speech:null,attention:{routine_event_kinds:[],review_after_ms:60000},
      rationale:'The match receipt is new evidence, not consent for another queue.',evidence:[eventId]})).committed).toBe(true);
    expect((await post(restart,'/pvp-progress',{...progress,phase:'entered'})).status).toBe(409);
    expect((await post(restart,'/decide',{...q,decision_id:crypto.randomUUID()})).status).toBe(200);
    expect(calls).toBe(2);
  });
  test('fresh native idle evidence retires old attempts without certifying or replaying them',async()=>{
    await db.query('DELETE FROM soul_authority_decision'); // Disposable fixture schema only.
    const boot=crypto.randomUUID();
    await db.query('INSERT INTO soul_native_runtime(singleton,boot_id,started_ms) VALUES(1,?,?)',[boot,Date.now()-10000]);
    let calls=0,history:unknown;
    const choose=(async(input)=>{calls++;history=JSON.parse(input.user).recent_pvp_attempts;return {
      parsed:{choice:'accept',action:'queue_warsong',say:'I can try.',reason:'one match fits'},tokensIn:12,tokensOut:8};}) as typeof completeStructured;
    const app=createAuthorityRoute(()=>db,choose);
    const snapshot='1:101:0:15:0:0:1:0:0';
    const q={...request(),player_guid:101,channel:'activity',snapshot,
      options:[{action:'queue_warsong',description:'Attempt one solo Warsong queue'}]};
    expect((await post(app,'/decide',q)).status).toBe(200);
    const claim={decision_id:q.decision_id,character_guid:101,player_guid:101,snapshot};
    expect((await post(app,'/claim',claim)).status).toBe(200);
    const proof=()=>({character_guid:101,boot_id:boot,observed_ms:Date.now()-1,snapshot,source:'native_warsong_idle'});
    expect((await post(app,'/pvp-idle',proof())).status).toBe(409); // Claimed packet may still be in flight.
    await db.query("UPDATE soul_authority_decision SET created_at=NOW()-INTERVAL 2 HOUR,deadline=NOW()-INTERVAL 1 HOUR");
    for(const bad of [
      {...proof(),boot_id:crypto.randomUUID()}, {...proof(),observed_ms:Date.now()-20000},
      {...proof(),observed_ms:Date.now()+30000}, {...proof(),snapshot:'1:999:0:15:0:0:1:0:0'},
      {...proof(),snapshot:'1:101:0:15:489:17:1:0:0'}, {...proof(),source:'clock_timeout'},
      {...proof(),snapshot:'1:101:0:81:0:0:1:0:0'},
    ]) expect((await post(app,'/pvp-idle',bad)).status).toBeGreaterThanOrEqual(400);
    expect((await post(app,'/decide',{...q,decision_id:crypto.randomUUID()})).status).toBe(409);
    const restart=createAuthorityRoute(()=>db,choose);
    // A later level/activity/instance is evidence about the old attempt, not
    // eligibility or consent to queue again. Recovery makes no model call.
    const recoveryProof={...proof(),snapshot:'2:101:0:25:33:17:1:2:44'};
    const recovered=await post(restart,'/pvp-idle',recoveryProof);
    expect(recovered.status).toBe(200);
    expect(await recovered.json()).toEqual({reconciled:1,match_receipts_recovered:0,completion_certified:false,fresh_choice_required:true});
    expect(calls).toBe(1);
    expect((await (await post(restart,'/pvp-idle',proof())).json() as any).reconciled).toBe(0);
    const [ended]=await db.query<any[]>(`SELECT e.event_kind,e.payload_json,i.state FROM soul_life_event e
      JOIN soul_event_inbox i ON i.event_id=e.event_id WHERE e.source_boot_id=?`,[q.decision_id]);
    expect(ended).toHaveLength(1);
    const payload=typeof ended[0].payload_json==='string'?JSON.parse(ended[0].payload_json):ended[0].payload_json;
    expect(ended[0].event_kind).toBe('pvp.attempt.failed');expect(ended[0].state).toBe('pending');
    expect(payload).toMatchObject({native_match_end_observed:false,persisted_match_receipt_verified:false,
      reason:'native_idle_without_completion',available_adapters:[]});
    const lateReceipt=await post(restart,'/receipt',{decision_id:q.decision_id,character_guid:101,player_guid:101,outcome:'issued'});
    expect((await lateReceipt.json() as any).recorded).toBe(false);
    expect((await post(restart,'/pvp-progress',{...claim,source:'native_bg_snapshot',instance_id:17,phase:'entered'})).status).toBe(409);
    expect((await post(restart,'/claim',claim)).status).toBe(409);
    const fresh={...q,decision_id:crypto.randomUUID()};
    expect((await post(restart,'/decide',fresh)).status).toBe(200);
    expect(calls).toBe(2);
    expect(history).toEqual([{dispatch_outcome:null,observed_phase:'ended_unverified',end_reason:'native_idle_without_completion'}]);
    expect((await post(restart,'/claim',{...claim,decision_id:fresh.decision_id})).status).toBe(200);
    expect((await post(restart,'/pvp-idle',proof())).status).toBe(409); // Old observation cannot clear a new attempt.
  });
  test('lost Lua match observer recovers a durable native receipt once with atomic own reassessment',async()=>{
    // Test database only; no live/native queue or gameplay actions are sent.
    await db.query('DELETE FROM soul_authority_decision');
    const boot=crypto.randomUUID(),id=crypto.randomUUID(),snapshot='1:101:0:15:0:0:1:0:0';
    await db.execute('UPDATE soul_native_runtime SET boot_id=?,started_ms=? WHERE singleton=1',[boot,Date.now()-10000]);
    const result={choice:'accept',action:'queue_warsong',dispatch_outcome:'issued'};
    await db.execute(`INSERT INTO soul_authority_decision(decision_id,soul_id,character_guid,player_guid,
      request_hash,snapshot_hash,request_json,result_json,state,created_at,deadline)
      VALUES(?,1,101,101,?,?,?,?,'observed',NOW()-INTERVAL 2 HOUR,NOW()-INTERVAL 1 HOUR)`,
      [id,digest({}),digest(snapshot),'{}',JSON.stringify(result)]);
    let checks=0;
    const noModel=(async()=>{throw new Error('receipt recovery cannot infer or consent');}) as typeof completeStructured;
    const app=createAuthorityRoute(()=>db,noModel);
    expect((await post(app,'/pvp-progress',{decision_id:id,character_guid:101,player_guid:101,snapshot,
      source:'native_bg_snapshot',phase:'entered',instance_id:17})).status).toBe(200);
    // Route recreation has no Lua active job. Completion reads only the original
    // admitted instance/actor/entry against the bounded native receipt verifier.
    const restart=createAuthorityRoute(()=>db,noModel,async(_,instance,actor,entered)=>{
      checks++;expect(instance).toBe(17);expect(actor).toBe(101);expect(typeof entered).toBe('string');return true;
    });
    const proof=()=>({character_guid:101,boot_id:boot,observed_ms:Date.now()-1,snapshot,source:'native_warsong_idle'});
    try{
      await db.query(`CREATE TRIGGER pvp_inbox_fixture_failure BEFORE INSERT ON soul_event_inbox
        FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='fixture pvp inbox failure'`);
      expect((await post(restart,'/pvp-idle',proof())).status).toBe(500);
      const [[rolledBack]]=await db.query<any[]>('SELECT result_json FROM soul_authority_decision WHERE decision_id=?',[id]);
      const stored=typeof rolledBack.result_json==='string'?JSON.parse(rolledBack.result_json):rolledBack.result_json;
      expect(stored.pvp_phase).toBe('entered');
      await db.query('DROP TRIGGER pvp_inbox_fixture_failure');
      expect(await (await post(restart,'/pvp-idle',proof())).json()).toMatchObject({reconciled:1,match_receipts_recovered:1,
        completion_certified:false,fresh_choice_required:true});
      const before=checks;
      expect(await (await post(restart,'/pvp-idle',proof())).json()).toMatchObject({reconciled:0,match_receipts_recovered:0});
      expect(checks).toBe(before);
      const [events]=await db.query<any[]>(`SELECT e.event_kind,e.payload_json,i.state FROM soul_life_event e
        JOIN soul_event_inbox i ON i.event_id=e.event_id WHERE e.source_boot_id=? AND e.event_kind='pvp.completed'`,[id]);
      expect(events).toHaveLength(1);expect(events[0].state).toBe('pending');
      const payload=typeof events[0].payload_json==='string'?JSON.parse(events[0].payload_json):events[0].payload_json;
      expect(payload).toMatchObject({instance_id:17,persisted_match_receipt_verified:true,available_adapters:[],fresh_choice_required:true});
    }finally{await db.query('DROP TRIGGER IF EXISTS pvp_inbox_fixture_failure');}
  });
  test('all channels share lifecycle context with JEV off while pair memories remain private',async()=>{
    const priorMode=process.env.SOUL_JEV_MODE;process.env.SOUL_JEV_MODE='off';
    try {
      await db.query("INSERT INTO soul(id,creature_guid,creature_entry,name,persona_json,faction,spawn_zone) VALUES(2,2,1,'DialogueFixture','{}','alliance','fixture')");
      await db.query("INSERT INTO soul_playerbot(soul_id,character_guid,account_id,race,class) VALUES(2,201,2,1,1)");
      await db.query("INSERT INTO memory(player_guid,soul_id,speaker,content) VALUES(202,2,'player','private fixture context')");
      const [[runtime]]=await db.query<any[]>('SELECT boot_id FROM soul_native_runtime WHERE singleton=1');
      const eventId=crypto.randomUUID(),activityId=crypto.randomUUID(),life=new ContinuousLifeStore(db);
      await life.ingest({event_id:eventId,soul_id:2,source:{kind:'native',identity:'worldserver.quest',boot_id:runtime.boot_id},
        dedupe_key:'dialogue:fixture',kind:'quest.snapshot',actor_soul_id:2,actor_generation:1,
        occurred_at_ms:Date.now(),observed_at_ms:Date.now(),audience:'self',authority:'observed',payload_version:1,
        payload:{available_adapters:['quest'],eligible_target_ids:[45]}});
      await life.commit((await life.claim('dialogue-fixture',2))!,{decision_id:crypto.randomUUID(),disposition:'commit',
        motivation:{change:'revise',state:{aspirations:[],concerns:[],preferences:[],uncertainties:[],summary:'Help friends gather supplies.'},evidence:[eventId]},
        relationships:[],activity:{activity_id:activityId,purpose:'Collect supplies',adapter:'quest',
          scope:{objective:'Collect supplies',target_ids:[45],participant_soul_ids:[],item_id:null,quantity:null,max_price_copper:null,constraints:[]},
          review_after_ms:60000,expires_after_ms:300000},speech:null,attention:{routine_event_kinds:[],review_after_ms:60000},
        rationale:'Current native opportunity fits my goal.',evidence:[eventId]});
      let calls=0,seen:any;
      const app=createAuthorityRoute(()=>db,(async(input)=>{
        calls++;seen=JSON.parse(input.user);
        expect(input.budgetClass).toBe(seen.channel==='activity'?'background':'interactive');
        return infer('decline')({} as never);
      }) as typeof completeStructured);
      for(const channel of ['whisper','say','party','raid','battleground','activity']) {
        const q={...request(),character_guid:201,channel,
          ...(channel==='activity'?{player_guid:201,options:[{action:'list_auction',description:'Consider selling supplies'}]}:{})};
        expect((await post(app,'/decide',q)).status).toBe(200);
        expect(seen.persistent_motivation.summary).toBe('Help friends gather supplies.');
        expect(seen.current_activity).toMatchObject({purpose:'Collect supplies',scope:{target_ids:[45]},state:'approved'});
        expect(seen.execution_experience.attempts).toEqual([]);
        expect(seen.memories).toHaveLength(channel==='whisper'?1:0);
      }
      expect(calls).toBe(6); // No extra model calls for sharing the same self-state.
      await db.query('UPDATE soul_activity_plan SET expires_at=NOW()-INTERVAL 1 SECOND WHERE activity_id=?',[activityId]);
      expect((await post(app,'/decide',{...request(),character_guid:201,player_guid:303})).status).toBe(200);
      expect(seen.current_activity).toBeNull();expect(seen.memories).toEqual([]);
      expect(seen.persistent_motivation.summary).toBe('Help friends gather supplies.');
    } finally { if(priorMode===undefined)delete process.env.SOUL_JEV_MODE;else process.env.SOUL_JEV_MODE=priorMode; }
  });
  test('native BG scoreboard witness binds the real schema, rejects mismatches, and projects both stages',async()=>{
    const saved={mode:process.env.SOUL_JEV_MODE,cohort:process.env.SOUL_JEV_COHORT,sample:process.env.SOUL_JEV_SAMPLE_PERCENT};
    try{
      process.env.SOUL_JEV_MODE='hybrid';process.env.SOUL_JEV_SAMPLE_PERCENT='0';
      process.env.SOUL_JEV_COHORT=Array.from({length:100},(_,i)=>i+1).join(',');
      const boot=crypto.randomUUID(),id=crypto.randomUUID(),now=Date.now(),snapshot='7:101:0:15:0:0:1:0:0';
      await db.query('UPDATE soul_native_runtime SET boot_id=?,started_ms=? WHERE singleton=1',[boot,now-10000]);
      await nativeBody(boot,now);
      await db.query(`INSERT INTO soul_authority_decision(decision_id,soul_id,character_guid,player_guid,request_hash,snapshot_hash,request_json,
        result_json,state,created_at,deadline) VALUES(?,1,101,101,?,?,?,?,'observed',FROM_UNIXTIME(?/1000),NOW())`,
        [id,'0'.repeat(64),digest(snapshot),JSON.stringify({snapshot}),JSON.stringify({choice:'accept',action:'queue_warsong',dispatch_outcome:'issued'}),now-3000]);
      const entry={format:'native-warsong-score-v1',boot_id:boot,actor_generation:3,native_generation:7,character_guid:101,
        instance_id:17,map_id:489,observed_at_ms:now-2000,match_elapsed_ms:3000,phase:'entered',match_in_progress:true,
        winner_pvp_team_id:null,damage_done:10,healing_done:0,killing_blows:0,evidence_source:'native_battleground_scoreboard'};
      const q={decision_id:id,character_guid:101,player_guid:101,snapshot,source:'native_bg_snapshot',instance_id:17,phase:'entered',native_witness:entry};
      const app=createAuthorityRoute(()=>db, (async()=>{throw Error('no model allowed')}) as typeof completeStructured);
      expect((await post(app,'/pvp-progress',{...q,native_witness:{...entry,actor_generation:4}})).status).toBe(409);
      expect((await post(app,'/pvp-progress',q)).status).toBe(200);
      const terminal={...entry,phase:'completed',match_in_progress:false,winner_pvp_team_id:1,
        observed_at_ms:now-1000,match_elapsed_ms:4000,damage_done:500};
      expect((await post(app,'/pvp-progress',{...q,phase:'completed',native_witness:{...terminal,boot_id:crypto.randomUUID()}})).status).toBe(409);
      expect((await post(app,'/pvp-progress',{...q,phase:'completed',native_witness:terminal})).status).toBe(200);
      const [[row]]=await db.query<any[]>('SELECT result_json FROM soul_authority_decision WHERE decision_id=?',[id]);
      const result=typeof row.result_json==='string'?JSON.parse(row.result_json):row.result_json;
      expect(result.pvp_native_entry).toEqual(entry);expect(result.pvp_native_terminal).toEqual(terminal);
      const [events]=await db.query<any[]>("SELECT payload_json FROM soul_life_event WHERE source_identity='authority.pvp' AND source_boot_id=? ORDER BY event_kind",[id]);
      expect(events).toHaveLength(2);
      for(const event of events){const payload=typeof event.payload_json==='string'?JSON.parse(event.payload_json):event.payload_json;
        expect(payload.native_match_witness.boot_id).toBe(boot);expect(payload.native_match_witness.character_guid).toBe(101);}
    }finally{
      for(const [key,value] of Object.entries({SOUL_JEV_MODE:saved.mode,SOUL_JEV_COHORT:saved.cohort,SOUL_JEV_SAMPLE_PERCENT:saved.sample}))
        if(value===undefined)delete process.env[key];else process.env[key]=value;
    }
  });
});
