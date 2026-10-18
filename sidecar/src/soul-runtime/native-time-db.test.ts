import '../test-env.ts';
import {beforeAll,afterAll,describe,expect,test} from 'bun:test';
import mysql,{type Pool} from 'mysql2/promise';
import {jevConfig} from '../jev.ts';
import {ingestNativeTime,inspectNativeTime,type NativeTime} from './native-time.ts';
describe.skipIf(process.env.CONTINUOUS_LIFE_DB_TEST!=='1')('native time real schema',()=>{
  const schema='ai_mmo_time_test_'+crypto.randomUUID().replaceAll('-',''),boot=crypto.randomUUID();
  let admin:Pool,db:Pool,created=false;
  const config={...jevConfig(),mode:'hybrid' as const,samplePercent:0,cohort:Array.from({length:100},(_,i)=>i+1)};
  beforeAll(async()=>{
    const options={host:process.env.MYSQL_HOST??'127.0.0.1',port:Number(process.env.MYSQL_PORT??3306),
      user:process.env.MYSQL_USER??'root',password:process.env.MYSQL_PASSWORD};
    admin=mysql.createPool(options);await admin.query(`CREATE DATABASE \`${schema}\``);created=true;
    db=mysql.createPool({...options,database:schema});
    for(const t of ['soul_activity_event','soul_playerbot','soul_native_runtime','soul_activity_execution_lease'])
      await db.query(`CREATE TABLE \`${t}\` LIKE ai_mmo.\`${t}\``);
    await db.query('INSERT INTO soul_playerbot(soul_id,character_guid,account_id,race,class,level) VALUES(1,101,1,1,1,20)');
    await db.query('INSERT INTO soul_native_runtime(singleton,boot_id,started_ms) VALUES(1,?,1)',[boot]);
  });
  afterAll(async()=>{
    if(db)await db.end();
    if(admin){if(created&&/^ai_mmo_time_test_[a-f0-9]{32}$/.test(schema))await admin.query(`DROP DATABASE \`${schema}\``);await admin.end();}
  });
  test('durable exact receipt, concurrent retry, conflict, lease join and read-only aggregate',async()=>{
    const end=Math.floor(Date.now()/60000)*60000,start=end-60000,lease=crypto.randomUUID();
    await db.query(`INSERT INTO soul_activity_execution_lease
      (lease_id,activity_id,activity_version,decision_id,soul_id,adapter,target_id,boot_id,character_guid,actor_generation,state,issued_at,expires_at)
      VALUES(?,?,1,?,1,'quest',12,?,101,4,'failed',FROM_UNIXTIME(?/1000),FROM_UNIXTIME(?/1000))`,
      [lease,crypto.randomUUID(),crypto.randomUUID(),boot,start,end+60000]);
    const r:NativeTime={format:'native-update-intervals-v1',boot_id:boot,soul_id:1,character_guid:101,native_generation:9,
      actor_generation:4,start_ms:start,end_ms:end,online_ms:30000,eligible_ms:20000,productive_navigation_ms:1000,
      discarded_samples:2,actions:[{lease_id:lease,adapter:'quest',target_id:12,expires_at_ms:end+60000,
        from_ms:start+1000,to_ms:start+3000,milliseconds:1000}]};
    const results=await Promise.all([ingestNativeTime(db,r,config),ingestNativeTime(db,r,config)]);
    expect(results[0]).toEqual(results[1]);
    await expect(ingestNativeTime(db,{...r,native_generation:10},config)).rejects.toThrow('replay_conflict');
    await expect(ingestNativeTime(db,{...r,actor_generation:5},config)).rejects.toThrow('lease_binding');
    const aggregate=await inspectNativeTime(db,{bootId:boot,fromMs:start,toMs:end,cohort:config.cohort});
    expect(aggregate.minute_receipts).toBe(1);expect(aggregate.observed_productive_navigation_hours).toBe(1000/3600000);
    expect(aggregate.observed_eligible_hours).toBe(20000/3600000);expect(aggregate.lifecycle_certified).toBe(false);
    const wrong=await inspectNativeTime(db,{bootId:crypto.randomUUID(),fromMs:start,toMs:end,cohort:config.cohort});
    expect(wrong.minute_receipts).toBe(0);
  });
});
