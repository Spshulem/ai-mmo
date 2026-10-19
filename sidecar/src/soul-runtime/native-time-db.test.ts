import '../test-env.ts';
import {afterAll,beforeAll,describe,expect,test} from 'bun:test';
import mysql,{type Pool} from 'mysql2/promise';
import {ingestNativeTime,inspectNativeTime,type NativeTime} from './native-time.ts';
import {jevConfig} from '../jev.ts';

describe.skipIf(process.env.CONTINUOUS_LIFE_DB_TEST!=='1')('native productive time isolated MySQL',()=>{
  const schema=`ai_mmo_native_time_test_${crypto.randomUUID().replaceAll('-','')}`;
  const boot=crypto.randomUUID(),lease=crypto.randomUUID(),start=Math.floor(Date.now()/60000)*60000-120000;
  const cohort=Array.from({length:100},(_,i)=>i+1),config={...jevConfig(),mode:'hybrid' as const,samplePercent:0,cohort};
  let admin:Pool,db:Pool,created=false;
  beforeAll(async()=>{
    const connection={host:process.env.MYSQL_HOST??'127.0.0.1',port:Number(process.env.MYSQL_PORT??3306),
      user:process.env.MYSQL_USER??'root',password:process.env.MYSQL_PASSWORD,connectionLimit:4};
    admin=mysql.createPool(connection);await admin.query(`CREATE DATABASE \`${schema}\``);created=true;
    db=mysql.createPool({...connection,database:schema});
    for(const table of ['soul_playerbot','soul_native_runtime','soul_activity_event','soul_activity_execution_lease'])
      await db.query(`CREATE TABLE \`${table}\` LIKE ai_mmo.\`${table}\``);
    await db.query('INSERT INTO soul_playerbot(soul_id,character_guid,account_id,race,class,level) VALUES(1,101,1,1,1,20)');
    await db.query('INSERT INTO soul_native_runtime(singleton,boot_id,started_ms) VALUES(1,?,?)',[boot,start-60000]);
    await db.query(`INSERT INTO soul_activity_execution_lease
      (lease_id,activity_id,activity_version,decision_id,soul_id,adapter,target_id,boot_id,character_guid,actor_generation,state,issued_at,expires_at)
      VALUES(?,?,1,?,1,'gather',12,?,101,4,'acknowledged',FROM_UNIXTIME(?/1000),FROM_UNIXTIME(?/1000))`,
      [lease,crypto.randomUUID(),crypto.randomUUID(),boot,start,start+180000]);
  },30000);
  afterAll(async()=>{
    if(db)await db.end();
    if(admin){
      if(created&&/^ai_mmo_native_time_test_[a-f0-9]{32}$/.test(schema))await admin.query(`DROP DATABASE \`${schema}\``);
      await admin.end();
    }
  },30000);
  const receipt=()=>({format:'native-update-intervals-v2' as const,boot_id:boot,soul_id:1,character_guid:101,
    native_generation:9,actor_generation:4,start_ms:start,end_ms:start+60000,online_ms:10000,eligible_ms:9000,
    productive_navigation_ms:500,productive_casting_ms:500,discarded_samples:0,
    actions:['navigation','gather_cast'].map(kind=>({kind,lease_id:lease,adapter:'gather',target_id:12,
      expires_at_ms:start+180000,from_ms:start+1000,to_ms:start+2000,milliseconds:500}))});
  test('v4 quest combat crosses real lease, JSON, replay and aggregate boundaries',async()=>{
    const from=start-120000,end=from+60000,questLease=crypto.randomUUID();
    await db.query(`INSERT INTO soul_activity_execution_lease
      (lease_id,activity_id,activity_version,decision_id,soul_id,adapter,target_id,boot_id,character_guid,actor_generation,state,issued_at,expires_at)
      VALUES(?,?,1,?,1,'quest',12,?,101,4,'completed',FROM_UNIXTIME(?/1000),FROM_UNIXTIME(?/1000))`,
      [questLease,crypto.randomUUID(),crypto.randomUUID(),boot,from,end+60000]);
    const r={format:'native-update-intervals-v4',boot_id:boot,soul_id:1,character_guid:101,native_generation:9,
      actor_generation:4,start_ms:from,end_ms:end,online_ms:10000,eligible_ms:9000,productive_navigation_ms:0,
      productive_casting_ms:500,productive_duel_casting_ms:0,productive_quest_casting_ms:500,
      productive_melee_ms:1000,productive_duel_melee_ms:0,discarded_samples:0,
      actions:[{kind:'quest_cast',milliseconds:500},{kind:'quest_melee',milliseconds:1000}].map(a=>({...a,
        lease_id:questLease,adapter:'quest',target_id:12,execution_target_guid:'17379390962022744065',
        expires_at_ms:end+60000,from_ms:from+1000,to_ms:from+3000}))};
    const both=await Promise.all([ingestNativeTime(db,r,config),ingestNativeTime(db,r,config)]);
    expect(both[0].event_id).toBe(both[1].event_id);
    const measured=await inspectNativeTime(db,{bootId:boot,fromMs:from,toMs:end,cohort});
    expect(measured.minute_receipts).toBe(1);expect(measured.rejected_aggregates).toBe(0);
    expect(measured.observed_productive_quest_casting_hours).toBe(500/3600000);
    expect(measured.observed_productive_melee_hours).toBe(1000/3600000);
    expect(measured.observed_productive_hours_lower_bound).toBe(1500/3600000);
    expect(measured.lifecycle_certified).toBe(false);
    await expect(ingestNativeTime(db,{...r,actions:r.actions.map(a=>({...a,execution_target_guid:'17379390962022744066'}))},config))
      .rejects.toThrow('replay_conflict');
    await expect(ingestNativeTime(db,{...r,actor_generation:5},config)).rejects.toThrow('lease_binding');
    // Retain the original legacy tests' one-row assertions and isolated scope.
    await db.query('DELETE FROM soul_activity_event WHERE event_id=?',[both[0].event_id]);
  });
  test('native v2 receipts conserve per-kind time through actual JSON SQL and immutable retries',async()=>{
    const r=receipt();
    const both=await Promise.all([ingestNativeTime(db,r,config),ingestNativeTime(db,r,config)]);
    expect(both[0].event_id).toBe(both[1].event_id);
    const [events]=await db.query<any[]>('SELECT COUNT(*) n FROM soul_activity_event');expect(Number(events[0].n)).toBe(1);
    const measured=await inspectNativeTime(db,{bootId:boot,fromMs:start-60000,toMs:start+120000,cohort});
    expect(measured.minute_receipts).toBe(1);
    expect(measured.observed_productive_navigation_hours).toBe(500/3600000);
    expect(measured.observed_productive_casting_hours).toBe(500/3600000);
    expect(measured.observed_productive_hours_lower_bound).toBe(1000/3600000);
    expect(measured.lifecycle_certified).toBe(false);expect(measured.rejected_aggregates).toBe(0);
    await expect(ingestNativeTime(db,{...r,productive_casting_ms:600,
      actions:r.actions.map(a=>a.kind==='gather_cast'?{...a,milliseconds:600}:a)},config)).rejects.toThrow('replay_conflict');
    await expect(ingestNativeTime(db,{...r,actions:r.actions.map(a=>({...a,lease_id:crypto.randomUUID()}))},config)).rejects.toThrow('missing_lease');
    await expect(ingestNativeTime(db,{...r,actor_generation:5},config)).rejects.toThrow('lease_binding');
    const [after]=await db.query<any[]>('SELECT COUNT(*) n FROM soul_activity_event');expect(Number(after[0].n)).toBe(1);
  });
  test('legacy v1 minutes remain valid and cannot manufacture casting totals',async()=>{
    const r={format:'native-update-intervals-v1',boot_id:boot,soul_id:1,character_guid:101,native_generation:9,
      actor_generation:4,start_ms:start-60000,end_ms:start,online_ms:1000,eligible_ms:800,
      productive_navigation_ms:0,discarded_samples:0,actions:[]};
    await ingestNativeTime(db,r,config);
    const measured=await inspectNativeTime(db,{bootId:boot,fromMs:start-60000,toMs:start,cohort});
    expect(measured.minute_receipts).toBe(1);expect(measured.observed_productive_casting_hours).toBe(0);
    expect(measured.observed_productive_navigation_hours).toBe(0);expect(measured.productive_hours).toBeNull();
  });
  test('legacy durable receipt, concurrent retry, conflict, lease join and boot-scoped aggregate',async()=>{
    const from=start+60000,end=start+120000,questLease=crypto.randomUUID();
    await db.query(`INSERT INTO soul_activity_execution_lease
      (lease_id,activity_id,activity_version,decision_id,soul_id,adapter,target_id,boot_id,character_guid,actor_generation,state,issued_at,expires_at)
      VALUES(?,?,1,?,1,'quest',12,?,101,4,'failed',FROM_UNIXTIME(?/1000),FROM_UNIXTIME(?/1000))`,
      [questLease,crypto.randomUUID(),crypto.randomUUID(),boot,from,end+60000]);
    const r:NativeTime={format:'native-update-intervals-v1',boot_id:boot,soul_id:1,character_guid:101,native_generation:9,
      actor_generation:4,start_ms:from,end_ms:end,online_ms:30000,eligible_ms:20000,productive_navigation_ms:1000,
      discarded_samples:2,actions:[{lease_id:questLease,adapter:'quest',target_id:12,expires_at_ms:end+60000,
        from_ms:from+1000,to_ms:from+3000,milliseconds:1000}]};
    const results=await Promise.all([ingestNativeTime(db,r,config),ingestNativeTime(db,r,config)]);
    expect(results[0]).toEqual(results[1]);
    await expect(ingestNativeTime(db,{...r,native_generation:10},config)).rejects.toThrow('replay_conflict');
    await expect(ingestNativeTime(db,{...r,actor_generation:5},config)).rejects.toThrow('lease_binding');
    const aggregate=await inspectNativeTime(db,{bootId:boot,fromMs:from,toMs:end,cohort});
    expect(aggregate.minute_receipts).toBe(1);expect(aggregate.observed_productive_navigation_hours).toBe(1000/3600000);
    expect(aggregate.observed_eligible_hours).toBe(20000/3600000);expect(aggregate.lifecycle_certified).toBe(false);
    const wrong=await inspectNativeTime(db,{bootId:crypto.randomUUID(),fromMs:from,toMs:end,cohort});
    expect(wrong.minute_receipts).toBe(0);
  });
});
