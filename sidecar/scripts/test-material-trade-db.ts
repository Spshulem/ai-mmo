// Synthetic database fault tests, not proof of native trading or earning.
import mysql from 'mysql2/promise';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {MaterialTradeStore} from '../src/living-world/material-trade-store.ts';
import {NativeSessionStore} from '../src/living-world/native-sessions.ts';
import {CommitmentStore} from '../src/living-world/commitments.ts';
const name=process.env.LIVING_WORLD_TEST_DB??'';
if(!/^ai_mmo_trade_test_[a-z0-9_]{8,40}$/.test(name))throw Error('explicit isolated database required');
const opts={host:process.env.MYSQL_HOST,port:Number(process.env.MYSQL_PORT??3306),user:process.env.MYSQL_USER,password:process.env.MYSQL_PASSWORD};
const admin=await mysql.createConnection(opts);let created=false;
try{
 await admin.query(`CREATE DATABASE \`${name}\``);created=true;
 const db=mysql.createPool({...opts,database:name,connectionLimit:24,multipleStatements:true});
 try{
  for(const file of ['025_living_world_work.sql','027_living_world_commitments.sql','028_native_actor_sessions.sql']){
   const sql=await Bun.file(new URL(`../../sql/ai_mmo/${file}`,import.meta.url)).text();
   assert.deepEqual(sql.match(/\bUSE\s+[^;]+;/gi),['USE ai_mmo;']);await db.query(sql.replace('USE ai_mmo;',''));
  }
  await db.query('CREATE TABLE soul_playerbot(soul_id BIGINT PRIMARY KEY,character_guid BIGINT UNIQUE)');
  await db.query('INSERT INTO soul_playerbot VALUES(7,70),(8,80)');
  let now=20000,allowOffer=false,allowReceipt=false;
  const cohort=new Set([7,8]),boot=randomUUID(),native=new NativeSessionStore(db,cohort,()=>now);
  await native.boot({boot_id:boot,started_ms:now});
  for(const soul of cohort)await native.observe({boot_id:boot,soul_id:soul,character_guid:soul*10,generation:1,
   sequence_number:1,online:true,is_bot:true,observed_ms:now});
  const terms={kind:'material_trade',supplier_soul_id:7,recipient_soul_id:8,demand_id:randomUUID(),demand_version:1,
   item_id:2589,stack_guid:100,count:5,price_copper:20,supplier_reserve:2,recipient_gold_reserve:100};
  const p={commitment_id:randomUUID(),source_event_id:randomUUID(),participants:[7,8],terms,deadline_ms:50000};
  // Deliberately synthetic authority: tests store transactions, not native consent.
  const commitments=new CommitmentStore(db,async()=>{},()=>now);
  await commitments.propose(p);
  const accept=(soul:number,version:number)=>commitments.transition({operation_id:randomUUID(),commitment_id:p.commitment_id,
   expected_version:version,actor_soul_id:soul,evidence_id:randomUUID(),action:'accept'});
  await accept(7,0);
  const authority={offer:async()=>{if(!allowOffer)throw Error('offer denied');},receipt:async()=>{if(!allowReceipt)throw Error('receipt denied');}};
  const store=new MaterialTradeStore(db,cohort,authority,()=>now);
  const i={operation_id:randomUUID(),commitment_id:p.commitment_id,boot_id:boot,expected_version:2,
   supplier:{soul_id:7,character_guid:70,generation:1},recipient:{soul_id:8,character_guid:80,generation:1},terms,issued_ms:now,expires_ms:40000};
  allowOffer=true;await assert.rejects(()=>store.issue({...i,expected_version:1})); // One acceptance is insufficient.
  await accept(8,1);allowOffer=false;await assert.rejects(()=>store.issue(i));allowOffer=true;
  await assert.rejects(()=>store.issue({...i,recipient:{...i.recipient,generation:2}}));
  const results=await Promise.all(Array.from({length:20},()=>store.issue(i)));
  assert.equal(results.filter(r=>r.command_authorized).length,1);
  await assert.rejects(()=>store.issue({...i,operation_id:randomUUID()}));
  const restarted=new MaterialTradeStore(db,cohort,authority,()=>now);
  assert.equal((await restarted.issue(i)).command_authorized,false);
  const receipt={format:'native-material-trade-v1',operation_id:i.operation_id,commitment_id:p.commitment_id,boot_id:boot,
   expected_version:2,supplier:i.supplier,recipient:i.recipient,item_id:2589,stack_guid:100,count:5,observed_ms:now,
   attempted:true,native_trade_completed:true,supplier_inventory:{before:7,after:2},recipient_inventory:{before:1,after:6},
   supplier_money:{before:100,after:120},recipient_money:{before:120,after:100}};
  const ack={receipt_id:randomUUID(),receipt};
  await assert.rejects(()=>restarted.settle(ack));
  const [held]=await db.query<mysql.RowDataPacket[]>('SELECT c.state,p.reserved_soul_id FROM soul_commitment c JOIN soul_commitment_participant p USING(commitment_id)');
  assert.equal(held.length,2);for(const row of held){assert.equal(row.state,'indeterminate');assert.ok(row.reserved_soul_id);}
  allowReceipt=true;
  await assert.rejects(()=>restarted.settle({...ack,receipt:{...receipt,recipient_money:{before:120,after:120}}}));
  const settled=await Promise.all(Array.from({length:20},()=>restarted.settle(ack)));
  assert.equal(settled.filter(r=>!r.duplicate).length,1);
  const [done]=await db.query<mysql.RowDataPacket[]>('SELECT c.state,p.reserved_soul_id FROM soul_commitment c JOIN soul_commitment_participant p USING(commitment_id)');
  for(const row of done){assert.equal(row.state,'fulfilled');assert.equal(row.reserved_soul_id,null);}
  now=50000;assert.equal((await restarted.issue(i)).command_authorized,false);
  assert.equal((await restarted.settle(ack)).duplicate,true);
  console.log('PASS material trade journal: bilateral reservation, 20-way dispatch/settlement, restart, denied authority, exact payment');
 }finally{await db.end();}
}finally{if(created)await admin.query(`DROP DATABASE \`${name}\``);await admin.end();}
