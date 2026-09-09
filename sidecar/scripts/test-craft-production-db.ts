// Storage-only fixture: authority callbacks below are synthetic, not native proof.
import mysql from 'mysql2/promise';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {CraftProductionStore} from '../src/living-world/craft-production-store.ts';
import {NativeSessionStore} from '../src/living-world/native-sessions.ts';
import {CommitmentStore} from '../src/living-world/commitments.ts';
const name=process.env.LIVING_WORLD_TEST_DB??'';
if(!/^ai_mmo_production_test_[a-z0-9_]{8,40}$/.test(name))throw Error('explicit isolated database required');
const opts={host:process.env.MYSQL_HOST,port:Number(process.env.MYSQL_PORT??3306),user:process.env.MYSQL_USER,password:process.env.MYSQL_PASSWORD};
const admin=await mysql.createConnection(opts);let created=false;
try{
 await admin.query(`CREATE DATABASE \`${name}\``);created=true;
 const db=mysql.createPool({...opts,database:name,connectionLimit:24,multipleStatements:true});
 try{
  for(const file of ['027_living_world_commitments.sql','028_native_actor_sessions.sql']){
   const sql=await Bun.file(new URL(`../../sql/ai_mmo/${file}`,import.meta.url)).text();
   assert.deepEqual(sql.match(/\bUSE\s+[^;]+;/gi),['USE ai_mmo;']);await db.query(sql.replace('USE ai_mmo;',''));
  }
  await db.query('CREATE TABLE soul_playerbot(soul_id BIGINT PRIMARY KEY,character_guid BIGINT UNIQUE)');
  await db.query('INSERT INTO soul_playerbot VALUES(7,70)');
  let now=20000,allowOffer=false,allowReceipt=false;
  const cohort=new Set([7]),boot=randomUUID(),native=new NativeSessionStore(db,cohort,()=>now);
  await native.boot({boot_id:boot,started_ms:now});
  await native.observe({boot_id:boot,soul_id:7,character_guid:70,generation:1,sequence_number:1,online:true,is_bot:true,observed_ms:now});
  const terms={kind:'craft_production',spell_id:2331,skill_id:171,demand_id:randomUUID(),demand_version:1,
    inputs:[{item_id:3371,count:1,reserve:2}],output:{item_id:2455,count:1}};
  const proposal={commitment_id:randomUUID(),source_event_id:randomUUID(),participants:[7],terms,deadline_ms:50000};
  const commitments=new CommitmentStore(db,async()=>{},()=>now);
  await commitments.propose(proposal);
  await commitments.transition({operation_id:randomUUID(),commitment_id:proposal.commitment_id,expected_version:0,
    actor_soul_id:7,evidence_id:proposal.source_event_id,action:'accept'});
  const store=new CraftProductionStore(db,cohort,{
    offer:async()=>{if(!allowOffer)throw Error('fixture authority denied offer');},
    receipt:async()=>{if(!allowReceipt)throw Error('fixture authority denied receipt');},
  },()=>now);
  const {kind,...craft}=terms;
  const intent={...craft,operation_id:randomUUID(),commitment_id:proposal.commitment_id,boot_id:boot,soul_id:7,
    character_guid:70,generation:1,expected_version:1,issued_ms:now,expires_ms:40000};
  await assert.rejects(()=>store.issue(intent));
  allowOffer=true;
  await assert.rejects(()=>store.issue({...intent,demand_version:2}));
  await assert.rejects(()=>store.issue({...intent,generation:2}));
  const issued=await Promise.all(Array.from({length:20},()=>store.issue(intent)));
  assert.equal(issued.filter(r=>r.command_authorized).length,1);
  await assert.rejects(()=>store.issue({...intent,operation_id:randomUUID()}));
  const receipt={format:'native-craft-production-v1',operation_id:intent.operation_id,commitment_id:intent.commitment_id,
    boot_id:boot,soul_id:7,character_guid:70,generation:1,expected_version:1,spell_id:2331,skill_id:171,
    observed_ms:now,attempted:true,cast_succeeded:true,inputs:[{item_id:3371,before:3,after:2}],
    output:{item_id:2455,before:0,after:1},skill_before:25,skill_after:26};
  const ack={receipt_id:randomUUID(),receipt};
  await assert.rejects(()=>store.settle(ack));
  const [held]=await db.query<mysql.RowDataPacket[]>('SELECT c.state,p.reserved_soul_id FROM soul_commitment c JOIN soul_commitment_participant p USING(commitment_id)');
  assert.equal(held[0]!.state,'indeterminate');assert.equal(Number(held[0]!.reserved_soul_id),7);
  allowReceipt=true;
  await assert.rejects(()=>store.settle({...ack,receipt:{...receipt,inputs:[{item_id:3371,before:3,after:3}]}}));
  const settled=await Promise.all(Array.from({length:20},()=>store.settle(ack)));
  assert.equal(settled.filter(r=>!r.duplicate).length,1);
  const [done]=await db.query<mysql.RowDataPacket[]>('SELECT c.state,p.reserved_soul_id FROM soul_commitment c JOIN soul_commitment_participant p USING(commitment_id)');
  assert.equal(done[0]!.state,'fulfilled');assert.equal(done[0]!.reserved_soul_id,null);
  now=60000;await native.boot({boot_id:randomUUID(),started_ms:now});
  assert.equal((await store.issue(intent)).command_authorized,false);
  assert.equal((await store.settle(ack)).duplicate,true);
  console.log('PASS: isolated crafting storage, authority denial, exact terms, 20 dispatch/settlement retries, retained uncertainty and restart no-replay; native casting unverified');
 }finally{await db.end();}
}finally{if(created)await admin.query(`DROP DATABASE \`${name}\``);await admin.end();}
