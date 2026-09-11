// Synthetic isolated database fixtures. No game commands or native proof.
import mysql from 'mysql2/promise';
import assert from 'node:assert/strict';
import {randomUUID as uuid} from 'node:crypto';
import {payloadHash} from '../src/living-world/actions.ts';
import {NativeSessionStore} from '../src/living-world/native-sessions.ts';
import {discoverDeliveryOpportunities} from '../src/living-world/delivery-opportunities.ts';
import {MeetingSiteStore,readMeetingSiteObservation,validateMeetingSite} from '../src/living-world/meeting-site-evidence.ts';
import {MeetingPlanStore} from '../src/living-world/meeting-plan.ts';
import {listMeetingPlanJobs} from '../src/living-world/meeting-plan-worker.ts';
import {readMeetingPlanIntent} from '../src/living-world/meeting-plan-intent.ts';
import {meetingRendezvousRequest} from '../src/living-world/meeting-rendezvous-transport.ts';
import {assertDiscoveredMeetingChoices} from '../src/living-world/meeting-plan-authority.ts';
import {MeetingChoiceStore} from '../src/living-world/meeting-choice-store.ts';
import {loadMeetingChoiceContext,assertMeetingChoiceScope} from '../src/living-world/meeting-choice.ts';
import {RendezvousEvidenceStore,readRendezvousOffer} from '../src/living-world/native-rendezvous-evidence.ts';
import {createRendezvousCommitmentStore} from '../src/living-world/native-rendezvous-authority.ts';
import type {RendezvousScope} from '../src/living-world/rendezvous.ts';
import {readRendezvousDispatch} from '../src/living-world/rendezvous-dispatch.ts';
import {RendezvousResultStore} from '../src/living-world/rendezvous-result-store.ts';
import {issueRendezvous} from '../src/living-world/rendezvous-issue.ts';
import {handoffRendezvous} from '../src/living-world/rendezvous-handoff.ts';
import {CommitmentStore} from '../src/living-world/commitments.ts';
import {MaterialTradeEvidenceStore,materialTradeCommitmentAuthority,nativeMaterialTradeAuthority} from '../src/living-world/native-material-trade-authority.ts';
import {MaterialTradeStore} from '../src/living-world/material-trade-store.ts';
import {meetingOutcomeMemory} from '../src/living-world/meeting-outcome-memory.ts';
const name=process.env.LIVING_WORLD_TEST_DB??'';
if(!/^ai_mmo_rendezvous_test_[a-z0-9_]{8,32}$/.test(name))throw Error('explicit isolated database required');
const opts={host:process.env.MYSQL_HOST,port:Number(process.env.MYSQL_PORT??3306),user:process.env.MYSQL_USER,password:process.env.MYSQL_PASSWORD};
const admin=await mysql.createConnection(opts);let created=false;
try{
 await admin.query(`CREATE DATABASE \`${name}\``);created=true;
 const db=mysql.createPool({...opts,database:name,connectionLimit:24,multipleStatements:true});
 try{
  for(const file of ['025_living_world_work.sql','027_living_world_commitments.sql','028_native_actor_sessions.sql',
   '030_item_demand.sql','031_craft_demand_reservation.sql','032_craft_delivery.sql','033_rendezvous_lossless_evidence.sql','034_lossless_commitment_terms.sql','035_meeting_choice.sql','036_meeting_plan.sql','037_dynamic_delivery_plan.sql']){
   const sql=await Bun.file(new URL(`../../sql/ai_mmo/${file}`,import.meta.url)).text();
   assert.deepEqual(sql.match(/\bUSE\s+[^;]+;/gi),['USE ai_mmo;']);await db.query(sql.replace('USE ai_mmo;',''));
  }
  await db.query('CREATE TABLE soul_playerbot(soul_id BIGINT PRIMARY KEY,character_guid BIGINT UNIQUE)');
  await db.query('CREATE TABLE soul_player_profile(soul_id BIGINT PRIMARY KEY)');
  await db.query('INSERT INTO soul_playerbot VALUES(7,70),(8,80)');
  let now=Date.now();const at=now-1000,boot=uuid(),cohort=new Set([7,8]);
  const identity={operation_id:uuid(),commitment_id:uuid(),boot_id:uuid(),soul_id:7,character_guid:70,
   generation:1,expected_version:1,spell_id:2331,skill_id:171};
  const intent={...identity,issued_ms:at-500,expires_ms:at+10000,demand_id:uuid(),demand_version:1,
   inputs:[{item_id:765,count:5,reserve:0}],output:{item_id:2455,count:1}};
  const receipt={...identity,format:'native-craft-production-v1',observed_ms:at,attempted:true,cast_succeeded:true,
   inputs:[{item_id:765,before:5,after:0}],output:{item_id:2455,before:0,after:1},skill_before:25,skill_after:25};
  const dispatch={kind:'craft_production_dispatch',intent},settlement={kind:'craft_production_settlement',receipt};
  const result={kind:'craft_production_result',event_id:intent.operation_id,receipt};
  await db.execute("INSERT INTO soul_commitment(commitment_id,proposal_hash,proposal_json,state,version,deadline_ms) VALUES(?,?,CAST(? AS JSON),'fulfilled',3,?)",
   [intent.commitment_id,payloadHash(intent),JSON.stringify(intent),intent.expires_ms]);
  for(const [operation,payload,state,version] of [[intent.operation_id,dispatch,'indeterminate',2],[uuid(),settlement,'fulfilled',3]] as const)
   await db.execute('INSERT INTO soul_commitment_event(operation_id,commitment_id,payload_hash,payload_json,resulting_state,resulting_version,created_at) VALUES(?,?,?,CAST(? AS JSON),?,?,FROM_UNIXTIME(?/1000))',
    [operation,intent.commitment_id,payloadHash(payload),JSON.stringify(payload),state,version,at+100]);
  await db.execute('INSERT INTO soul_world_event(event_id,actor_soul_id,occurred_at_ms,payload_hash,payload_json) VALUES(?,7,?,?,CAST(? AS JSON))',
   [intent.operation_id,at,payloadHash(result),JSON.stringify(result)]);
  await db.execute('INSERT INTO soul_item_demand(soul_id,item_id,demand_id,version,remaining,observed_ms,expires_ms,boot_id,character_guid,generation) VALUES(8,2455,?,1,1,?,?,?,80,2)',
   [intent.demand_id,now,now+30000,boot]);
  await db.execute("INSERT INTO soul_craft_demand_reservation(operation_id,commitment_id,intent_hash,demand_id,demand_version,item_id,output_count,state) VALUES(?,?,?,?,1,2455,1,'produced')",
   [intent.operation_id,intent.commitment_id,payloadHash(intent),intent.demand_id]);
  const native=new NativeSessionStore(db,cohort,()=>now);await native.boot({boot_id:boot,started_ms:now});
  for(const soul of cohort)await native.observe({boot_id:boot,soul_id:soul,character_guid:soul*10,generation:2,
   sequence_number:1,online:true,is_bot:true,observed_ms:now});
  const discovery=()=>discoverDeliveryOpportunities(db,[7,8],boot,()=>now);
  const found=await discovery();assert.equal(found.opportunities.length,1);
  assert.equal(found.opportunities[0]!.terms.craft_operation_id,intent.operation_id);
  assert.equal(found.destination_verified,false);assert.equal(found.command_authorized,false);
  assert.equal(found.revalidation_required,true);
  await assert.rejects(()=>discoverDeliveryOpportunities(db,[7,8],uuid(),()=>now));
  assert.equal((await discoverDeliveryOpportunities(db,[7],boot,()=>now)).opportunities.length,0);
  await db.execute('UPDATE soul_item_demand SET remaining=0 WHERE demand_id=?',[intent.demand_id]);
  assert.equal((await discovery()).opportunities.length,0);
  await db.execute('UPDATE soul_item_demand SET remaining=1 WHERE demand_id=?',[intent.demand_id]);
  await db.execute('UPDATE soul_craft_demand_reservation SET delivery_operation_id=? WHERE operation_id=?',[uuid(),intent.operation_id]);
  assert.equal((await discovery()).opportunities.length,0);
  await db.execute('UPDATE soul_craft_demand_reservation SET delivery_operation_id=NULL WHERE operation_id=?',[intent.operation_id]);
  const saved=now;now+=30001;assert.equal((await discovery()).opportunities.length,0);now=saved;
  console.log('PASS delivery discovery: receipt-linked obligation, fresh actor/demand, cohort, retired boot and already-bound exclusions; advisory only');
  const scope:RendezvousScope={commitment_id:uuid(),boot_id:boot,supplier:{soul_id:7,character_guid:70,generation:2},
   recipient:{soul_id:8,character_guid:80,generation:2},terms:{kind:'rendezvous',supplier_soul_id:7,recipient_soul_id:8,
    craft_operation_id:intent.operation_id,demand_id:intent.demand_id,item_id:2455,count:1,
    meeting:{spawn_id:30,map_id:0,phase_mask:1,x:0,y:-1057.43994140625,z:402.97198486328125}}};
  const offers=[scope.supplier,scope.recipient].map((actor,i)=>({kind:'rendezvous_offer',event_id:uuid(),commitment_id:scope.commitment_id,
   boot_id:boot,actor,peer:i===0?scope.recipient:scope.supplier,observed_ms:now,decision:'meet',terms:scope.terms,
   position:{map_id:0,phase_mask:1,x:10,y:0,z:0},eligible:true,attempted:false}));
  const siteStore=new MeetingSiteStore(db,cohort,()=>now);
  const site={kind:'meeting_site_observation',event_id:uuid(),boot_id:boot,supplier:scope.supplier,recipient:scope.recipient,
   terms:{craft_operation_id:intent.operation_id,demand_id:intent.demand_id,item_id:2455,count:1},
   site:{...scope.terms.meeting,first_guid:70,second_guid:80,observed_ms:now,first_distance:20,second_distance:30}};
  const recordedSites=await Promise.all(Array.from({length:20},()=>siteStore.record(site)));
  assert.equal(recordedSites.filter(r=>!r.duplicate).length,1);assert(recordedSites.every(r=>r.command_authorized===false));
  const plans=new MeetingPlanStore(db,cohort,()=>now);
  const promoted=await Promise.all(Array.from({length:20},()=>plans.promote({event_id:site.event_id})));
  assert.equal(promoted.filter(r=>!r.duplicate).length,1);
  assert.equal(new Set(promoted.map(r=>r.scope.commitment_id)).size,1);
  assert(promoted.every(r=>r.command_authorized===false&&r.native_offer_required&&r.state==='current'));
  assert.deepEqual(promoted[0]!.scope.terms.meeting,scope.terms.meeting);
  assert.deepEqual((await listMeetingPlanJobs(db,cohort,now)).map(j=>j.soulId),[7,8]);
  assert.equal((await listMeetingPlanJobs(db,new Set([7]),now)).length,0);
  for(const soul of cohort)await db.execute('INSERT INTO soul_meeting_choice(commitment_id,soul_id,request_id,scope_hash,context_hash,created_ms,expires_ms) VALUES(?,?,?,?,?,?,?)',
   [promoted[0]!.scope.commitment_id,soul,uuid(),payloadHash(promoted[0]!.scope),payloadHash({}),now,now+60000]);
  assert.equal((await listMeetingPlanJobs(db,cohort,now)).length,0,'pending claims must not be rescheduled');
  await db.execute('DELETE FROM soul_meeting_choice WHERE commitment_id=?',[promoted[0]!.scope.commitment_id]);
  assert.equal((await listMeetingPlanJobs(db,cohort,now+55000)).length,0,'nearly expired plans do not schedule calls');
  const plannedScope=promoted[0]!.scope,planRequest={commitment_id:plannedScope.commitment_id};
  await assert.rejects(()=>readMeetingPlanIntent(()=>db,cohort,planRequest,()=>now),'missing choices do not imply agreement');
  for(const soul of cohort){
   const context=await loadMeetingChoiceContext(db,cohort,plannedScope,soul);
   await new MeetingChoiceStore(db,()=>now).evaluate(plannedScope,soul,context,async()=>({choice:'meet',reason:soul===7?'honor_owed_work':'need_item'}),
    ()=>assertMeetingChoiceScope(db,cohort,plannedScope,soul,()=>now));
  }
  const readyIntent=await readMeetingPlanIntent(()=>db,cohort,planRequest,()=>now);
  assert.equal(readyIntent.both_chose_meet,true);assert.equal(readyIntent.command_authorized,false);
  assert.equal(readyIntent.operation_id,plannedScope.commitment_id);assert.deepEqual(readyIntent.scope,plannedScope);
  assert.equal(readyIntent.expires_ms,promoted[0]!.expires_ms);
  const checkChoices=async(at=now)=>{
   const c=await db.getConnection();
   try{await c.beginTransaction();await assertDiscoveredMeetingChoices(c,plannedScope,at);}
   finally{await c.rollback();c.release();}
  };
  await checkChoices();
  await assert.rejects(()=>readMeetingPlanIntent(()=>db,new Set([7]),planRequest,()=>now));
  const declined={choice:'decline',reason:'prefer_other_work',model_response_accepted:true,command_authorized:false,native_offer_required:true};
  await db.execute('UPDATE soul_meeting_choice SET result_json=CAST(? AS JSON),result_hash=? WHERE commitment_id=? AND soul_id=8',
   [JSON.stringify(declined),payloadHash(declined),plannedScope.commitment_id]);
  assert.equal((await readMeetingPlanIntent(()=>db,cohort,planRequest,()=>now)).both_chose_meet,false,'peer refusal is not overridden');
  await assert.rejects(()=>checkChoices(),'transactional authority rejects an independently recorded refusal');
  await assert.rejects(()=>checkChoices(now+60000),'transactional authority rejects an expired plan');
  await assert.rejects(()=>readMeetingPlanIntent(()=>db,cohort,planRequest,()=>now+60000),'plan lifetime caps choice lifetime');
  console.log('PASS discovered intent: exact persisted scope, independent decisions and native-offer requirement; no permission to send');
  await assert.rejects(()=>siteStore.record({...site,event_id:uuid()}),'fresh observations are rate limited');
  await assert.rejects(()=>siteStore.record({...site,site:{...site.site,x:1}}),'same event cannot change its site');
  const siteConn=await db.getConnection();
  try{assert.deepEqual(await readMeetingSiteObservation(siteConn,site.event_id),site);}finally{siteConn.release();}
  assert.throws(()=>validateMeetingSite(site,now+5001));
  const originalNow=now;now+=5001;assert.equal((await siteStore.record(site)).duplicate,true);now=originalNow;
  now+=5001;const retriedPlan=await plans.promote({event_id:site.event_id});now=originalNow;
  assert.equal(retriedPlan.expires_ms,promoted[0]!.expires_ms);
  assert.equal(retriedPlan.scope.commitment_id,promoted[0]!.scope.commitment_id);
  const [planReservations]=await db.query<mysql.RowDataPacket[]>('SELECT reserved_soul_id FROM soul_commitment_participant WHERE reserved_soul_id IS NOT NULL');
  assert.equal(planReservations.length,0);
  console.log('PASS meeting plans: concurrent durable promotion, exact destination, immutable retry and no actor reservations');
  console.log('PASS meeting site journal: fractional coordinates, 20-way deduplication, rate bound, immutable site and historical-only retry; no consent or movement');
  const preciseScope=structuredClone(scope);preciseScope.commitment_id=uuid();
  preciseScope.terms.meeting.z=402.97198486328125;
  const preciseOffer={...offers[0]!,event_id:uuid(),commitment_id:preciseScope.commitment_id,terms:preciseScope.terms};
  const preciseStore=new RendezvousEvidenceStore(db,cohort,preciseScope,()=>now);
  await preciseStore.record(preciseOffer);
  const preciseConn=await db.getConnection();
  try{assert.deepEqual(await readRendezvousOffer(preciseConn,preciseOffer.event_id),preciseOffer);}
  finally{preciseConn.release();}
  assert.equal((await preciseStore.record(preciseOffer)).duplicate,true);
  const evidence=new RendezvousEvidenceStore(db,cohort,scope,()=>now);
  const recorded=await Promise.all(Array.from({length:20},()=>evidence.record(offers[0])));
  assert.equal(recorded.filter(r=>!r.duplicate).length,1);
  await evidence.record(offers[1]);
  const store=createRendezvousCommitmentStore(db,cohort,scope,()=>now);
  const proposal={commitment_id:scope.commitment_id,source_event_id:offers[0]!.event_id,participants:[7,8],terms:scope.terms,deadline_ms:now+20000};
  // Independent fixture for the dynamic transport, after testing the planner.
  // Replace only the unstarted test draft; no live data is used by this script.
  await db.execute('UPDATE soul_meeting_plan SET active_operation_id=NULL WHERE commitment_id=?',[plannedScope.commitment_id]);
  await db.execute('INSERT INTO soul_meeting_plan(commitment_id,site_event_id,craft_operation_id,active_operation_id,scope_exact_text,scope_hash,created_ms,expires_ms) VALUES(?,?,?,?,?,?,?,?)',
   [scope.commitment_id,uuid(),scope.terms.craft_operation_id,scope.terms.craft_operation_id,JSON.stringify(scope),payloadHash(scope),now,now+60000]);
  await assert.rejects(()=>meetingRendezvousRequest('propose',proposal,()=>db,cohort,()=>now),'missing decisions block a dynamic proposal');
  for(const soul of cohort){
   const context=await loadMeetingChoiceContext(db,cohort,scope,soul);
   await new MeetingChoiceStore(db,()=>now).evaluate(scope,soul,context,async()=>({choice:'meet',reason:soul===7?'honor_owed_work':'need_item'}),
    ()=>assertMeetingChoiceScope(db,cohort,scope,soul,()=>now));
  }
  await meetingRendezvousRequest('propose',proposal,()=>db,cohort,()=>now);
  const op=(actor:number,version:number,action:string)=>({operation_id:uuid(),commitment_id:scope.commitment_id,
   expected_version:version,actor_soul_id:actor,evidence_id:offers[actor===7?0:1]!.event_id,action});
  const accept=op(7,0,'accept');
  const accepted=await Promise.all(Array.from({length:20},()=>store.transition(accept)));
  assert.equal(accepted.filter(r=>!r.duplicate).length,1);
  await assert.rejects(()=>store.transition(op(7,1,'dispatch')));
  await meetingRendezvousRequest('accept',op(8,1,'accept'),()=>db,cohort,()=>now);
  assert.equal((await discovery()).opportunities.length,0,'reserved meeting actors are not offered for another delivery');
  const send=op(7,2,'dispatch');
  const issue=()=>meetingRendezvousRequest('dispatch',send,()=>db,cohort,()=>Math.max(now,Date.now())) as ReturnType<typeof issueRendezvous>;
  const issued=await Promise.all(Array.from({length:20},issue));
  assert.equal(issued.filter(r=>!r.duplicate).length,1);assert(issued.every(r=>r.state==='indeterminate'));
  assert.equal(issued.filter(r=>r.command_authorized).length,1);
  assert(issued.filter(r=>r.duplicate).every(r=>!r.command_authorized));
  assert.equal((await issue()).command_authorized,false,'lost authorization must not be reissued');
  const inspect=async()=>{
   const c=await db.getConnection();
   try{await c.beginTransaction();const result=await readRendezvousDispatch(c,send.operation_id);await c.commit();return result;}
   catch(error){await c.rollback();throw error;}finally{c.release();}
  };
  const recovered=await inspect();
  assert.deepEqual(recovered.dispatch.scope,scope);assert.equal(recovered.command_authorized,false);
  assert.equal(recovered.version,3);
  now=Math.max(now,recovered.dispatch.issued_ms)+1;
  const results=new RendezvousResultStore(db,cohort,scope.commitment_id,()=>now);
  const sample={format:'native-rendezvous-result-v1',event_id:uuid(),operation_id:send.operation_id,
   commitment_id:scope.commitment_id,boot_id:boot,spawn_id:30,observed_ms:now,
   actors:[scope.supplier,scope.recipient].map(actor=>({actor,position:{map_id:0,phase_mask:1,x:0,y:scope.terms.meeting.y,z:scope.terms.meeting.z},checked_ms:now,state:'waiting',eligible:true}))};
  const samples=await Promise.all(Array.from({length:20},()=>results.record(sample)));
  assert.equal(samples.filter(r=>!r.duplicate).length,1);
  assert(samples.every(r=>r.command_authorized===false&&r.reservations_releasable===false));
  await assert.rejects(()=>results.record({...sample,spawn_id:31}));
  await assert.rejects(()=>results.record({...sample,event_id:uuid(),boot_id:uuid()}));
  if(process.env.LIVING_WORLD_RENDEZVOUS_TEST_HANDOFF==='1'){
   const tradeId=uuid(),terms={kind:'material_trade',supplier_soul_id:7,recipient_soul_id:8,
    craft_operation_id:intent.operation_id,demand_id:intent.demand_id,demand_version:1,item_id:2455,
    stack_guid:123,count:1,price_copper:10,supplier_reserve:0,recipient_gold_reserve:0};
   const tradeOffers=[scope.supplier,scope.recipient].map((a,i)=>({kind:'material_trade_offer',event_id:uuid(),commitment_id:tradeId,
    decision:'trade',role:i===0?'supplier':'recipient',boot_id:boot,soul_id:a.soul_id,character_guid:a.character_guid,generation:a.generation,
    observed_ms:now,terms,own_item_count:i===0?1:0,own_money:1000,offered_stack_count:i===0?1:0,
    peer_character_guid:i===0?80:70,peer_generation:2,peer_nearby:true,can_trade:true,attempted:false}));
   const nativeTrade=new MaterialTradeEvidenceStore(db,cohort,()=>now);
   for(const offer of tradeOffers)await nativeTrade.record(offer);
   const agreement=new CommitmentStore(db,materialTradeCommitmentAuthority(db,cohort,tradeId,()=>now),()=>now);
   await agreement.propose({commitment_id:tradeId,source_event_id:tradeOffers[0]!.event_id,participants:[7,8],terms,deadline_ms:now+20000});
   const acceptance=(i:number)=>({operation_id:uuid(),commitment_id:tradeId,expected_version:i,actor_soul_id:i===0?7:8,
    evidence_id:tradeOffers[i]!.event_id,action:'accept'});
   const handoff={operation_id:uuid(),meeting_operation_id:send.operation_id,meeting_event_id:sample.event_id,
    trade_commitment_id:tradeId,supplier_acceptance:acceptance(0),recipient_acceptance:acceptance(1)};
   const transfer=(body:unknown=handoff)=>handoffRendezvous(db,cohort,scope,tradeId,body,()=>now);
   await assert.rejects(()=>agreement.transition(handoff.supplier_acceptance),'ordinary acceptance cannot steal meeting reservation');
   await assert.rejects(()=>transfer({...handoff,meeting_event_id:uuid()}));
   now+=5001;await assert.rejects(()=>transfer(),'stale meeting cannot hand off');now-=5001;
   const transfers=await Promise.all(Array.from({length:20},()=>transfer()));
   assert.equal(transfers.filter(r=>!r.duplicate).length,1);assert(transfers.every(r=>!r.command_authorized&&r.trade_version===2));
   const [owners]=await db.query<mysql.RowDataPacket[]>('SELECT commitment_id,COUNT(*) n FROM soul_commitment_participant WHERE reserved_soul_id IS NOT NULL GROUP BY commitment_id');
   assert.equal(owners.length,1);assert.equal(owners[0]!.commitment_id,tradeId);assert.equal(Number(owners[0]!.n),2);
   const [meeting]=await db.query<mysql.RowDataPacket[]>('SELECT state,version FROM soul_commitment WHERE commitment_id=?',[scope.commitment_id]);
   assert.equal(meeting[0]!.state,'fulfilled');assert.equal(Number(meeting[0]!.version),4);
   const memory=await meetingOutcomeMemory(db,7,80,Math.max(now,Date.now())+1);
   assert(memory.includes('met_this_partner'),'fractional-coordinate meeting must survive historical memory readback');
   assert(memory.includes('"delivery_verified":false'),'meeting memory must not claim a transfer');
   await assert.rejects(()=>transfer({...handoff,meeting_event_id:uuid()}),'changed duplicate rejected');
   const trader=new MaterialTradeStore(db,cohort,nativeMaterialTradeAuthority(async()=>{throw Error('no native receipt in fixture');},()=>now),()=>now);
   const tradeIntent={operation_id:uuid(),commitment_id:tradeId,boot_id:boot,expected_version:2,supplier:scope.supplier,
    recipient:scope.recipient,terms,issued_ms:now,expires_ms:now+10000};
   assert.equal((await trader.issue(tradeIntent)).command_authorized,true,'normal trade authority must recheck the handed-off commitment');
   assert.equal((await trader.issue(tradeIntent)).command_authorized,false);
   assert.equal((await transfer()).duplicate,true,'old handoff never reissues native authority');
   console.log('PASS atomic rendezvous handoff: fresh bilateral consent, 20-way exactly-once reservation transfer, stale/missing rejection and normal downstream trade issue; no native transfer proof');
  }else{
  const fail=(evidence_id:string)=>({...op(7,3,'fail'),evidence_id});
  await assert.rejects(()=>store.transition(fail(sample.event_id)),'waiting is not terminal');
  const partial={...sample,event_id:uuid(),actors:sample.actors.map((a,i)=>({...a,state:i===0?'interrupted':'waiting'}))};
  await results.record(partial);
  await assert.rejects(()=>store.transition(fail(partial.event_id)),'one stopped actor cannot release either reservation');
  const restarted=createRendezvousCommitmentStore(db,cohort,scope,()=>now);
  now+=60000;
  const resumedResults=new RendezvousResultStore(db,cohort,scope.commitment_id,()=>now);
  assert.equal((await resumedResults.record(sample)).duplicate,true);
  await assert.rejects(()=>resumedResults.record({...sample,event_id:uuid()}),'a new stale result is not a retry');
  assert.equal((await restarted.transition(send)).duplicate,true);
  assert.deepEqual((await inspect()).dispatch,recovered.dispatch,'recovery reads historical scope without refreshing its lease');
  await assert.rejects(()=>restarted.transition(op(7,3,'expire')));
  await assert.rejects(()=>restarted.transition(op(7,3,'dispatch')));
  const [held]=await db.query<mysql.RowDataPacket[]>('SELECT COUNT(*) n FROM soul_commitment_participant WHERE reserved_soul_id IS NOT NULL');
  assert.equal(Number(held[0]!.n),2);
  const [events]=await db.query<mysql.RowDataPacket[]>('SELECT COUNT(*) n FROM soul_commitment_event WHERE commitment_id=?',[scope.commitment_id]);
  assert.equal(Number(events[0]!.n),3);
  await db.execute('UPDATE soul_commitment_event SET payload_hash=? WHERE operation_id=?',['0'.repeat(64),accept.operation_id]);
  await assert.rejects(inspect,'corrupt acceptance journal must not reconstruct a dispatch');
  await db.execute('UPDATE soul_commitment_event SET payload_hash=? WHERE operation_id=?',[payloadHash(accept),accept.operation_id]);
  for(const soul of cohort)await native.observe({boot_id:boot,soul_id:soul,character_guid:soul*10,generation:2,
   sequence_number:2,online:true,is_bot:true,observed_ms:now});
  const ended={...sample,event_id:uuid(),observed_ms:now,
   actors:sample.actors.map((a,i)=>({...a,checked_ms:i===0?sample.observed_ms:now,state:'interrupted',eligible:false}))};
  await results.record(ended);
  const failure=fail(ended.event_id);
  now+=5001;
  await assert.rejects(()=>store.transition(failure),'stale terminal evidence cannot release reservations');
  now-=5001;
  const failed=await Promise.all(Array.from({length:20},()=>restarted.transition(failure)));
  assert.equal(failed.filter(r=>!r.duplicate).length,1);
  assert(failed.every(r=>r.state==='failed'&&r.version===4));
  const [released]=await db.query<mysql.RowDataPacket[]>('SELECT COUNT(*) n FROM soul_commitment_participant WHERE reserved_soul_id IS NOT NULL');
  assert.equal(Number(released[0]!.n),0);
  const [craft]=await db.query<mysql.RowDataPacket[]>('SELECT state,delivery_operation_id FROM soul_craft_demand_reservation WHERE operation_id=?',[intent.operation_id]);
  assert.equal(craft[0]!.state,'produced');assert.equal(craft[0]!.delivery_operation_id,null);
  now+=60000;
  assert.equal((await restarted.transition(failure)).duplicate,true,'failure retry remains acknowledgement only');
  await assert.rejects(inspect,'settled meeting cannot reconstruct a send');
  console.log('PASS rendezvous database: bilateral acceptance, concurrent dispatch/results/failure, no replay, terminal-only actor release and preserved craft obligation; native movement unverified');
  for(const soul of cohort)await native.observe({boot_id:boot,soul_id:soul,character_guid:soul*10,generation:2,
   sequence_number:3,online:true,is_bot:true,observed_ms:now});
  await db.execute('UPDATE soul_item_demand SET observed_ms=?,expires_ms=? WHERE demand_id=?',[now,now+30000,intent.demand_id]);
  const freshSite={...site,event_id:uuid(),site:{...site.site,observed_ms:now}};
  await siteStore.record(freshSite);
  const replacements=await Promise.all(Array.from({length:20},()=>plans.promote({event_id:freshSite.event_id})));
  assert.equal(replacements.filter(r=>!r.duplicate).length,1,'concurrent terminal recovery creates one replacement');
  assert.equal(new Set(replacements.map(r=>r.scope.commitment_id)).size,1);
  const freshPlan=replacements[0]!;
  assert.notEqual(freshPlan.scope.commitment_id,promoted[0]!.scope.commitment_id,
   'a fresh plan replaces an expired, terminally failed agreement');
  const [retiredFailed]=await db.query<mysql.RowDataPacket[]>('SELECT active_operation_id FROM soul_meeting_plan WHERE commitment_id=?',[scope.commitment_id]);
  assert.equal(retiredFailed[0]!.active_operation_id,null,'terminal failed plan releases only its operation pointer');
  // Historical retries remain immutable while the replacement owns the craft operation.
  assert.equal((await plans.promote({event_id:site.event_id})).state,'expired');
  await db.execute("INSERT INTO soul_commitment(commitment_id,proposal_hash,proposal_json,state,version,deadline_ms) VALUES(?,?,CAST(? AS JSON),'proposed',0,?)",
   [freshPlan.scope.commitment_id,payloadHash(freshPlan.scope),JSON.stringify(freshPlan.scope),now+60000]);
  now+=60001;
  for(const soul of cohort)await native.observe({boot_id:boot,soul_id:soul,character_guid:soul*10,generation:2,
   sequence_number:4,online:true,is_bot:true,observed_ms:now});
  await db.execute('UPDATE soul_item_demand SET observed_ms=?,expires_ms=? WHERE demand_id=?',[now,now+30000,intent.demand_id]);
  const newerSite={...site,event_id:uuid(),site:{...site.site,observed_ms:now}};
  await siteStore.record(newerSite);
  await assert.rejects(()=>plans.promote({event_id:newerSite.event_id}),'started agreement cannot be superseded');
  const replacementBoot=uuid();now+=60001;await native.boot({boot_id:replacementBoot,started_ms:now});
  for(const soul of cohort)await native.observe({boot_id:replacementBoot,soul_id:soul,character_guid:soul*10,generation:1,
   sequence_number:1,online:true,is_bot:true,observed_ms:now});
  await db.execute('UPDATE soul_item_demand SET boot_id=?,generation=1,observed_ms=?,expires_ms=? WHERE demand_id=?',
   [replacementBoot,now,now+30000,intent.demand_id]);
  await db.execute("UPDATE soul_commitment SET state='indeterminate',version=3 WHERE commitment_id=?",[freshPlan.scope.commitment_id]);
  for(const soul of cohort)await db.execute('INSERT INTO soul_commitment_participant(commitment_id,soul_id,accepted,reserved_soul_id) VALUES(?,?,TRUE,?)',
   [freshPlan.scope.commitment_id,soul,soul]);
  const restartSite={...site,event_id:uuid(),boot_id:replacementBoot,
   supplier:{...site.supplier,generation:1},recipient:{...site.recipient,generation:1},site:{...site.site,observed_ms:now}};
  await siteStore.record(restartSite);const afterRestart=await plans.promote({event_id:restartSite.event_id});
  assert.notEqual(afterRestart.scope.commitment_id,freshPlan.scope.commitment_id);
  const [retired]=await db.query<mysql.RowDataPacket[]>("SELECT state,version FROM soul_commitment WHERE commitment_id=?",[freshPlan.scope.commitment_id]);
  assert.equal(retired[0]!.state,'failed');assert.equal(Number(retired[0]!.version),4);
  const [restartFailures]=await db.query<mysql.RowDataPacket[]>("SELECT payload_json FROM soul_commitment_event WHERE commitment_id=? AND resulting_state='failed'",[freshPlan.scope.commitment_id]);
  assert.equal(restartFailures.length,1);const restartPayload=restartFailures[0]!.payload_json;
  assert.equal((typeof restartPayload==='string'?JSON.parse(restartPayload):restartPayload).kind,'rendezvous_restart_failure');
  console.log('PASS plan renewal: fresh observation replaces expired unstarted or terminally failed work; historical retry stays expired; live agreement preserved');
  }
 }finally{await db.end();}
}finally{if(created)await admin.query(`DROP DATABASE \`${name}\``);await admin.end();}
