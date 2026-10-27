// Isolated SQL fixture only. Never reads or modifies live inventories.
import mysql from 'mysql2/promise';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {ItemDemandStore} from '../src/living-world/item-demand.ts';
import {NativeSessionStore} from '../src/living-world/native-sessions.ts';
import {ProfessionPreferenceStore} from '../src/living-world/profession-preferences.ts';
import {readDemandInspection} from '../src/living-world/demand-inspection.ts';
import {demandMemory} from '../src/living-world/demand-memory.ts';
const name=process.env.LIVING_WORLD_TEST_DB??'';
if(!/^ai_mmo_demand_test_[a-z0-9_]{8,40}$/.test(name))throw Error('explicit isolated test database required');
const opts={host:process.env.MYSQL_HOST,port:Number(process.env.MYSQL_PORT??3306),user:process.env.MYSQL_USER,password:process.env.MYSQL_PASSWORD};
const admin=await mysql.createConnection(opts);let created=false;
try{
  await admin.query(`CREATE DATABASE \`${name}\``);created=true;
  const db=mysql.createPool({...opts,database:name,connectionLimit:24,multipleStatements:true});
  try{
    for(const file of ['028_native_actor_sessions.sql','029_profession_preferences.sql','030_item_demand.sql']){
      const sql=await Bun.file(new URL(`../../sql/ai_mmo/${file}`,import.meta.url)).text();
      assert.deepEqual(sql.match(/\bUSE\s+[^;]+;/gi),['USE ai_mmo;']);await db.query(sql.replace('USE ai_mmo;',''));
    }
    await db.query('CREATE TABLE soul_playerbot(soul_id BIGINT PRIMARY KEY,character_guid BIGINT UNIQUE)');
    await db.query('INSERT INTO soul_playerbot VALUES(7,70),(8,80)');
    await db.execute('INSERT INTO soul_profession_preference VALUES(8,1,?,20000)',['[171]']);
    const cohort=new Set([7,8]);let now=20000;const boot=randomUUID();
    const registry=new NativeSessionStore(db,cohort,()=>now);
    await registry.boot({boot_id:boot,started_ms:10000});
    await registry.observe({boot_id:boot,soul_id:7,character_guid:70,generation:1,sequence_number:1,online:true,is_bot:true,observed_ms:now});
    await registry.observe({boot_id:boot,soul_id:8,character_guid:80,generation:1,sequence_number:1,online:true,is_bot:true,observed_ms:now});
    const store=new ItemDemandStore(db,cohort,()=>now);
    const q={event_id:randomUUID(),boot_id:boot,soul_id:7,character_guid:70,generation:1,item_id:118,
      expected_version:0,desired_count:5,owned_count:2,usable:true,observed_ms:now};
    const results=await Promise.all(Array.from({length:20},()=>store.observe(q)));
    assert.equal(results.filter(r=>!r.duplicate).length,1);
    assert(results.every(r=>r.version===1&&r.remaining===3));
    assert.equal((await readDemandInspection(db,7,now)).demands[0]!.state,'active_at_sample');
    assert((await demandMemory(db,7,now)).includes('Minor Healing Potion'));
    const planner=new ProfessionPreferenceStore(db,cohort,()=>now);
    const request={boot_id:boot,soul_id:8,character_guid:80,generation:1,expected_version:1,
      snapshot:{observed_ms:now,skills:[{skill_id:171,rank:1}],
        recipes:[{spell_id:2330,skill_id:171,required_rank:1,output:{item_id:118,count:1},reagents:[{item_id:2447,count:1}]}],
        inventory:[{item_id:2447,count:5}],reserves:[{item_id:2447,count:1}]}};
    const planned=await planner.planNative(request,true);
    assert.equal(planned.available,true);
    assert.deepEqual(planned.demand_revision,{demand_id:q.event_id,version:1,soul_id:7});
    await assert.rejects(()=>planner.planNative({...request,demand:[]},true));
    // An online crafter cannot use another body's offline or expired demand.
    await db.query('UPDATE soul_native_actor_session SET online=0 WHERE soul_id=7');
    assert.equal((await readDemandInspection(db,7,now)).demands[0]!.state,'session_unavailable');
    assert.equal((await planner.planNative(request,true)).available,false);
    await db.query('UPDATE soul_native_actor_session SET online=1 WHERE soul_id=7');
    now=50000;
    assert.equal((await readDemandInspection(db,7,now)).demands[0]!.state,'expired');
    assert.equal(await demandMemory(db,7,now),'');
    await registry.observe({boot_id:boot,soul_id:8,character_guid:80,generation:1,sequence_number:2,online:true,is_bot:true,observed_ms:now});
    assert.equal((await planner.planNative({...request,snapshot:{...request.snapshot,observed_ms:now}},true)).available,false);
    now=20000;
    const competitors=await Promise.allSettled(Array.from({length:20},()=>store.observe({...q,event_id:randomUUID(),expected_version:1,owned_count:5})));
    assert.equal(competitors.filter(r=>r.status==='fulfilled').length,1);
    const [rows]=await db.query<mysql.RowDataPacket[]>('SELECT * FROM soul_item_demand');
    assert.equal(rows.length,1);assert.equal(rows[0]!.demand_id,q.event_id);
    assert.equal(Number(rows[0]!.version),2);assert.equal(Number(rows[0]!.remaining),0);
    assert.equal((await readDemandInspection(db,7,now)).demands[0]!.state,'no_shortage_observed');
    await db.query('UPDATE soul_native_actor_session SET observed_ms=20000 WHERE soul_id=8');
    assert.equal((await planner.planNative(request,true)).available,false);
    await assert.rejects(()=>store.observe({...q,owned_count:0}));
    now=60000;await registry.boot({boot_id:randomUUID(),started_ms:now});
    const restarted=new ItemDemandStore(db,cohort,()=>now);
    assert.equal((await restarted.observe(q)).duplicate,true);
    await assert.rejects(()=>restarted.observe({...q,event_id:randomUUID(),expected_version:2,observed_ms:now}));
    const [events]=await db.query<mysql.RowDataPacket[]>('SELECT COUNT(*) n FROM soul_item_demand_event');
    assert.equal(Number(events[0]!.n),2);
    console.log('PASS: concurrent receipts, cross-soul stored-demand planning, injected demand rejection, offline/expired/fulfilled filtering and restart rejection (isolated database)');
  }finally{await db.end();}
}finally{if(created)await admin.query(`DROP DATABASE \`${name}\``);await admin.end();}
