// Isolated database fixtures: never a live cancellation or gameplay certificate.
import mysql from "mysql2/promise";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {QuestCancellationStore} from "../src/living-world/quest-cancellation-store.ts";
import {NativeSessionStore} from "../src/living-world/native-sessions.ts";
import {payloadHash} from "../src/living-world/actions.ts";
import {questTermsHash,QuestEvidenceSchema,recordQuestEvidence,nativeQuestAuthority} from "../src/living-world/quest-evidence.ts";
import {ProposalSchema,CommitmentStore} from "../src/living-world/commitments.ts";
import {parseNativeObjective} from "../src/native-objective.ts";
import {parseNativeQuestCancellation} from "../src/native-quest-cancellation.ts";
const name=process.env.LIVING_WORLD_TEST_DB??"";
if(!/^ai_mmo_cancel_test_[a-z0-9_]{8,40}$/.test(name))throw Error("explicit isolated LIVING_WORLD_TEST_DB required");
const opts={host:process.env.MYSQL_HOST,port:Number(process.env.MYSQL_PORT??3306),user:process.env.MYSQL_USER,password:process.env.MYSQL_PASSWORD};
const admin=await mysql.createConnection(opts);let created=false;
try{
 await admin.query(`CREATE DATABASE \`${name}\``);created=true;
 const db=mysql.createPool({...opts,database:name,connectionLimit:24,multipleStatements:true});
 try{
  for(const file of ["027_living_world_commitments.sql","028_native_actor_sessions.sql","034_lossless_commitment_terms.sql"]){
   const sql=await Bun.file(new URL(`../../sql/ai_mmo/${file}`,import.meta.url)).text();
   assert.deepEqual(sql.match(/\bUSE\s+[^;]+;/gi),["USE ai_mmo;"]);await db.query(sql.replace("USE ai_mmo;",""));
  }
  const work=await Bun.file(new URL("../../sql/ai_mmo/025_living_world_work.sql",import.meta.url)).text();
  const ddl=work.match(/CREATE TABLE IF NOT EXISTS soul_world_event[\s\S]*?ENGINE=InnoDB;/)?.[0];assert(ddl);await db.query(ddl);
  await db.query("CREATE TABLE soul_playerbot(soul_id BIGINT PRIMARY KEY,character_guid BIGINT UNIQUE)");
  await db.query("INSERT INTO soul_playerbot VALUES(7,70),(8,80)");
  let now=20000;const cohort=new Set([7,8]),boot=randomUUID(),registry=new NativeSessionStore(db,cohort,()=>now);
  await registry.boot({boot_id:boot,started_ms:1000});
  for(const soul of cohort)await registry.observe({boot_id:boot,soul_id:soul,character_guid:soul*10,generation:1,sequence_number:1,online:true,is_bot:true,observed_ms:now});
  const proposal=ProposalSchema.parse({commitment_id:randomUUID(),source_event_id:randomUUID(),participants:[7,8],terms:{kind:"quest",quest_id:12},deadline_ms:10000});
  await db.execute("INSERT INTO soul_commitment(commitment_id,proposal_hash,proposal_json,state,version,deadline_ms) VALUES(?,?,?,'indeterminate',29,10000)",
   [proposal.commitment_id,payloadHash(proposal),JSON.stringify(proposal)]);
  for(const soul of cohort)await db.execute("INSERT INTO soul_commitment_participant VALUES(?,?,TRUE,?)",[proposal.commitment_id,soul,soul]);
  const start=QuestEvidenceSchema.parse({format:"native-quest-commitment-v1",event_id:randomUUID(),boot_id:boot,commitment_id:proposal.commitment_id,
   terms_hash:questTermsHash(proposal),expected_version:26,actor_soul_id:7,occurred_at_ms:9000,quest_id:12,kind:"start",
   members:[7,8].map(soul=>({soul_id:soul,character_guid:soul*10,generation:1,is_bot:true,in_world:true,map:0,instance:0,phase:1,x:0,y:0,z:0,group_id:50,quest_status:"incomplete",decision:"none"}))});
  await db.execute("INSERT INTO soul_world_event(event_id,actor_soul_id,occurred_at_ms,payload_hash,payload_json) VALUES(?,7,9000,?,?)",[start.event_id,payloadHash(start),JSON.stringify(start)]);
  const operation={operation_id:randomUUID(),commitment_id:proposal.commitment_id,expected_version:26,actor_soul_id:7,evidence_id:start.event_id,action:"start"};
  await db.execute("INSERT INTO soul_commitment_event(operation_id,commitment_id,payload_hash,payload_json,resulting_state,resulting_version) VALUES(?,?,?,?,'executing',27)",
   [operation.operation_id,proposal.commitment_id,payloadHash(operation),JSON.stringify(operation)]);
  let mode="owned",reads=0;
  const observe=async(guid:number)=>{
   assert([70,80].includes(guid));reads++;
   if(mode==="race")await db.execute("UPDATE soul_commitment SET version=31 WHERE commitment_id=?",[proposal.commitment_id]);
   return parseNativeObjective(`format=native-objective-v1 captured_ms=1000 read_ms=1100 quest_id=12 commitment_id=${mode==="unowned"?"none":proposal.commitment_id} objective_index=0 target_set=0 target_distance=-1 moving=0 in_combat=0 strategy_new_rpg=1 strategy_follow=0 stuck_attempts=0 summon_on_group=0`);
  };
  const store=new QuestCancellationStore(db,cohort,proposal.commitment_id,()=>now,observe);
  const q={cancellation_id:randomUUID(),commitment_id:proposal.commitment_id,boot_id:boot,soul_id:7,expected_version:29};
  await assert.rejects(()=>new QuestCancellationStore(db,cohort,undefined,()=>now,observe).issue(q));assert.equal(reads,0);
  mode="unowned";await assert.rejects(()=>store.issue(q));mode="owned";
  await assert.rejects(()=>store.issue({...q,boot_id:randomUUID()}));
  const results=await Promise.all(Array.from({length:20},()=>store.issue(q)));
  assert.equal(results.filter(r=>r.command_authorized).length,1);
  assert(results.every(r=>r.intent.expires_ms===50000));
  await assert.rejects(()=>store.issue({...q,expected_version:30}));
  await assert.rejects(()=>store.issue({...q,cancellation_id:randomUUID()}));
  const partner=await store.issue({...q,cancellation_id:randomUUID(),soul_id:8});assert.equal(partner.command_authorized,true);
  const issued=results.find(r=>r.command_authorized)!.intent;
  let acknowledgementMode="protected",ackReads=0;
  const readAck=async(guid:number)=>{
    assert.equal(guid,70);ackReads++;
    if(acknowledgementMode==="remapped")await db.query("UPDATE soul_playerbot SET character_guid=71 WHERE soul_id=7");
    const {issued_ms,expires_ms,...identity}=issued;
    return parseNativeQuestCancellation(Object.entries({format:"native-quest-cancellation-v1",...identity,
      observed_ms:21000,result:acknowledgementMode==="protected"?"protected":"cancelled",tagged_focus_revoked:acknowledgementMode==="protected"?0:1,
      selected_quest_id:0,captured_ms:1000,read_ms:1100}).map(([k,v])=>`${k}=${v}`).join(" "));
  };
  const ackStore=new QuestCancellationStore(db,cohort,proposal.commitment_id,()=>now,observe,undefined,readAck);
  const aq={...q,acknowledgement_id:randomUUID()};now=21000;
  await assert.rejects(()=>ackStore.acknowledge({...aq,cancellation_id:randomUUID()}));assert.equal(ackReads,0);
  await assert.rejects(()=>ackStore.acknowledge(aq));
  acknowledgementMode="remapped";await assert.rejects(()=>ackStore.acknowledge(aq));
  await db.query("UPDATE soul_playerbot SET character_guid=70 WHERE soul_id=7");acknowledgementMode="cancelled";
  const acks=await Promise.all(Array.from({length:20},()=>ackStore.acknowledge(aq)));
  assert.equal(acks.filter(r=>!r.duplicate).length,1);
  assert(acks.every(r=>r.acknowledged&&!r.group_release_authorized&&!r.reservation_release_authorized));
  await assert.rejects(()=>ackStore.acknowledge({...aq,acknowledgement_id:randomUUID()}));
  await assert.rejects(()=>ackStore.acknowledge({...aq,expected_version:30}));
  const [reservations]=await db.query<mysql.RowDataPacket[]>("SELECT reserved_soul_id FROM soul_commitment_participant");
  assert.deepEqual(reservations.map(r=>Number(r.reserved_soul_id)).sort(),[7,8]);
  const [state]=await db.query<mysql.RowDataPacket[]>("SELECT state,version FROM soul_commitment");assert.equal(state[0]!.state,"indeterminate");assert.equal(state[0]!.version,29);
  now=60000;const before=reads;
  const duplicate=await new QuestCancellationStore(db,cohort,proposal.commitment_id,()=>now,observe).issue(q);
  assert.equal(duplicate.command_authorized,false);assert.equal(duplicate.intent.expires_ms,50000);assert.equal(reads,before);
  const ackReadsBefore=ackReads;
  const oldAck=await ackStore.acknowledge(aq);assert(oldAck.duplicate&&!oldAck.group_release_authorized);assert.equal(ackReads,ackReadsBefore);
  now=20000;await db.execute("UPDATE soul_commitment SET version=30 WHERE commitment_id=?",[proposal.commitment_id]);
  mode="race";await assert.rejects(()=>store.issue({...q,cancellation_id:randomUUID(),expected_version:30}));
  const [events]=await db.query<mysql.RowDataPacket[]>("SELECT COUNT(*) n FROM soul_world_event WHERE JSON_UNQUOTE(JSON_EXTRACT(payload_json,'$.format'))='quest-cancellation-intent-v1'");
  assert.equal(Number(events[0]!.n),2);
  const [ackEvents]=await db.query<mysql.RowDataPacket[]>("SELECT COUNT(*) n FROM soul_world_event WHERE JSON_UNQUOTE(JSON_EXTRACT(payload_json,'$.format'))='quest-cancellation-ack-v1'");
  assert.equal(Number(ackEvents[0]!.n),1);
  now=22000;await db.execute("UPDATE soul_commitment SET version=29 WHERE commitment_id=?",[proposal.commitment_id]);
  let changedLive=false;
  const readPartner=async(guid:number)=>{
    assert.equal(guid,80);const {issued_ms,expires_ms,...identity}=partner.intent;
    return parseNativeQuestCancellation(Object.entries({format:"native-quest-cancellation-v1",...identity,observed_ms:21000,
      result:"cancelled",tagged_focus_revoked:1,selected_quest_id:changedLive?99:0,captured_ms:1000,read_ms:1100}).map(([k,v])=>`${k}=${v}`).join(" "));
  };
  const partnerAck={...q,cancellation_id:partner.intent.cancellation_id,soul_id:8,acknowledgement_id:randomUUID()};
  await new QuestCancellationStore(db,cohort,proposal.commitment_id,()=>now,observe,undefined,readPartner).acknowledge(partnerAck);
  const uncertain={...operation,operation_id:randomUUID(),expected_version:28,action:"uncertain"};
  await db.execute("INSERT INTO soul_commitment_event(operation_id,commitment_id,payload_hash,payload_json,resulting_state,resulting_version) VALUES(?,?,?,?,'indeterminate',29)",
    [uncertain.operation_id,proposal.commitment_id,payloadHash(uncertain),JSON.stringify(uncertain)]);
  const preparation=QuestEvidenceSchema.parse({...start,event_id:randomUUID(),kind:"uncertain",expected_version:29,occurred_at_ms:now,
    members:start.members.map(m=>({...m,pending_group_invite:false}))});
  const release=QuestEvidenceSchema.parse({...start,event_id:randomUUID(),kind:"fail",expected_version:29,occurred_at_ms:now,
    resolution:{reason:"cancelled_owned_group_released",original_group_id:50,release_preparation_id:preparation.event_id,acknowledgement_ids:[aq.acknowledgement_id,partnerAck.acknowledgement_id]},
    members:start.members.map(m=>({...m,group_id:0,pending_group_invite:false}))});
  const conn=await db.getConnection();try{await conn.beginTransaction();await recordQuestEvidence(conn,preparation,boot,cohort,now);await recordQuestEvidence(conn,release,boot,cohort,now);await conn.commit();}finally{conn.release();}
  const settle=new CommitmentStore(db,nativeQuestAuthority({cohort,clock:()=>now,cancellationTrialId:proposal.commitment_id,
    bootId:c=>registry.currentBoot(c),currentActor:(c,soul)=>registry.currentActor(c,soul),
    readCancellation:guid=>guid===70?readAck(guid):readPartner(guid)}),()=>now);
  const settleOp={...operation,operation_id:randomUUID(),action:"fail",expected_version:29,evidence_id:release.event_id};
  // Even hash-valid archived evidence must cover both distinct participants.
  for(const invalid of [
    {...preparation,members:[preparation.members[0],preparation.members[0]]},
    {...preparation,occurred_at_ms:now+1},
    {...preparation,members:preparation.members.map(m=>({...m,generation:m.generation+1}))},
  ]){
    await db.execute("UPDATE soul_world_event SET payload_json=?,payload_hash=? WHERE event_id=?",[JSON.stringify(invalid),payloadHash(invalid),preparation.event_id]);
    await assert.rejects(()=>settle.transition(settleOp));
    const [reserved]=await db.query<mysql.RowDataPacket[]>("SELECT COUNT(*) n FROM soul_commitment_participant WHERE reserved_soul_id IS NOT NULL");
    assert.equal(Number(reserved[0]!.n),2);
  }
  await db.execute("UPDATE soul_world_event SET payload_json=?,payload_hash=? WHERE event_id=?",[JSON.stringify(preparation),payloadHash(preparation),preparation.event_id]);
  changedLive=true;await assert.rejects(()=>settle.transition(settleOp));
  const [held]=await db.query<mysql.RowDataPacket[]>("SELECT COUNT(*) n FROM soul_commitment_participant WHERE reserved_soul_id IS NOT NULL");assert.equal(Number(held[0]!.n),2);
  changedLive=false;assert.equal((await settle.transition(settleOp)).state,"failed");
  const [freed]=await db.query<mysql.RowDataPacket[]>("SELECT COUNT(*) n FROM soul_commitment_participant WHERE reserved_soul_id IS NOT NULL");assert.equal(Number(freed[0]!.n),0);
  assert.equal((await settle.transition(settleOp)).duplicate,true);
  console.log("PASS: native cancellation settlement requires both durable receipts and unchanged live state; terminal transition releases reservations exactly once (synthetic native producer)");
  console.log("PASS: durable cancellation intent and acknowledgement, 20 concurrent duplicates each, remapping/refusal, version race, expiry/restart and retained reservations");
  const resumedProposal=ProposalSchema.parse({...proposal,commitment_id:randomUUID(),source_event_id:randomUUID(),deadline_ms:now+60000});
  await db.execute("INSERT INTO soul_commitment(commitment_id,proposal_hash,proposal_json,state,version,deadline_ms) VALUES(?,?,?,'indeterminate',3,?)",
    [resumedProposal.commitment_id,payloadHash(resumedProposal),JSON.stringify(resumedProposal),resumedProposal.deadline_ms]);
  for(const soul of cohort)await db.execute("INSERT INTO soul_commitment_participant VALUES(?,?,TRUE,?)",[resumedProposal.commitment_id,soul,soul]);
  const formerStart=QuestEvidenceSchema.parse({...start,event_id:randomUUID(),commitment_id:resumedProposal.commitment_id,
    terms_hash:questTermsHash(resumedProposal),boot_id:randomUUID(),expected_version:2});
  await db.execute("INSERT INTO soul_world_event(event_id,actor_soul_id,occurred_at_ms,payload_hash,payload_json) VALUES(?,7,9000,?,?)",[formerStart.event_id,payloadHash(formerStart),JSON.stringify(formerStart)]);
  const formerOp={...operation,operation_id:randomUUID(),commitment_id:resumedProposal.commitment_id,expected_version:2,evidence_id:formerStart.event_id};
  await db.execute("INSERT INTO soul_commitment_event(operation_id,commitment_id,payload_hash,payload_json,resulting_state,resulting_version) VALUES(?,?,?,?,'executing',3)",
    [formerOp.operation_id,resumedProposal.commitment_id,payloadHash(formerOp),JSON.stringify(formerOp)]);
  const resumeEvidence=QuestEvidenceSchema.parse({...formerStart,event_id:randomUUID(),boot_id:boot,expected_version:3,occurred_at_ms:now,kind:'resume',
    members:formerStart.members.map(m=>({...m,objective_counts:[{entry:123,count:0}]}))});
  const resumeConn=await db.getConnection();try{await recordQuestEvidence(resumeConn,resumeEvidence,boot,cohort,now);}finally{resumeConn.release();}
  const resumeStore=new CommitmentStore(db,nativeQuestAuthority({resumptionTrialId:resumedProposal.commitment_id,cohort,clock:()=>now,
    bootId:c=>registry.currentBoot(c),currentActor:(c,soul)=>registry.currentActor(c,soul)}),()=>now);
  const resumeOp={...formerOp,operation_id:randomUUID(),action:'resume',expected_version:3,evidence_id:resumeEvidence.event_id};
  const resumed=await Promise.all(Array.from({length:20},()=>resumeStore.transition(resumeOp)));
  assert.equal(resumed.filter(r=>!r.duplicate).length,1);assert(resumed.every(r=>r.state==='executing'&&r.version===4));
  const again={...resumeEvidence,event_id:randomUUID(),expected_version:4};
  const againConn=await db.getConnection();try{await recordQuestEvidence(againConn,again,boot,cohort,now);}finally{againConn.release();}
  await assert.rejects(()=>resumeStore.transition({...resumeOp,operation_id:randomUUID(),expected_version:4,evidence_id:again.event_id}));
  const [stillHeld]=await db.query<mysql.RowDataPacket[]>("SELECT COUNT(*) n FROM soul_commitment_participant WHERE reserved_soul_id IS NOT NULL");assert.equal(Number(stillHeld[0]!.n),2);
  console.log('PASS: restart resume journals once across 20 concurrent duplicates, rejects second same-boot resume and retains both reservations (synthetic native producer)');
 }finally{await db.end();}
}finally{if(created)await admin.query(`DROP DATABASE \`${name}\``);await admin.end();}
