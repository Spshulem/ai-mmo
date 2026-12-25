// Isolated transaction fixture. No native actions or live character writes.
import mysql from 'mysql2/promise';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {ReagentPurchaseStore} from '../src/living-world/reagent-purchase-store.ts';
import {NativeSessionStore} from '../src/living-world/native-sessions.ts';
import {CommitmentStore} from '../src/living-world/commitments.ts';
import {ItemDemandStore} from '../src/living-world/item-demand.ts';
import {PurchaseEvidenceStore,nativePurchaseAuthority,purchaseCommitmentAuthority} from '../src/living-world/native-purchase-authority.ts';
const name=process.env.LIVING_WORLD_TEST_DB??'';
if(!/^ai_mmo_purchase_test_[a-z0-9_]{8,40}$/.test(name))throw Error('explicit isolated test database required');
const opts={host:process.env.MYSQL_HOST,port:Number(process.env.MYSQL_PORT??3306),user:process.env.MYSQL_USER,password:process.env.MYSQL_PASSWORD};
const admin=await mysql.createConnection(opts);let created=false;
try{
  await admin.query(`CREATE DATABASE \`${name}\``);created=true;
  const db=mysql.createPool({...opts,database:name,connectionLimit:24,multipleStatements:true});
  try{
    for(const file of ['025_living_world_work.sql','027_living_world_commitments.sql','028_native_actor_sessions.sql','029_profession_preferences.sql','030_item_demand.sql','034_lossless_commitment_terms.sql']){
      const sql=await Bun.file(new URL(`../../sql/ai_mmo/${file}`,import.meta.url)).text();
      assert.deepEqual(sql.match(/\bUSE\s+[^;]+;/gi),['USE ai_mmo;']);await db.query(sql.replace('USE ai_mmo;',''));
    }
    await db.query('CREATE TABLE soul_playerbot(soul_id BIGINT PRIMARY KEY,character_guid BIGINT UNIQUE)');
    await db.query('INSERT INTO soul_playerbot VALUES(7,70)');
    let now=20000,allowOffer=false,allowReceipt=false;
    const cohort=new Set([7]),boot=randomUUID(),native=new NativeSessionStore(db,cohort,()=>now);
    await native.boot({boot_id:boot,started_ms:now});
    await native.observe({boot_id:boot,soul_id:7,character_guid:70,generation:1,sequence_number:1,online:true,is_bot:true,observed_ms:now});
    const proposal={commitment_id:randomUUID(),source_event_id:randomUUID(),participants:[7],
      terms:{kind:'reagent_purchase',spell_id:2331,item_id:3371,buy_count:1,needed_count:1,max_cost:100,reserve_gold:50},deadline_ms:50000};
    const authority=nativePurchaseAuthority(db,cohort,()=>now),evidence=new PurchaseEvidenceStore(db,cohort,()=>now);
    const commitments=new CommitmentStore(db,purchaseCommitmentAuthority(db,cohort,proposal.commitment_id,()=>now),()=>now);
    const store=new ReagentPurchaseStore(db,cohort,{
      offer:async(c,i)=>{if(!allowOffer)throw Error('independent offer unavailable');await authority.offer(c,i);},
      receipt:async(c,i,r)=>{if(!allowReceipt)throw Error('independent receipt unavailable');await authority.receipt(c,i,r);},
    },()=>now);
    const identity={operation_id:randomUUID(),commitment_id:proposal.commitment_id,boot_id:boot,expected_version:1,
      soul_id:7,character_guid:70,generation:1,vendor_guid:100,vendor_slot:0,spell_id:2331,item_id:3371};
    const intent={...identity,issued_ms:now,expires_ms:40000,quoted_cost:100,max_cost:100,reserve_gold:50,
      buy_count:1,needed_count:1,owned_before:0};
    await assert.rejects(()=>commitments.propose(proposal));
    const demandStore=new ItemDemandStore(db,cohort,()=>now);
    const demand=await demandStore.observe({event_id:randomUUID(),boot_id:boot,soul_id:7,character_guid:70,generation:1,
      item_id:2455,expected_version:0,desired_count:1,owned_count:0,usable:true,observed_ms:now});
    const quote={kind:'reagent_purchase_offer',event_id:proposal.source_event_id,commitment_id:proposal.commitment_id,
      decision:'buy_reagent',boot_id:boot,soul_id:7,character_guid:70,generation:1,vendor_guid:100,vendor_slot:0,
      spell_id:2331,item_id:3371,buy_count:1,needed_count:1,owned_before:0,observed_ms:now,quoted_cost:100,
      money_before:200,max_cost:100,reserve_gold:50,attempted:false,skill_rank:25,
      recipe:{spell_id:2331,skill_id:171,required_rank:25,output:{item_id:2455,count:1},reagents:[{item_id:3371,count:1}]},
      demand_id:demand.demand_id,demand_version:demand.version};
    const recorded=await Promise.all(Array.from({length:20},()=>evidence.record(quote)));
    assert.equal(recorded.filter(r=>!r.duplicate).length,1);
    await assert.rejects(()=>evidence.record({...quote,quoted_cost:99}));
    await assert.rejects(()=>commitments.propose(proposal)); // No saved profession choice.
    await db.execute('INSERT INTO soul_profession_preference VALUES(7,1,CAST(? AS JSON),?)',['[171]',now]);
    await assert.rejects(()=>commitments.propose({...proposal,commitment_id:randomUUID()}));
    for(const change of [{skill_rank:1},{needed_count:2},{owned_before:1},{money_before:100},
      {demand_version:demand.version+1},{recipe:{...quote.recipe,output:{item_id:118,count:1}}},
      {recipe:{...quote.recipe,reagents:[{item_id:3371,count:1},{item_id:3371,count:1}]}}]){
      const event_id=randomUUID();await evidence.record({...quote,...change,event_id});
      await assert.rejects(()=>commitments.propose({...proposal,source_event_id:event_id}));
    }
    await commitments.propose(proposal);
    const accept={operation_id:randomUUID(),commitment_id:proposal.commitment_id,expected_version:0,actor_soul_id:7,
      evidence_id:proposal.source_event_id,action:'accept'};
    await assert.rejects(()=>commitments.transition({...accept,evidence_id:randomUUID()}));
    now+=5001;await assert.rejects(()=>commitments.transition(accept));now-=5001;
    await commitments.transition(accept);
    await assert.rejects(()=>store.issue(intent));
    allowOffer=true;
    await db.execute('UPDATE soul_profession_preference SET skills_json=CAST(? AS JSON) WHERE soul_id=7',['[164]']);
    await assert.rejects(()=>store.issue(intent));
    await db.execute('UPDATE soul_profession_preference SET skills_json=CAST(? AS JSON) WHERE soul_id=7',['[171]']);
    // Output demand is checked again at dispatch, not just on consent.
    await db.execute('UPDATE soul_item_demand SET remaining=0 WHERE demand_id=?',[demand.demand_id]);
    await assert.rejects(()=>store.issue(intent));
    await db.execute('UPDATE soul_item_demand SET remaining=1 WHERE demand_id=?',[demand.demand_id]);
    await assert.rejects(()=>store.issue({...intent,needed_count:2}));
    await assert.rejects(()=>store.issue({...intent,generation:2}));
    const issued=await Promise.all(Array.from({length:20},()=>store.issue(intent)));
    assert.equal(issued.filter(r=>r.command_authorized).length,1);
    await assert.rejects(()=>store.issue({...intent,operation_id:randomUUID()}));
    await assert.rejects(()=>store.issue({...intent,vendor_slot:1}));
    const receipt={...identity,format:'native-reagent-purchase-v1',observed_ms:now,attempted:true,
      quoted_cost:100,buy_count:1,owned_before:0,owned_after:1,money_before:200,money_after:100};
    const ack={receipt_id:randomUUID(),receipt};
    await assert.rejects(()=>store.settle(ack));
    const [held]=await db.query<mysql.RowDataPacket[]>('SELECT c.state,p.reserved_soul_id FROM soul_commitment c JOIN soul_commitment_participant p USING(commitment_id)');
    assert.equal(held[0]!.state,'indeterminate');assert.equal(Number(held[0]!.reserved_soul_id),7);
    allowReceipt=true;
    await assert.rejects(()=>store.settle(ack)); // Submitted receipt is not independent native evidence.
    await evidence.record({kind:'reagent_purchase_result',event_id:identity.operation_id,receipt});
    await assert.rejects(()=>store.settle({...ack,receipt:{...receipt,money_after:200}}));
    await assert.rejects(()=>store.settle({...ack,receipt:{...receipt,owned_after:0}}));
    const settled=await Promise.all(Array.from({length:20},()=>store.settle(ack)));
    assert.equal(settled.filter(r=>!r.duplicate).length,1);
    const [done]=await db.query<mysql.RowDataPacket[]>('SELECT c.state,p.reserved_soul_id FROM soul_commitment c JOIN soul_commitment_participant p USING(commitment_id)');
    assert.equal(done[0]!.state,'fulfilled');assert.equal(done[0]!.reserved_soul_id,null);
    now=60000;await native.boot({boot_id:randomUUID(),started_ms:now});
    assert.equal((await store.issue(intent)).command_authorized,false);
    assert.equal((await store.settle(ack)).duplicate,true);
    console.log('PASS isolated purchase journal: 20 dispatch/settlement retries, mandatory authority, held uncertainty, exact deltas and restart no-replay');
  }finally{await db.end();}
}finally{if(created)await admin.query(`DROP DATABASE \`${name}\``);await admin.end();}
