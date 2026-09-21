import '../test-env.ts';
import {afterAll,beforeAll,describe,expect,test} from 'bun:test';
import mysql,{type Pool} from 'mysql2/promise';
import {createAuthorityRoute} from './authority-route.ts';
import {inspectAuthority} from './authority-inspector.ts';
import {digest} from './authority.ts';
import type {completeStructured} from '../llm.ts';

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
      'soul_commitment_participant','soul_commitment_event','soul_world_event','soul_native_runtime'])
      await db.query(`CREATE TABLE \`${table}\` LIKE ai_mmo.\`${table}\``);
    const migration=await Bun.file(process.env.AUTHORITY_MIGRATION_PATH??new URL('../../../sql/ai_mmo/039_soul_decision_authority.sql',import.meta.url)).text();
    await db.query(migration);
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
    expect((await post(app,'/decide',q)).status).toBe(200);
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
    expect((await post(restart,'/pvp-progress',{...progress,phase:'entered'})).status).toBe(200);
    expect((await post(restart,'/pvp-progress',{...progress,instance_id:18})).status).toBe(409);
    expect((await post(restart,'/pvp-progress',{...progress,source:'native_pvpstats',instance_id:18})).status).toBe(409);
    expect((await post(restart,'/pvp-progress',{...progress,source:'native_pvpstats'})).status).toBe(200);
    expect(verified.slice(0,2)).toEqual([17,101]);
    expect(typeof verified[2]).toBe('string');
    expect((await post(restart,'/pvp-progress',progress)).status).toBe(200);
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
    const snapshot='1:101:0:55:0:0:1:0:0';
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
      {...proof(),observed_ms:Date.now()+30000}, {...proof(),snapshot:'1:999:0:55:0:0:1:0:0'},
      {...proof(),snapshot:'1:101:0:55:489:17:1:0:0'}, {...proof(),source:'clock_timeout'},
    ]) expect((await post(app,'/pvp-idle',bad)).status).toBeGreaterThanOrEqual(400);
    expect((await post(app,'/decide',{...q,decision_id:crypto.randomUUID()})).status).toBe(409);
    const restart=createAuthorityRoute(()=>db,choose);
    const recovered=await post(restart,'/pvp-idle',proof());
    expect(recovered.status).toBe(200);
    expect(await recovered.json()).toEqual({reconciled:1,completion_certified:false,fresh_choice_required:true});
    expect(calls).toBe(1);
    expect((await (await post(restart,'/pvp-idle',proof())).json() as any).reconciled).toBe(0);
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
});
