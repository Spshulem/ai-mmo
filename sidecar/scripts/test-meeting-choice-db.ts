// Isolated model-intent tests. No provider calls and no native commands.
import mysql from 'mysql2/promise';
import assert from 'node:assert/strict';
import {randomUUID as uuid} from 'node:crypto';
import {MeetingChoiceStore} from '../src/living-world/meeting-choice-store.ts';
import {payloadHash} from '../src/living-world/actions.ts';
import {normalizePolicy} from '../src/living-world/policy.ts';
import {generateSyntheticPlayerProfile} from '../src/living-population.ts';
import type {RendezvousScope} from '../src/living-world/rendezvous.ts';
import type {ChoiceContext} from '../src/living-world/meeting-choice.ts';
import {createMeetingChoiceWorker} from '../src/living-world/meeting-choice-worker.ts';
const name=process.env.LIVING_WORLD_TEST_DB??'';
if(!/^ai_mmo_choice_test_[a-z0-9_]{8,32}$/.test(name))throw Error('explicit isolated database required');
const opts={host:process.env.MYSQL_HOST,port:Number(process.env.MYSQL_PORT??3306),user:process.env.MYSQL_USER,password:process.env.MYSQL_PASSWORD};
const admin=await mysql.createConnection(opts);let created=false;
try{
 await admin.query(`CREATE DATABASE \`${name}\``);created=true;
 const db=mysql.createPool({...opts,database:name,connectionLimit:24,multipleStatements:true});
 try{
  const sql=await Bun.file(new URL('../../sql/ai_mmo/035_meeting_choice.sql',import.meta.url)).text();
  await db.query(sql.replace('USE ai_mmo;',''));
  let now=10000,calls=0;
  const scope:RendezvousScope={commitment_id:uuid(),boot_id:uuid(),supplier:{soul_id:7,character_guid:70,generation:1},
   recipient:{soul_id:8,character_guid:80,generation:1},terms:{kind:'rendezvous',supplier_soul_id:7,recipient_soul_id:8,
    craft_operation_id:uuid(),demand_id:uuid(),item_id:41510,count:1,meeting:{spawn_id:123,map_id:571,phase_mask:1,x:0,y:0,z:0}}};
  const context:ChoiceContext={role:'supplier',item_id:41510,count:1,obligation:'produced_undelivered',
   preferences:normalizePolicy(generateSyntheticPlayerProfile(7,'meeting-choice-test')),own_meeting_history:''};
  const infer=async()=>{calls++;await Bun.sleep(30);return {choice:'meet',reason:'honor_owed_work'};};
  const store=new MeetingChoiceStore(db,()=>now),check=async()=>{};
  const results=await Promise.all(Array.from({length:20},()=>store.evaluate(scope,7,context,infer,check)));
  assert.equal(calls,1);assert.equal(results.filter(r=>!r.duplicate).length,1);
  assert(results.every(r=>!r.command_authorized));
  const replay=await new MeetingChoiceStore(db,()=>now).evaluate(scope,7,context,infer,check);
  assert.equal(replay.state,'complete');assert.equal(replay.decision?.choice,'meet');assert.equal(calls,1);
  await assert.rejects(()=>store.evaluate({...scope,boot_id:uuid()},7,context,infer,check));
  await assert.rejects(()=>store.evaluate(scope,7,{...context,count:2},infer,check));
  const pending={...scope,commitment_id:uuid()};
  await db.execute('INSERT INTO soul_meeting_choice(commitment_id,soul_id,request_id,scope_hash,context_hash,created_ms,expires_ms) VALUES(?,?,?,?,?,?,?)',
   [pending.commitment_id,7,uuid(),payloadHash(pending),payloadHash(context),now,now+60000]);
  assert.equal((await store.evaluate(pending,7,context,infer,check)).state,'pending');assert.equal(calls,1);
  now+=60001;
  assert.equal((await store.evaluate(pending,7,context,infer,check)).state,'expired');
  assert.equal((await store.evaluate(scope,7,context,infer,check)).state,'expired');assert.equal(calls,1);
  const invalidated={...scope,commitment_id:uuid()};let validations=0;
  const stale=await store.evaluate(invalidated,7,context,infer,async()=>{if(++validations===2)throw Error('changed actor');});
  assert.equal(stale.decision?.choice,'defer');assert.equal(calls,2);
  await store.evaluate(invalidated,7,context,infer,check);assert.equal(calls,2);
  await db.execute("UPDATE soul_meeting_choice SET result_hash=? WHERE commitment_id=?",['0'.repeat(64),invalidated.commitment_id]);
  await assert.rejects(()=>store.evaluate(invalidated,7,context,infer,check));assert.equal(calls,2);
  const scheduled={...scope,commitment_id:uuid()};let scheduledCalls=0;
  const config={enabled:true,execution:false as const,nativeEvidence:true,cohort:[7,8],rendezvousScope:scheduled};
  const evaluate=(s:RendezvousScope,soul:number)=>store.evaluate(s,soul,{...context,role:soul===7?'supplier':'recipient'},async()=>{
   scheduledCalls++;await Bun.sleep(30);return {choice:'meet',reason:soul===7?'honor_owed_work':'need_item'};
  },check);
  const workerA=createMeetingChoiceWorker(config,now+60000,evaluate,()=>now),workerB=createMeetingChoiceWorker(config,now+60000,evaluate,()=>now);
  await Promise.all([workerA.tick(),workerA.tick(),workerB.tick()]);
  assert.equal(scheduledCalls,2);
  await createMeetingChoiceWorker(config,now+60000,evaluate,()=>now).tick();assert.equal(scheduledCalls,2);
  console.log('PASS durable meeting choices: 20-way single inference, restart replay, pending/expired no-retry, scope collision, stale-grounding defer, tamper rejection, concurrent workers and worker restart; no native authority');
 }finally{await db.end();}
}finally{if(created)await admin.query(`DROP DATABASE \`${name}\``);await admin.end();}
