// Isolated journal/authentication fixture. Submitted observations are synthetic,
// not evidence of native game execution or HTTP transport authentication.
import mysql from 'mysql2/promise';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {CraftProductionStore} from '../src/living-world/craft-production-store.ts';
import {NativeSessionStore} from '../src/living-world/native-sessions.ts';
import {CommitmentStore} from '../src/living-world/commitments.ts';
import {ProductionEvidenceStore,nativeProductionAuthority,productionCommitmentAuthority} from '../src/living-world/native-production-authority.ts';
import {CraftProductionReconciliationStore} from '../src/living-world/craft-production-reconciliation.ts';
import {payloadHash} from '../src/living-world/actions.ts';
const name=process.env.LIVING_WORLD_TEST_DB??'';
if(!/^ai_mmo_production_test_[a-z0-9_]{8,40}$/.test(name))throw Error('explicit isolated database required');
const opts={host:process.env.MYSQL_HOST,port:Number(process.env.MYSQL_PORT??3306),user:process.env.MYSQL_USER,password:process.env.MYSQL_PASSWORD};
const admin=await mysql.createConnection(opts);let created=false;
try{
 await admin.query(`CREATE DATABASE \`${name}\``);created=true;
 const db=mysql.createPool({...opts,database:name,connectionLimit:24,multipleStatements:true});
 try{
  for(const file of ['025_living_world_work.sql','027_living_world_commitments.sql','028_native_actor_sessions.sql','029_profession_preferences.sql','030_item_demand.sql','031_craft_demand_reservation.sql','032_craft_delivery.sql','034_lossless_commitment_terms.sql','038_craft_production_reconciliation.sql']){
   const sql=await Bun.file(new URL(`../../sql/ai_mmo/${file}`,import.meta.url)).text();
   assert.deepEqual(sql.match(/\bUSE\s+[^;]+;/gi),['USE ai_mmo;']);await db.query(sql.replace('USE ai_mmo;',''));
  }
  await db.query('CREATE TABLE soul_playerbot(soul_id BIGINT PRIMARY KEY,character_guid BIGINT UNIQUE)');
  await db.query('INSERT INTO soul_playerbot VALUES(7,70),(8,80),(9,90)');
  let now=20000,allowOffer=false,allowReceipt=false;
  const cohort=new Set([7,8,9]),boot=randomUUID(),native=new NativeSessionStore(db,cohort,()=>now);
  await native.boot({boot_id:boot,started_ms:now});
  await native.observe({boot_id:boot,soul_id:7,character_guid:70,generation:1,sequence_number:1,online:true,is_bot:true,observed_ms:now});
  const terms={kind:'craft_production',spell_id:2331,skill_id:171,demand_id:randomUUID(),demand_version:1,
    inputs:[{item_id:3371,count:1,reserve:2}],output:{item_id:2455,count:1}};
  const proposal={commitment_id:randomUUID(),source_event_id:randomUUID(),participants:[7],terms,deadline_ms:50000};
  const evidence=new ProductionEvidenceStore(db,cohort,()=>now),authority=nativeProductionAuthority(()=>now);
  const commitments=new CommitmentStore(db,(c,p,op)=>productionCommitmentAuthority(db,cohort,p.commitment_id,()=>now)(c,p,op),()=>now);
  const offerFor=(p:typeof proposal,soul=7)=>({kind:'craft_production_offer',event_id:p.source_event_id,
    commitment_id:p.commitment_id,decision:'craft',boot_id:boot,soul_id:soul,character_guid:soul*10,generation:1,
    observed_ms:now,terms:p.terms,known_recipe:true,skill_rank:25,required_rank:25,
    inventory:[{item_id:3371,count:3}],attempted:false});
  await assert.rejects(()=>commitments.propose(proposal)); // Caller terms are not native consent.
  await evidence.record(offerFor(proposal));
  await assert.rejects(()=>evidence.record({...offerFor(proposal),inventory:[{item_id:3371,count:4}]}));
  await assert.rejects(()=>commitments.propose(proposal)); // Missing retained profession preference.
  await db.execute('INSERT INTO soul_profession_preference VALUES(7,1,CAST(? AS JSON),?),(8,1,CAST(? AS JSON),?),(9,1,CAST(? AS JSON),?)',
    ['[171]',now,'[171]',now,'[171]',now]);
  await commitments.propose(proposal);
  await commitments.transition({operation_id:randomUUID(),commitment_id:proposal.commitment_id,expected_version:0,
    actor_soul_id:7,evidence_id:proposal.source_event_id,action:'accept'});
  const store=new CraftProductionStore(db,cohort,{
    offer:async(c,i)=>{if(!allowOffer)throw Error('fixture authority denied offer');await authority.offer(c,i);},
    receipt:async(c,i,r)=>{if(!allowReceipt)throw Error('fixture authority denied receipt');await authority.receipt(c,i,r);},
  },()=>now);
  const {kind,...craft}=terms;
  await db.execute(`INSERT INTO soul_item_demand(soul_id,item_id,demand_id,version,remaining,observed_ms,expires_ms,boot_id,character_guid,generation)
    VALUES(7,2455,?,1,1,20000,50000,?,70,1)`,[terms.demand_id,boot]);
  const intent={...craft,operation_id:randomUUID(),commitment_id:proposal.commitment_id,boot_id:boot,soul_id:7,
    character_guid:70,generation:1,expected_version:1,issued_ms:now,expires_ms:40000};
  await assert.rejects(()=>store.issue(intent));
  allowOffer=true;
  await assert.rejects(()=>store.issue({...intent,demand_version:2}));
  await assert.rejects(()=>store.issue({...intent,generation:2}));
  const issued=await Promise.all(Array.from({length:20},()=>store.issue(intent)));
  assert.equal(issued.filter(r=>r.command_authorized).length,1);
  const [reserved]=await db.query<mysql.RowDataPacket[]>('SELECT state,output_count FROM soul_craft_demand_reservation');
  assert.equal(reserved.length,1);assert.equal(reserved[0]!.state,'reserved');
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
  await assert.rejects(()=>store.settle(ack)); // Receipt body alone is insufficient.
  await evidence.record({kind:'craft_production_result',event_id:intent.operation_id,receipt});
  await assert.rejects(()=>store.settle({...ack,receipt:{...receipt,inputs:[{item_id:3371,before:3,after:3}]}}));
  const settled=await Promise.all(Array.from({length:20},()=>store.settle(ack)));
  assert.equal(settled.filter(r=>!r.duplicate).length,1);
  const [done]=await db.query<mysql.RowDataPacket[]>('SELECT c.state,p.reserved_soul_id FROM soul_commitment c JOIN soul_commitment_participant p USING(commitment_id)');
  assert.equal(done[0]!.state,'fulfilled');assert.equal(done[0]!.reserved_soul_id,null);
  const [produced]=await db.query<mysql.RowDataPacket[]>('SELECT state,output_count FROM soul_craft_demand_reservation');
  assert.equal(produced[0]!.state,'produced');assert.equal(Number(produced[0]!.output_count),1);
  const second={...proposal,commitment_id:randomUUID(),source_event_id:randomUUID()};
  await evidence.record(offerFor(second));
  await commitments.propose(second);
  await commitments.transition({operation_id:randomUUID(),commitment_id:second.commitment_id,expected_version:0,
    actor_soul_id:7,evidence_id:second.source_event_id,action:'accept'});
  await assert.rejects(()=>store.issue({...intent,operation_id:randomUUID(),commitment_id:second.commitment_id}));
  // Independent commitments/crafters compete for one shared shortage.
  const raceDemand=randomUUID();
  await db.execute(`INSERT INTO soul_item_demand(soul_id,item_id,demand_id,version,remaining,observed_ms,expires_ms,boot_id,character_guid,generation)
    VALUES(7,2456,?,1,1,20000,50000,?,70,1)`,[raceDemand,boot]);
  const racers: Array<typeof intent>=[];
  for(const soul of [8,9]){
    await native.observe({boot_id:boot,soul_id:soul,character_guid:soul*10,generation:1,sequence_number:1,online:true,is_bot:true,observed_ms:now});
    const p={...proposal,commitment_id:randomUUID(),source_event_id:randomUUID(),participants:[soul],
      terms:{...terms,demand_id:raceDemand,output:{item_id:2456,count:1}}};
    await evidence.record(offerFor(p,soul));
    await commitments.propose(p);
    await commitments.transition({operation_id:randomUUID(),commitment_id:p.commitment_id,expected_version:0,
      actor_soul_id:soul,evidence_id:p.source_event_id,action:'accept'});
    racers.push({...intent,operation_id:randomUUID(),commitment_id:p.commitment_id,soul_id:soul,
      character_guid:soul*10,demand_id:raceDemand,output:p.terms.output});
  }
  const raced=await Promise.allSettled(racers.map(i=>store.issue(i)));
  assert.equal(raced.filter(r=>r.status==='fulfilled'&&r.value.command_authorized).length,1);
  const loser=raced.findIndex(r=>r.status==='rejected');assert.notEqual(loser,-1);
  await assert.rejects(()=>store.issue(racers[loser]));
  const [raceHeld]=await db.execute<mysql.RowDataPacket[]>('SELECT output_count FROM soul_craft_demand_reservation WHERE demand_id=?',[raceDemand]);
  assert.equal(raceHeld.length,1);assert.equal(Number(raceHeld[0]!.output_count),1);
  now=60000;await native.boot({boot_id:randomUUID(),started_ms:now});
  assert.equal((await store.issue(intent)).command_authorized,false);
  assert.equal((await store.settle(ack)).duplicate,true);
  // A permanently unknown native effect is quarantined without production
  // credit, participant captivity, or a second mutation attempt.
  const unknownCommitment=randomUUID(),unknownOperation=randomUUID(),unknownDemand=randomUUID(),unknownReconciliation=randomUUID();
  const unknownIntent={...intent,operation_id:unknownOperation,commitment_id:unknownCommitment,soul_id:42,character_guid:420,
    demand_id:unknownDemand,expected_version:1};
  const unknownProposal={...proposal,commitment_id:unknownCommitment,source_event_id:randomUUID(),participants:[42],
    terms:{...terms,demand_id:unknownDemand}};
  await db.execute(`INSERT INTO soul_commitment(commitment_id,proposal_hash,proposal_json,state,version,deadline_ms,proposal_exact_text)
    VALUES(?,?,CAST(? AS JSON),'indeterminate',2,?,?)`,[unknownCommitment,payloadHash(unknownProposal),JSON.stringify(unknownProposal),unknownProposal.deadline_ms,JSON.stringify(unknownProposal)]);
  await db.execute('INSERT INTO soul_commitment_participant(commitment_id,soul_id,accepted,reserved_soul_id) VALUES(?,42,TRUE,42)',[unknownCommitment]);
  await db.execute(`INSERT INTO soul_item_demand(soul_id,item_id,demand_id,version,remaining,observed_ms,expires_ms,boot_id,character_guid,generation)
    VALUES(42,2455,?,1,1,20000,50000,?,420,1)`,[unknownDemand,boot]);
  await db.execute(`INSERT INTO soul_craft_demand_reservation(operation_id,commitment_id,demand_id,demand_version,item_id,output_count,intent_hash)
    VALUES(?,?,?,1,2455,1,?)`,[unknownOperation,unknownCommitment,unknownDemand,payloadHash(unknownIntent)]);
  const unknownDispatch={kind:'craft_production_dispatch',intent:unknownIntent};
  await db.execute(`INSERT INTO soul_commitment_event(operation_id,commitment_id,payload_hash,payload_json,resulting_state,resulting_version)
    VALUES(?,?,?,CAST(? AS JSON),'indeterminate',2)`,[unknownOperation,unknownCommitment,payloadHash(unknownDispatch),JSON.stringify(unknownDispatch)]);
  const observed=Date.now(),reconciliation={kind:'craft_production_reconciliation',reconciliation_id:unknownReconciliation,
    operation_id:unknownOperation,commitment_id:unknownCommitment,expected_version:2,outcome:'quarantined_unknown',observed_ms:observed};
  const reconciler=new CraftProductionReconciliationStore(db,()=>observed,0);
  await db.execute("UPDATE soul_commitment SET state='accepted' WHERE commitment_id=?",[unknownCommitment]);
  await assert.rejects(()=>reconciler.quarantine(reconciliation));
  await db.execute("UPDATE soul_commitment SET state='indeterminate' WHERE commitment_id=?",[unknownCommitment]);
  await db.execute("UPDATE soul_craft_demand_reservation SET intent_hash='bad' WHERE operation_id=?",[unknownOperation]);
  await assert.rejects(()=>reconciler.quarantine(reconciliation));
  await db.execute('UPDATE soul_craft_demand_reservation SET intent_hash=? WHERE operation_id=?',[payloadHash(unknownIntent),unknownOperation]);
  await db.execute('UPDATE soul_commitment_participant SET reserved_soul_id=NULL WHERE commitment_id=?',[unknownCommitment]);
  await assert.rejects(()=>reconciler.quarantine(reconciliation));
  await db.execute('UPDATE soul_commitment_participant SET reserved_soul_id=42 WHERE commitment_id=?',[unknownCommitment]);
  const unknownReceipt={kind:'craft_production_result',event_id:unknownOperation,receipt:{...receipt,operation_id:unknownOperation,
    commitment_id:unknownCommitment,soul_id:42,character_guid:420,observed_ms:observed}};
  await db.execute(`INSERT INTO soul_world_event(event_id,actor_soul_id,occurred_at_ms,payload_hash,payload_json)
    VALUES(?,42,?,?,CAST(? AS JSON))`,[unknownOperation,observed,payloadHash(unknownReceipt),JSON.stringify(unknownReceipt)]);
  await assert.rejects(()=>reconciler.quarantine(reconciliation));
  await db.execute('DELETE FROM soul_world_event WHERE event_id=?',[unknownOperation]);
  const quarantined=await Promise.all(Array.from({length:20},()=>reconciler.quarantine(reconciliation)));
  assert.equal(quarantined.filter(result=>!result.duplicate).length,1);
  assert(quarantined.every(result=>!result.production_credited&&!result.delivery_credited&&!result.replay_authorized));
  await assert.rejects(()=>reconciler.quarantine({...reconciliation,observed_ms:observed-1}));
  const [unknownState]=await db.execute<mysql.RowDataPacket[]>(`SELECT c.state,c.version,p.reserved_soul_id,r.state reservation_state,
    q.outcome,q.evidence_json FROM soul_commitment c JOIN soul_commitment_participant p USING(commitment_id)
    JOIN soul_craft_demand_reservation r USING(commitment_id) JOIN soul_craft_production_reconciliation q USING(commitment_id)
    WHERE c.commitment_id=?`,[unknownCommitment]);
  assert.equal(unknownState[0]!.state,'quarantined');assert.equal(Number(unknownState[0]!.version),3);
  assert.equal(unknownState[0]!.reserved_soul_id,null);assert.equal(unknownState[0]!.reservation_state,'reserved');
  assert.equal(unknownState[0]!.outcome,'quarantined_unknown');
  const evidenceJson=typeof unknownState[0]!.evidence_json==='string'?JSON.parse(unknownState[0]!.evidence_json):unknownState[0]!.evidence_json;
  assert.equal(evidenceJson.production_credited,false);assert.equal(evidenceJson.delivery_credited,false);assert.equal(evidenceJson.replay_authorized,false);
  const quarantinedStore=new CraftProductionStore(db,new Set([42]),{offer:async()=>{},receipt:async()=>{}},()=>observed);
  await assert.rejects(()=>quarantinedStore.settle({receipt_id:randomUUID(),receipt:{...receipt,operation_id:unknownOperation,
    commitment_id:unknownCommitment,soul_id:42,character_guid:420}}));
  console.log('PASS: isolated crafting storage, authority denial, exact terms, 20 dispatch/settlement retries, competing-crafter reservation, retained production capacity and restart no-replay; native casting unverified');
  console.log('PASS: indeterminate production quarantine is exact, idempotent, terminal, uncredited, participant-releasing and permanently non-replayable');
 }finally{await db.end();}
}finally{if(created)await admin.query(`DROP DATABASE \`${name}\``);await admin.end();}
