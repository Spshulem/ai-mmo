// Isolated integration test. Fixture authority is not a production verifier.
import mysql from "mysql2/promise";
import {randomUUID} from "node:crypto";
import assert from "node:assert/strict";
import {CommitmentStore, type CommitmentAuthority} from "../src/living-world/commitments.ts";
import {nativeQuestAuthority,recordQuestEvidence,questTermsHash,type QuestEvidence} from "../src/living-world/quest-evidence.ts";
import {NativeSessionStore} from "../src/living-world/native-sessions.ts";
import {createLivingWorldRoute} from "../src/routes/living-world.ts";
import {createInspectorRoute} from "../src/routes/inspector.ts";
import {readQuestRecovery} from "../src/living-world/quest-recovery.ts";
import {commitmentMemory} from "../src/living-world/commitment-memory.ts";
const name=process.env.LIVING_WORLD_TEST_DB??"";
if(!/^ai_mmo_commitment_test_[a-z0-9_]{8,40}$/.test(name))throw Error("explicit isolated LIVING_WORLD_TEST_DB required");
const opts={host:process.env.MYSQL_HOST,port:Number(process.env.MYSQL_PORT??3306),user:process.env.MYSQL_USER,password:process.env.MYSQL_PASSWORD};
const admin=await mysql.createConnection(opts);let created=false;
try{
  await admin.query(`CREATE DATABASE \`${name}\``);created=true;
  const db=mysql.createPool({...opts,database:name,connectionLimit:16,multipleStatements:true});
  try{
    const sql=await Bun.file(new URL("../../sql/ai_mmo/027_living_world_commitments.sql",import.meta.url)).text();
    assert.deepEqual(sql.match(/\bUSE\s+[^;]+;/gi),["USE ai_mmo;"]);
    await db.query(sql.replace("USE ai_mmo;",""));await db.query(sql.replace("USE ai_mmo;",""));
    const exact=await Bun.file(new URL("../../sql/ai_mmo/034_lossless_commitment_terms.sql",import.meta.url)).text();
    await db.query(exact.replace("USE ai_mmo;",""));
    let now=1000;
    const evidence=new Set<string>();
    const authority:CommitmentAuthority=async(_,p,op)=>{assert(evidence.has(op?.evidence_id??p.source_event_id),"unverified fixture evidence");};
    const store=new CommitmentStore(db,authority,()=>now);
    const proposal=(members:number[])=>{const source_event_id=randomUUID();evidence.add(source_event_id);return {commitment_id:randomUUID(),source_event_id,participants:members,terms:{kind:"quest",quest_id:12},deadline_ms:100000};};
    const a=proposal([7,8]),b=proposal([7,9]);
    await Promise.all(Array.from({length:100},()=>store.propose(a)));
    await store.propose(b);
    await assert.rejects(()=>store.propose({...a,terms:{kind:"quest",quest_id:13}}));
    const operation=(commitment_id:string,actor_soul_id:number,expected_version:number,action:string)=>{
      const evidence_id=randomUUID();evidence.add(evidence_id);
      return {operation_id:randomUUID(),commitment_id,actor_soul_id,expected_version,action,evidence_id};
    };
    const accept=operation(a.commitment_id,7,0,"accept");
    const results=await Promise.all(Array.from({length:100},()=>store.transition(accept)));
    assert.equal(results.filter(r=>!r.duplicate).length,1);
    await assert.rejects(()=>store.transition(operation(b.commitment_id,7,0,"accept")),"double booking");
    await assert.rejects(()=>store.transition(operation(a.commitment_id,8,0,"accept")),"stale version");
    await assert.rejects(()=>store.transition({...operation(a.commitment_id,8,1,"accept"),evidence_id:randomUUID()}));
    assert.equal((await store.transition(operation(a.commitment_id,8,1,"accept"))).state,"accepted");
    await assert.rejects(()=>store.transition(operation(a.commitment_id,7,2,"fulfill")));
    assert.equal((await store.transition(operation(a.commitment_id,7,2,"start"))).state,"executing");
    await assert.rejects(()=>store.transition(operation(a.commitment_id,7,3,"cancel")));
    await store.transition(operation(a.commitment_id,7,3,"uncertain"));
    now=200000;
    await assert.rejects(()=>store.transition(operation(a.commitment_id,7,4,"expire")));
    const restarted=new CommitmentStore(db,authority,()=>now);
    assert.equal((await restarted.transition(accept)).duplicate,true,"restart retry");
    assert.equal((await restarted.transition(operation(a.commitment_id,7,4,"fulfill"))).state,"fulfilled");
    const [held]=await db.query<mysql.RowDataPacket[]>("SELECT COUNT(*) n FROM soul_commitment_participant WHERE reserved_soul_id IS NOT NULL");
    assert.equal(Number(held[0]!.n),0,"terminal outcome releases reservations");
    assert.equal((await restarted.transition(operation(b.commitment_id,9,0,"expire"))).state,"expired");
    now=1000;
    const c=proposal([20,21]),d=proposal([20,22]);
    await store.propose(c);await store.propose(d);
    const race=await Promise.allSettled([store.transition(operation(c.commitment_id,20,0,"accept")),store.transition(operation(d.commitment_id,20,0,"accept"))]);
    assert.equal(race.filter(r=>r.status==="fulfilled").length,1,"concurrent competing plans reserve once");
    const winner=race[0]!.status==="fulfilled"?c:d;
    await store.transition(operation(winner.commitment_id,20,1,"cancel"));
    const [journal]=await db.query<mysql.RowDataPacket[]>("SELECT COUNT(*) n FROM soul_commitment_event WHERE commitment_id=?",[winner.commitment_id]);
    assert.equal(Number(journal[0]!.n),2,"accept and cancel journal are durable");
    const invitePlan=proposal([40,41]);await store.propose(invitePlan);
    await store.transition(operation(invitePlan.commitment_id,40,0,"accept"));
    await store.transition(operation(invitePlan.commitment_id,41,1,"accept"));
    const dispatch=operation(invitePlan.commitment_id,40,2,"dispatch");
    const dispatched=await store.transition(dispatch);
    assert.equal(dispatched.state,"indeterminate");assert.equal(dispatched.duplicate,false);
    const recovered=new CommitmentStore(db,authority,()=>now);
    assert.equal((await recovered.transition(dispatch)).duplicate,true,"lost dispatch acknowledgement never authorizes a second send");
    await assert.rejects(()=>recovered.transition(operation(invitePlan.commitment_id,40,3,"dispatch")),"new operation cannot redispatch");
    now=200000;
    await assert.rejects(()=>recovered.transition(operation(invitePlan.commitment_id,40,3,"expire")),"deadline cannot release an in-flight invitation");
    await assert.rejects(()=>recovered.transition(operation(invitePlan.commitment_id,40,3,"cancel")));
    const [reservedInvite]=await db.query<mysql.RowDataPacket[]>("SELECT COUNT(*) n FROM soul_commitment_participant WHERE commitment_id=? AND reserved_soul_id IS NOT NULL",[invitePlan.commitment_id]);
    assert.equal(Number(reservedInvite[0]!.n),2,"both actors remain reserved across uncertainty and restart");
    now=1000;
    assert.equal((await recovered.transition(operation(invitePlan.commitment_id,40,3,"start"))).state,"executing");
    const eventsSql=await Bun.file(new URL("../../sql/ai_mmo/025_living_world_work.sql",import.meta.url)).text();
    assert.deepEqual(eventsSql.match(/\bUSE\s+[^;]+;/gi),["USE ai_mmo;"]);
    await db.query(eventsSql.replace("USE ai_mmo;",""));
    // Inspector joins durable craft obligations even for a quest-only sample.
    for(const file of ['030_item_demand.sql','031_craft_demand_reservation.sql','032_craft_delivery.sql']){
      const sql=await Bun.file(new URL(`../../sql/ai_mmo/${file}`,import.meta.url)).text();
      await db.query(sql.replace('USE ai_mmo;',''));
    }
    await db.query("CREATE TABLE soul_playerbot(soul_id BIGINT PRIMARY KEY,character_guid INT NOT NULL); INSERT INTO soul_playerbot VALUES(30,300),(31,310)");
    const boot=randomUUID(),nativePlan={...proposal([30,31]),terms:{kind:"quest" as const,quest_id:12}};
    let generation=1;
    const nativeAuthority=nativeQuestAuthority({bootId:()=>boot,cohort:new Set([30,31]),clock:()=>now,
      currentActor:async(_,soul)=>({character_guid:soul*10,generation,boot_id:boot})});
    const nativeStore=new CommitmentStore(db,nativeAuthority,()=>now);
    const event:QuestEvidence={format:"native-quest-commitment-v1",event_id:nativePlan.source_event_id,boot_id:boot,
      commitment_id:nativePlan.commitment_id,terms_hash:questTermsHash(nativePlan),expected_version:0,
      actor_soul_id:30,occurred_at_ms:now,quest_id:12,kind:"proposal",members:[30,31].map(soul_id=>({soul_id,character_guid:soul_id*10,generation:1,is_bot:true,in_world:true,map:0,instance:0,phase:1,x:0,y:0,z:0,group_id:0,quest_status:"incomplete",decision:"none"}))};
    const record=async(e:QuestEvidence)=>{
      const conn=await db.getConnection();
      try{await conn.beginTransaction();await recordQuestEvidence(conn,e,boot,new Set([30,31]),now);await conn.commit();}
      catch(error){await conn.rollback();throw error;}finally{conn.release();}
    };
    await assert.rejects(()=>nativeStore.propose(nativePlan),"missing persisted source");
    await record(event);await record(event);
    await assert.rejects(()=>record({...event,quest_id:13}),"event ID cannot change payload");
    assert.equal((await nativeStore.propose(nativePlan)).state,"proposed");
    const consent={...event,event_id:randomUUID(),kind:"accept" as const,members:event.members.map(m=>({...m,decision:m.soul_id===30?"accept" as const:"none" as const}))};
    await record(consent);
    const nativeAccept={...operation(nativePlan.commitment_id,30,0,"accept"),evidence_id:consent.event_id};
    generation=2;
    await assert.rejects(()=>nativeStore.transition(nativeAccept),"relogged actor cannot reuse old consent");
    generation=1;
    await db.query("UPDATE soul_playerbot SET character_guid=301 WHERE soul_id=30");
    await assert.rejects(()=>nativeStore.transition(nativeAccept),"changed mapping cannot use old evidence");
    await db.query("UPDATE soul_playerbot SET character_guid=300 WHERE soul_id=30");
    assert.equal((await nativeStore.transition(nativeAccept)).version,1);
    const sessionsSql=await Bun.file(new URL("../../sql/ai_mmo/028_native_actor_sessions.sql",import.meta.url)).text();
    assert.deepEqual(sessionsSql.match(/\bUSE\s+[^;]+;/gi),["USE ai_mmo;"]);
    await db.query(sessionsSql.replace("USE ai_mmo;",""));await db.query(sessionsSql.replace("USE ai_mmo;",""));
    const sessions=new NativeSessionStore(db,new Set([30,31]),()=>now);
    await assert.rejects(()=>sessions.boot({boot_id:randomUUID(),started_ms:now+90000}));
    await sessions.boot({boot_id:boot,started_ms:now});
    await sessions.boot({boot_id:boot,started_ms:now});
    const sample=(soul_id:number)=>({boot_id:boot,soul_id,character_guid:soul_id*10,generation:1,sequence_number:1,online:true,is_bot:true as const,observed_ms:now});
    await Promise.all([sessions.observe(sample(30)),sessions.observe(sample(31))]);
    const duplicateSamples=await Promise.all(Array.from({length:20},()=>sessions.observe(sample(30))));
    assert(duplicateSamples.every(r=>r.result==="duplicate"));
    await sessions.observe({...sample(30),generation:2,sequence_number:2,online:false});
    await assert.rejects(()=>sessions.observe(sample(30)),"late heartbeat cannot undo logout");
    const reader=await db.getConnection();
    try{assert.equal(await sessions.currentActor(reader,30),null);}finally{reader.release();}
    await sessions.observe({...sample(30),generation:3,sequence_number:3});
    const route=createLivingWorldRoute(()=>db,{enabled:true,execution:false,cohort:[30,31],nativeEvidence:true},()=>new Date(now));
    const post=(path:string,body:unknown)=>route.request(path,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
    const acceptSecond={...consent,event_id:randomUUID(),actor_soul_id:31,expected_version:1,members:consent.members.map(m=>({...m,decision:m.soul_id===31?"accept" as const:"none" as const}))};
    assert.equal((await post("/native/quest-evidence",acceptSecond)).status,200);
    const secondOp={...operation(nativePlan.commitment_id,31,1,"accept"),evidence_id:acceptSecond.event_id};
    assert.equal((await post("/commitments/transition",secondOp)).status,409,"registry rejects old generation");
    const freshSecond={...acceptSecond,event_id:randomUUID(),members:acceptSecond.members.map(m=>({...m,generation:m.soul_id===30?3:1}))};
    assert.equal((await post("/native/quest-evidence",freshSecond)).status,200);
    const response=await post("/commitments/transition",{...secondOp,evidence_id:freshSecond.event_id});
    assert.equal(response.status,200);assert.equal((await response.json() as {state:string}).state,"accepted");
    const opportunity={opportunity_id:randomUUID(),boot_id:boot,observed_ms:now,quest_id:12,
      members:freshSecond.members.map(m=>({...m,decision:"none"}))};
    const planned=await post("/native/quest-opportunity",opportunity);
    assert.equal(planned.status,200);
    const planBody=await planned.json() as {commitment_id:string;state:string;terms_hash:string};
    assert.equal(planBody.commitment_id,opportunity.opportunity_id);assert.equal(planBody.state,"proposed");
    const replayed=await post("/native/quest-opportunity",opportunity);
    assert.deepEqual(await replayed.json(),planBody,"lost response retry keeps the exact proposal");
    const [proposalMembers]=await db.query<mysql.RowDataPacket[]>("SELECT SUM(accepted) accepted,SUM(reserved_soul_id IS NOT NULL) reserved FROM soul_commitment_participant WHERE commitment_id=?",[planBody.commitment_id]);
    assert.equal(Number(proposalMembers[0]!.accepted),0);assert.equal(Number(proposalMembers[0]!.reserved),0);
    const inspected=await createInspectorRoute(()=>db).request("/api/commitments?hours=24&limit=100");
    assert.equal(inspected.status,200);
    const projection=await inspected.json() as {available:boolean;commitments:{id:string;state:string;accepted_participants:number;reserved_participants:number}[]};
    assert.equal(projection.available,true);
    assert.deepEqual(projection.commitments.find(c=>c.id===planBody.commitment_id)?.state,"proposed");
    assert.equal(projection.commitments.find(c=>c.id===planBody.commitment_id)?.accepted_participants,0);
    assert.equal(projection.commitments.find(c=>c.id===planBody.commitment_id)?.reserved_participants,0);
    const dispatchEvidence={...freshSecond,event_id:randomUUID(),kind:"dispatch" as const,expected_version:2,
      members:freshSecond.members.map(m=>({...m,decision:"none" as const}))};
    assert.equal((await post("/native/quest-evidence",dispatchEvidence)).status,200);
    const nativeDispatch={...operation(nativePlan.commitment_id,31,2,"dispatch"),evidence_id:dispatchEvidence.event_id};
    const nativeSent=await post("/commitments/transition",nativeDispatch);
    assert.equal(nativeSent.status,200);assert.equal((await nativeSent.json() as {state:string}).state,"indeterminate");
    assert.equal((await (await post("/commitments/transition",nativeDispatch)).json() as {duplicate:boolean}).duplicate,true);
    const observedStart={...dispatchEvidence,event_id:randomUUID(),kind:"start" as const,expected_version:3};
    assert.equal((await post("/native/quest-evidence",observedStart)).status,200);
    const startOp={...operation(nativePlan.commitment_id,31,3,"start"),evidence_id:observedStart.event_id};
    assert.equal((await post("/commitments/transition",startOp)).status,409,"dispatch is not proof of group entry");
    const groupedStart={...observedStart,event_id:randomUUID(),members:observedStart.members.map(m=>({...m,group_id:50}))};
    assert.equal((await post("/native/quest-evidence",groupedStart)).status,200);
    assert.equal((await post("/commitments/transition",{...startOp,evidence_id:groupedStart.event_id})).status,200);
    const progress={...groupedStart,event_id:randomUUID(),kind:"progress" as const,expected_version:4,
      members:groupedStart.members.map(m=>({...m,objective_counts:[{entry:123,count:1}]}))};
    assert.equal((await post("/native/quest-evidence",progress)).status,200);
    const progressResult=await post("/commitments/transition",{...operation(nativePlan.commitment_id,31,4,"progress"),evidence_id:progress.event_id});
    assert.equal(progressResult.status,200);
    assert.equal((await progressResult.json() as {state:string}).state,"executing","objective credit is not fulfillment");
    const withProgress=await (await createInspectorRoute(()=>db).request('/api/commitments')).json() as {commitments:{id:string;progress:{quest_id:number;contribution_certified:boolean}|null}[]};
    const projected=withProgress.commitments.find(c=>c.id===nativePlan.commitment_id)!.progress;
    assert.equal(projected!.quest_id,12);assert.equal(projected!.contribution_certified,false);
    assert.match(await commitmentMemory(db,30,310),/Shared agreement records/);
    assert.equal(await commitmentMemory(db,30,999),"","unmapped whisper audience receives no agreement");
    assert.equal(await commitmentMemory(db,31,310),"","self whisper is not partner recall");
    await db.execute("UPDATE soul_commitment_participant SET accepted=FALSE WHERE commitment_id=? AND soul_id=31",[nativePlan.commitment_id]);
    assert.equal(await commitmentMemory(db,30,310),"","unaccepted partner cannot recall collaboration");
    await db.execute("UPDATE soul_commitment_participant SET accepted=TRUE WHERE commitment_id=? AND soul_id=31",[nativePlan.commitment_id]);
    const recovery=await readQuestRecovery(db,new Set([30,31]),{boot_id:boot,soul_id:30},()=>now);
    assert.equal(recovery.available,true);assert.equal(recovery.command_authorized,false);
    assert.equal(recovery.group_id,50);assert.equal(recovery.first_generation,3);
    assert.equal(recovery.version,5);assert.equal(recovery.deadline_passed,false);
    await assert.rejects(()=>readQuestRecovery(db,new Set([30]),{boot_id:boot,soul_id:30},()=>now),"cannot recover another cohort participant");
    now=100001;
    await sessions.observe({...sample(30),generation:3,sequence_number:4});
    await sessions.observe({...sample(31),sequence_number:2});
    const overdue=await readQuestRecovery(db,new Set([30,31]),{boot_id:boot,soul_id:30},()=>now);
    assert.equal(overdue.deadline_passed,true);assert.equal(overdue.command_authorized,false);
    const uncertain={...progress,event_id:randomUUID(),kind:"uncertain" as const,actor_soul_id:30,expected_version:5,occurred_at_ms:now};
    await record(uncertain);
    assert.equal((await post("/commitments/transition",{...operation(nativePlan.commitment_id,30,5,"uncertain"),evidence_id:uncertain.event_id})).status,200);
    const failure:QuestEvidence={...uncertain,event_id:randomUUID(),kind:"fail",expected_version:6,
      resolution:{reason:"overdue_unfocused_group_released",original_group_id:50,focus_never_dispatched:true},
      members:uncertain.members.map(m=>({...m,group_id:0,pending_group_invite:false}))};
    await record(failure);
    const failOp={...operation(nativePlan.commitment_id,30,6,"fail"),evidence_id:failure.event_id};
    assert.equal((await post("/commitments/transition",failOp)).status,409,"failure trial is default off");
    const abandonStore=new CommitmentStore(db,nativeQuestAuthority({bootId:c=>sessions.currentBoot(c),cohort:new Set([30,31]),clock:()=>now,
      currentActor:(c,id)=>sessions.currentActor(c,id),abandonmentTrialId:nativePlan.commitment_id}),()=>now);
    const wrongGroup={...failure,event_id:randomUUID(),resolution:{...failure.resolution!,original_group_id:51}};
    await record(wrongGroup);
    await assert.rejects(()=>abandonStore.transition({...failOp,operation_id:randomUUID(),evidence_id:wrongGroup.event_id}),"must release original native group");
    assert.equal((await abandonStore.transition(failOp)).state,"failed");
    assert.equal((await abandonStore.transition(failOp)).duplicate,true,"terminal retry cannot replay release");
    const [released]=await db.execute<mysql.RowDataPacket[]>("SELECT COUNT(*) n FROM soul_commitment_participant WHERE commitment_id=? AND reserved_soul_id IS NOT NULL",[nativePlan.commitment_id]);
    assert.equal(Number(released[0]!.n),0,"verified native abandonment releases both actors");
    const rendezvousInput={opportunity_id:randomUUID(),boot_id:boot,observed_ms:now,quest_id:12,rendezvous:"quest_objective",
      members:failure.members.map((m,i)=>({...m,x:i*5000,team:0,decision:"none"}))};
    assert.equal((await post("/native/quest-opportunity",rendezvousInput)).status,409,"ordinary runtime denies remote agreements");
    const remoteRoute=createLivingWorldRoute(()=>db,{enabled:true,execution:false,cohort:[30,31],nativeEvidence:true,questRendezvous:true},()=>new Date(now));
    const remotePost=(path:string,body:unknown)=>remoteRoute.request(path,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
    const remoteResult=await remotePost("/native/quest-opportunity",rendezvousInput);assert.equal(remoteResult.status,200);
    const remotePlan=await remoteResult.json() as {commitment_id:string;terms_hash:string};
    let remoteVersion=0;
    const remoteStep=async(kind:QuestEvidence["kind"],actor:number,close=false)=>{
      const completed=kind==="fulfill";
      const members=rendezvousInput.members.map((m,i)=>({...m,x:close?i*10:i*5000,
        group_id:["start","progress","fulfill"].includes(kind)?60:0,
        quest_status:completed?"complete":"incomplete",decision:kind==="accept"&&m.soul_id===actor?"accept":"none"}));
      const receipt={format:"native-quest-commitment-v1",event_id:randomUUID(),boot_id:boot,commitment_id:remotePlan.commitment_id,
        terms_hash:remotePlan.terms_hash,expected_version:remoteVersion,actor_soul_id:actor,occurred_at_ms:now,quest_id:12,kind,members};
      assert.equal((await remotePost("/native/quest-evidence",receipt)).status,200);
      const result=await remotePost("/commitments/transition",{...operation(remotePlan.commitment_id,actor,remoteVersion,kind),evidence_id:receipt.event_id});
      if(result.status===200)remoteVersion++;
      return result;
    };
    assert.equal((await remoteStep("accept",30)).status,200);assert.equal((await remoteStep("accept",31)).status,200);
    assert.equal((await remoteStep("dispatch",30)).status,200);assert.equal((await remoteStep("start",30)).status,200);
    assert.equal((await remoteStep("progress",30)).status,200);
    assert.equal((await remoteStep("fulfill",30)).status,409,"remote credit does not certify a completed rendezvous");
    assert.equal((await remoteStep("fulfill",30,true)).status,200,"nearby native group completion settles remote agreement");
    const newBoot=randomUUID();now+=1000;await sessions.boot({boot_id:newBoot,started_ms:now});
    await assert.rejects(()=>readQuestRecovery(db,new Set([30,31]),{boot_id:boot,soul_id:30},()=>now),"retired boot cannot recover authority");
    await assert.rejects(()=>sessions.boot({boot_id:boot,started_ms:now-1000}));
    await assert.rejects(()=>sessions.observe(sample(30)),"retired boot cannot restore session");
    console.log("PASS: persistent runtime/session registry, duplicate and reordered snapshots, logout/relogin, gated evidence-to-commitment route, retired boot rejection");
    console.log("PASS: persisted native quest evidence, collision rejection, current-session authority and mapping revalidation (synthetic fixture producer)");
    console.log("PASS: 100 duplicate proposals/acceptances, competing booking, native-evidence rejection, stale version, uncertainty, restart and reservation release");
  }finally{await db.end();}
}finally{if(created)await admin.query(`DROP DATABASE \`${name}\``);await admin.end();}
