// Synthetic database fault tests, not proof of native trading or earning.
import mysql from 'mysql2/promise';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {MaterialTradeStore} from '../src/living-world/material-trade-store.ts';
import {NativeSessionStore} from '../src/living-world/native-sessions.ts';
import {CommitmentStore} from '../src/living-world/commitments.ts';
import {MaterialTradeEvidenceStore,materialTradeCommitmentAuthority,nativeMaterialTradeAuthority} from '../src/living-world/native-material-trade-authority.ts';
import {materialTradePersistence} from '../src/living-world/material-trade-persistence.ts';
import {payloadHash} from '../src/living-world/actions.ts';
const name=process.env.LIVING_WORLD_TEST_DB??'';
if(!/^ai_mmo_trade_test_[a-z0-9_]{8,40}$/.test(name))throw Error('explicit isolated database required');
const opts={host:process.env.MYSQL_HOST,port:Number(process.env.MYSQL_PORT??3306),user:process.env.MYSQL_USER,password:process.env.MYSQL_PASSWORD};
const admin=await mysql.createConnection(opts);let created=false;
try{
 await admin.query(`CREATE DATABASE \`${name}\``);created=true;
 const db=mysql.createPool({...opts,database:name,connectionLimit:24,multipleStatements:true});
 try{
  for(const file of ['025_living_world_work.sql','027_living_world_commitments.sql','028_native_actor_sessions.sql','030_item_demand.sql','031_craft_demand_reservation.sql','032_craft_delivery.sql','034_lossless_commitment_terms.sql']){
   const sql=await Bun.file(new URL(`../../sql/ai_mmo/${file}`,import.meta.url)).text();
   assert.deepEqual(sql.match(/\bUSE\s+[^;]+;/gi),['USE ai_mmo;']);await db.query(sql.replace('USE ai_mmo;',''));
  }
  await db.query('CREATE TABLE soul_playerbot(soul_id BIGINT PRIMARY KEY,character_guid BIGINT UNIQUE)');
  await db.query('INSERT INTO soul_playerbot VALUES(7,70),(8,80)');
  await db.query('CREATE TABLE characters(guid BIGINT PRIMARY KEY,money BIGINT NOT NULL)');
  await db.query('CREATE TABLE character_inventory(guid BIGINT,bag BIGINT,slot INT,item BIGINT UNIQUE)');
  await db.query('CREATE TABLE item_instance(guid BIGINT PRIMARY KEY,itemEntry INT,count INT,owner_guid BIGINT)');
  await db.query('INSERT INTO characters VALUES(70,100),(80,120)');
  await db.query('INSERT INTO character_inventory VALUES(70,0,23,100),(80,0,23,101),(80,0,39,102),(80,103,0,104),(80,0,67,103)');
  await db.query('INSERT INTO item_instance VALUES(100,2589,7,70),(101,2589,1,80),(102,2589,99,80),(103,999,1,80),(104,2589,99,80)');
  let now=20000,allowOffer=false,allowReceipt=false;
  const cohort=new Set([7,8]),boot=randomUUID(),native=new NativeSessionStore(db,cohort,()=>now);
  await native.boot({boot_id:boot,started_ms:now});
  for(const soul of cohort)await native.observe({boot_id:boot,soul_id:soul,character_guid:soul*10,generation:1,
   sequence_number:1,online:true,is_bot:true,observed_ms:now});
  const terms={kind:'material_trade',supplier_soul_id:7,recipient_soul_id:8,demand_id:randomUUID(),demand_version:1,
   craft_operation_id:randomUUID(),
   item_id:2589,stack_guid:100,count:5,price_copper:20,supplier_reserve:2,recipient_gold_reserve:100};
  const p={commitment_id:randomUUID(),source_event_id:randomUUID(),participants:[7,8],terms,deadline_ms:50000};
  const evidence=new MaterialTradeEvidenceStore(db,cohort,()=>now);
  const offer={kind:'material_trade_offer',event_id:p.source_event_id,commitment_id:p.commitment_id,decision:'trade',
   role:'supplier',boot_id:boot,soul_id:7,character_guid:70,generation:1,observed_ms:now,terms,
   own_item_count:7,own_money:100,offered_stack_count:5,peer_character_guid:80,peer_generation:1,
   peer_nearby:true,can_trade:true,attempted:false};
  const buyer={...offer,event_id:randomUUID(),role:'recipient',soul_id:8,character_guid:80,
   own_item_count:1,own_money:120,offered_stack_count:0,peer_character_guid:70};
  const commitments=new CommitmentStore(db,materialTradeCommitmentAuthority(db,cohort,p.commitment_id,()=>now),()=>now);
  await assert.rejects(()=>commitments.propose(p));
  await evidence.record(offer);
  await assert.rejects(()=>evidence.record({...offer,own_money:101}));
  await commitments.propose(p);
  const accept=(soul:number,version:number)=>commitments.transition({operation_id:randomUUID(),commitment_id:p.commitment_id,
   expected_version:version,actor_soul_id:soul,evidence_id:soul===7?offer.event_id:buyer.event_id,action:'accept'});
  await accept(7,0);
  // Game tables below are synthetic and isolated. This verifies the actual
  // persisted-state reader, not native execution or transport authentication.
  const persisted=materialTradePersistence(name);
  assert.throws(()=>materialTradePersistence('invalid.schema'));
  const verified=nativeMaterialTradeAuthority(async(c,i,r)=>{if(!allowReceipt)throw Error('persisted receipt denied');await persisted(c,i,r);},()=>now);
  const authority:typeof verified={offer:async(c,i)=>{if(!allowOffer)throw Error('offer denied');await verified.offer(c,i);},receipt:verified.receipt};
  const store=new MaterialTradeStore(db,cohort,authority,()=>now);
  const i={operation_id:randomUUID(),commitment_id:p.commitment_id,boot_id:boot,expected_version:2,
   supplier:{soul_id:7,character_guid:70,generation:1},recipient:{soul_id:8,character_guid:80,generation:1},terms,issued_ms:now,expires_ms:40000};
  allowOffer=true;await assert.rejects(()=>store.issue({...i,expected_version:1})); // One acceptance is insufficient.
  await assert.rejects(()=>accept(8,1)); // Supplier cannot supply recipient consent.
  await assert.rejects(()=>evidence.record({...buyer,own_money:119}));
  await evidence.record(buyer);
  await accept(8,1);allowOffer=false;await assert.rejects(()=>store.issue(i));allowOffer=true;
  await assert.rejects(()=>store.issue({...i,recipient:{...i.recipient,generation:2}}));
  await assert.rejects(()=>store.issue(i)); // Native demand is required independently.
  await db.execute(`INSERT INTO soul_item_demand(soul_id,item_id,demand_id,version,remaining,observed_ms,expires_ms,boot_id,character_guid,generation)
   VALUES(8,2589,?,1,5,20000,50000,?,80,1)`,[terms.demand_id,boot]);
  now=26000;await assert.rejects(()=>store.issue(i));now=20000; // Consent has a five-second window.
  await assert.rejects(()=>store.issue(i)); // Missing explicit production obligation.
  // Synthetic production journal only; never native production evidence.
  const craft={operation_id:terms.craft_operation_id,commitment_id:randomUUID(),boot_id:boot,soul_id:7,
   character_guid:70,generation:1,expected_version:1,spell_id:2331,skill_id:171,issued_ms:10000,expires_ms:19000,
   demand_id:terms.demand_id,demand_version:1,inputs:[{item_id:765,count:1,reserve:0}],output:{item_id:2589,count:5}};
  const dispatch={kind:'craft_production_dispatch',intent:craft};
  await db.execute("INSERT INTO soul_commitment(commitment_id,proposal_hash,proposal_json,state,version,deadline_ms) VALUES(?,?,CAST(? AS JSON),'fulfilled',3,19000)",
   [craft.commitment_id,payloadHash({}),JSON.stringify({})]);
  await db.execute("INSERT INTO soul_commitment_event(operation_id,commitment_id,payload_hash,payload_json,resulting_state,resulting_version) VALUES(?,?,?,CAST(? AS JSON),'indeterminate',2)",
   [craft.operation_id,craft.commitment_id,payloadHash(dispatch),JSON.stringify(dispatch)]);
  await db.execute('INSERT INTO soul_craft_demand_reservation(operation_id,commitment_id,demand_id,demand_version,item_id,output_count,intent_hash) VALUES(?,?,?,1,2589,5,?)',
   [craft.operation_id,craft.commitment_id,terms.demand_id,payloadHash(craft)]);
  await assert.rejects(()=>store.issue(i)); // A dispatched cast is not produced stock.
  await db.execute("UPDATE soul_craft_demand_reservation SET state='produced' WHERE operation_id=?",[craft.operation_id]);
  const results=await Promise.all(Array.from({length:20},()=>store.issue(i)));
  assert.equal(results.filter(r=>r.command_authorized).length,1);
  const [bound]=await db.query<mysql.RowDataPacket[]>('SELECT state,delivery_operation_id,delivered_ms FROM soul_craft_demand_reservation');
  assert.equal(bound[0]!.state,'produced');assert.equal(bound[0]!.delivery_operation_id,i.operation_id);assert.equal(bound[0]!.delivered_ms,null);
  await assert.rejects(()=>store.issue({...i,operation_id:randomUUID()}));
  const restarted=new MaterialTradeStore(db,cohort,authority,()=>now);
  assert.equal((await restarted.issue(i)).command_authorized,false);
  const receipt={format:'native-material-trade-v1',operation_id:i.operation_id,commitment_id:p.commitment_id,boot_id:boot,
   expected_version:2,supplier:i.supplier,recipient:i.recipient,item_id:2589,stack_guid:100,count:5,observed_ms:now,
   attempted:true,native_trade_completed:true,persistence:'committed',supplier_inventory:{before:7,after:2},recipient_inventory:{before:1,after:6},
   supplier_money:{before:100,after:120},recipient_money:{before:120,after:100}};
  const ack={receipt_id:randomUUID(),receipt};
  await assert.rejects(()=>restarted.settle(ack));
  await evidence.record({kind:'material_trade_result',event_id:i.operation_id,receipt});
  await assert.rejects(()=>restarted.settle(ack)); // Recorded completion is not persisted settlement.
  const [held]=await db.query<mysql.RowDataPacket[]>('SELECT c.state,p.reserved_soul_id FROM soul_commitment c JOIN soul_commitment_participant p USING(commitment_id)');
  assert.equal(held.length,2);for(const row of held){assert.equal(row.state,'indeterminate');assert.ok(row.reserved_soul_id);}
  allowReceipt=true;
  await assert.rejects(()=>restarted.settle(ack)); // Native callback alone cannot replace saved balances.
  await db.query('UPDATE characters SET money=CASE guid WHEN 70 THEN 120 ELSE 100 END');
  await assert.rejects(()=>restarted.settle(ack)); // Wallet saved, inventory not yet corroborated.
  await db.query('UPDATE item_instance SET count=CASE guid WHEN 100 THEN 2 ELSE 6 END WHERE guid IN(100,101)');
  await db.query('UPDATE item_instance SET owner_guid=70 WHERE guid=101');
  await assert.rejects(()=>restarted.settle(ack));
  await db.query('UPDATE item_instance SET owner_guid=80 WHERE guid=101');
  // Equivalent carried stock split across backpack, an equipped bag and keyring.
  await db.query('UPDATE item_instance SET count=2 WHERE guid=101');
  await db.query('INSERT INTO character_inventory VALUES(80,0,19,105),(80,105,0,106),(80,0,86,107)');
  await db.query('INSERT INTO item_instance VALUES(105,999,1,80),(106,2589,2,80),(107,2589,2,80)');
  for(const persistence of ['pending','unconfirmed','failed'])
   await assert.rejects(()=>restarted.settle({...ack,receipt:{...receipt,persistence}}));
  await assert.rejects(()=>restarted.settle({...ack,receipt:{...receipt,recipient_money:{before:120,after:120}}}));
  const settled=await Promise.all(Array.from({length:20},()=>restarted.settle(ack)));
  assert.equal(settled.filter(r=>!r.duplicate).length,1);
  const [delivered]=await db.query<mysql.RowDataPacket[]>('SELECT state,delivery_operation_id,delivered_ms FROM soul_craft_demand_reservation');
  assert.equal(delivered[0]!.state,'delivered');assert.equal(delivered[0]!.delivery_operation_id,i.operation_id);assert.equal(Number(delivered[0]!.delivered_ms),now);
  const [done]=await db.query<mysql.RowDataPacket[]>('SELECT c.state,p.reserved_soul_id FROM soul_commitment c JOIN soul_commitment_participant p USING(commitment_id)');
  for(const row of done){assert.equal(row.state,'fulfilled');assert.equal(row.reserved_soul_id,null);}
  now=50000;assert.equal((await restarted.issue(i)).command_authorized,false);
  assert.equal((await restarted.settle(ack)).duplicate,true);
  console.log('PASS material trade journal: bilateral reservation, 20-way dispatch/settlement, restart, denied authority, exact payment');
 }finally{await db.end();}
}finally{if(created)await admin.query(`DROP DATABASE \`${name}\``);await admin.end();}
