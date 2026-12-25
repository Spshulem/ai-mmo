// Isolated fixture. No native training or character money changes occur.
import mysql from 'mysql2/promise';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {CraftTrainingStore} from '../src/living-world/craft-training-store.ts';
import {NativeSessionStore} from '../src/living-world/native-sessions.ts';
import {CommitmentStore} from '../src/living-world/commitments.ts';
import {TrainingEvidenceStore,nativeTrainingAuthority,trainingCommitmentAuthority} from '../src/living-world/native-training-authority.ts';
const name=process.env.LIVING_WORLD_TEST_DB??'';
if(!/^ai_mmo_training_test_[a-z0-9_]{8,40}$/.test(name))throw Error('explicit isolated test database required');
const opts={host:process.env.MYSQL_HOST,port:Number(process.env.MYSQL_PORT??3306),user:process.env.MYSQL_USER,password:process.env.MYSQL_PASSWORD};
const admin=await mysql.createConnection(opts);let created=false;
try{
  await admin.query(`CREATE DATABASE \`${name}\``);created=true;
  const db=mysql.createPool({...opts,database:name,connectionLimit:24,multipleStatements:true});
  try{
    for(const file of ['025_living_world_work.sql','027_living_world_commitments.sql','028_native_actor_sessions.sql','029_profession_preferences.sql','034_lossless_commitment_terms.sql']){
      const sql=await Bun.file(new URL(`../../sql/ai_mmo/${file}`,import.meta.url)).text();
      assert.deepEqual(sql.match(/\bUSE\s+[^;]+;/gi),['USE ai_mmo;']);await db.query(sql.replace('USE ai_mmo;',''));
    }
    await db.query('CREATE TABLE soul_playerbot(soul_id BIGINT PRIMARY KEY,character_guid BIGINT UNIQUE)');
    await db.query('INSERT INTO soul_playerbot VALUES(7,70)');
    let now=20000,allowOffer=false,allowReceipt=false,offers=0,receipts=0;
    const cohort=new Set([7]),boot=randomUUID();
    const native=new NativeSessionStore(db,cohort,()=>now);
    await native.boot({boot_id:boot,started_ms:now});
    await native.observe({boot_id:boot,soul_id:7,character_guid:70,generation:1,sequence_number:1,online:true,is_bot:true,observed_ms:now});
    const proposal={commitment_id:randomUUID(),source_event_id:randomUUID(),participants:[7],
      terms:{kind:'training',spell_id:2330,skill_id:171,max_cost:100,reserve_gold:50},deadline_ms:50000};
    const commitments=new CommitmentStore(db,trainingCommitmentAuthority(db,cohort,proposal.commitment_id,()=>now),()=>now);
    const evidence=new TrainingEvidenceStore(db,cohort,()=>now),authority=nativeTrainingAuthority(()=>now);
    const store=new CraftTrainingStore(db,cohort,{
      offer:async(c,i)=>{offers++;if(!allowOffer)throw Error('native offer unavailable');await authority.offer(c,i);},
      receipt:async(c,i,r)=>{receipts++;if(!allowReceipt)throw Error('native receipt unavailable');await authority.receipt(c,i,r);},
    },()=>now);
    const intent={operation_id:randomUUID(),commitment_id:proposal.commitment_id,boot_id:boot,
      expected_version:1,soul_id:7,character_guid:70,generation:1,trainer_guid:100,spell_id:2330,skill_id:171,
      issued_ms:now,expires_ms:40000,quoted_cost:100,max_cost:100,reserve_gold:50};
    await assert.rejects(()=>store.issue(intent));
    allowOffer=true;
    await assert.rejects(()=>store.issue(intent)); // Caller intent without recorded quote cannot authorize.
    const quote={kind:'craft_training_offer',event_id:proposal.source_event_id,commitment_id:proposal.commitment_id,decision:'train',boot_id:boot,soul_id:7,character_guid:70,
      generation:1,trainer_guid:100,spell_id:2330,skill_id:171,observed_ms:now,quoted_cost:100,money_before:200,
      max_cost:100,reserve_gold:50,attempted:false,learned:false};
    const observations=await Promise.all(Array.from({length:20},()=>evidence.record(quote)));
    assert.equal(observations.filter(r=>!r.duplicate).length,1);
    await assert.rejects(()=>evidence.record({...quote,quoted_cost:99}));
    await assert.rejects(()=>commitments.propose(proposal)); // No saved profession choice.
    await db.execute('INSERT INTO soul_profession_preference VALUES(7,1,CAST(? AS JSON),?)',['[171]',now]);
    await assert.rejects(()=>commitments.propose({...proposal,commitment_id:randomUUID()}));
    await assert.rejects(()=>commitments.propose({...proposal,terms:{...proposal.terms,spell_id:2331}}));
    const proposed=await commitments.propose(proposal);
    assert.equal(proposed.state,'proposed');
    const accept={operation_id:randomUUID(),commitment_id:proposal.commitment_id,expected_version:proposed.version,
      actor_soul_id:7,evidence_id:proposal.source_event_id,action:'accept'};
    await assert.rejects(()=>commitments.transition({...accept,evidence_id:randomUUID()}));
    now+=5001;
    await assert.rejects(()=>commitments.transition(accept)); // Consent cannot reuse an old quote.
    now-=5001;
    const accepted=await commitments.transition(accept);
    assert.equal(accepted.state,'accepted');assert.equal(accepted.version,1);
    // A preference changed after acceptance must still block spending.
    await db.execute('UPDATE soul_profession_preference SET skills_json=CAST(? AS JSON) WHERE soul_id=7',['[164]']);
    await assert.rejects(()=>store.issue(intent));
    await db.execute('UPDATE soul_profession_preference SET skills_json=CAST(? AS JSON) WHERE soul_id=7',['[171]']);
    const issued=await Promise.all(Array.from({length:20},()=>store.issue(intent)));
    assert.equal(issued.filter(r=>r.command_authorized).length,1);assert.equal(offers,2);
    await assert.rejects(()=>store.issue({...intent,max_cost:101}));
    const receipt={format:'native-craft-training-v1',operation_id:intent.operation_id,commitment_id:intent.commitment_id,
      boot_id:boot,expected_version:1,soul_id:7,character_guid:70,generation:1,trainer_guid:100,spell_id:2330,skill_id:171,
      observed_ms:now,attempted:true,known_before:false,learned:true,quoted_cost:100,money_before:200,money_after:100};
    const ack={receipt_id:randomUUID(),receipt};
    await assert.rejects(()=>store.settle(ack)); // Missing native proof keeps the learner reserved.
    allowReceipt=true;
    await assert.rejects(()=>store.settle(ack)); // Submitted result alone is not native evidence.
    await evidence.record({kind:'craft_training_result',event_id:intent.operation_id,receipt});
    await assert.rejects(()=>store.settle({...ack,receipt:{...receipt,money_after:99}}));
    const [held]=await db.query<mysql.RowDataPacket[]>('SELECT c.state,p.reserved_soul_id FROM soul_commitment c JOIN soul_commitment_participant p USING(commitment_id)');
    assert.equal(held[0]!.state,'indeterminate');assert.equal(Number(held[0]!.reserved_soul_id),7);
    const settled=await Promise.all(Array.from({length:20},()=>store.settle(ack)));
    assert.equal(settled.filter(r=>!r.duplicate).length,1);assert.equal(receipts,3);
    const [done]=await db.query<mysql.RowDataPacket[]>('SELECT c.state,p.reserved_soul_id FROM soul_commitment c JOIN soul_commitment_participant p USING(commitment_id)');
    assert.equal(done[0]!.state,'fulfilled');assert.equal(done[0]!.reserved_soul_id,null);
    now=60000;await native.boot({boot_id:randomUUID(),started_ms:now});
    assert.equal((await store.issue(intent)).command_authorized,false);
    assert.equal((await store.settle(ack)).duplicate,true);
    console.log('PASS: recorded native quote/result authority, 20 observation/dispatch/settlement retries, held uncertainty and restart no-replay (isolated database)');
  }finally{await db.end();}
}finally{if(created)await admin.query(`DROP DATABASE \`${name}\``);await admin.end();}
