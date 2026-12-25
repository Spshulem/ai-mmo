// Isolated SQL fixture only; does not change real characters or preferences.
import mysql from "mysql2/promise";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {ProfessionPreferenceStore} from "../src/living-world/profession-preferences.ts";
import {NativeSessionStore} from "../src/living-world/native-sessions.ts";
const name=process.env.LIVING_WORLD_TEST_DB??"";
if(!/^ai_mmo_prof_test_[a-z0-9_]{8,40}$/.test(name))throw Error("explicit isolated test database required");
const opts={host:process.env.MYSQL_HOST,port:Number(process.env.MYSQL_PORT??3306),user:process.env.MYSQL_USER,password:process.env.MYSQL_PASSWORD};
const admin=await mysql.createConnection(opts);let created=false;
try{
  await admin.query(`CREATE DATABASE \`${name}\``);created=true;
  const real=mysql.createPool({...opts,database:name,connectionLimit:24,multipleStatements:true});
  // Redirect the one qualified native-skill read to the isolated fixture.
  // Production store code and transaction/locking semantics remain unchanged.
  const db=new Proxy(real,{get(target,key){
    if(key==='getConnection')return async()=>{
      const conn=await target.getConnection();
      return new Proxy(conn,{get(c,k){
        if(k==='execute')return (sql:string,args?:Array<string|number|boolean|null>)=>c.execute(sql.replaceAll('acore_characters.character_skills','character_skills'),args);
        const value=Reflect.get(c,k);return typeof value==='function'?value.bind(c):value;
      }});
    };
    const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
  }});
  try{
    for(const file of ['028_native_actor_sessions.sql','029_profession_preferences.sql']){
      const sql=await Bun.file(new URL(`../../sql/ai_mmo/${file}`,import.meta.url)).text();
      assert.deepEqual(sql.match(/\bUSE\s+[^;]+;/gi),['USE ai_mmo;']);await db.query(sql.replace('USE ai_mmo;',''));
    }
    await db.query('CREATE TABLE soul_playerbot(soul_id BIGINT PRIMARY KEY,character_guid BIGINT UNIQUE)');
    await db.query('CREATE TABLE character_skills(guid BIGINT,skill INT,value INT,PRIMARY KEY(guid,skill))');
    await db.query('INSERT INTO soul_playerbot VALUES(7,70)');await db.query('INSERT INTO character_skills VALUES(70,164,25)');
    const cohort=new Set([7]);let now=20000;const boot=randomUUID();
    const registry=new NativeSessionStore(db,cohort,()=>now);
    await registry.boot({boot_id:boot,started_ms:10000});
    await registry.observe({boot_id:boot,soul_id:7,character_guid:70,generation:1,sequence_number:1,online:true,is_bot:true,observed_ms:now});
    const store=new ProfessionPreferenceStore(db,cohort,()=>now);
    const q={event_id:randomUUID(),boot_id:boot,soul_id:7,character_guid:70,generation:1,expected_version:0,observed_ms:now,preferred_skills:[164]};
    const results=await Promise.all(Array.from({length:20},()=>store.update(q)));
    assert.equal(results.filter(r=>!r.duplicate).length,1);assert(results.every(r=>r.version===1));
    const competitors=await Promise.allSettled(Array.from({length:20},()=>store.update({...q,event_id:randomUUID(),expected_version:1,preferred_skills:[]})));
    assert.equal(competitors.filter(r=>r.status==='fulfilled').length,1);
    assert.equal((await store.read(7)).version,2);
    await assert.rejects(()=>store.update({...q,preferred_skills:[]}));
    await assert.rejects(()=>store.update({...q,event_id:randomUUID(),expected_version:2,preferred_skills:[165]}));
    now=60000;const newBoot=randomUUID();await registry.boot({boot_id:newBoot,started_ms:now});
    const restarted=new ProfessionPreferenceStore(db,cohort,()=>now);
    assert.deepEqual((await restarted.read(7)).preferred_skills,[]);
    assert.equal((await restarted.update(q)).duplicate,true);
    await assert.rejects(()=>restarted.update({...q,event_id:randomUUID(),expected_version:2}));
    const [events]=await db.query<mysql.RowDataPacket[]>('SELECT COUNT(*) n FROM soul_profession_preference_event');
    assert.equal(Number(events[0]!.n),2);
    console.log('PASS: 20 duplicate writes, 20 competing revisions, immutable receipts, unknown skill rejection and restart persistence (isolated database)');
  }finally{await real.end();}
}finally{if(created)await admin.query(`DROP DATABASE \`${name}\``);await admin.end();}
