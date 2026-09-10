import {expect,test} from 'bun:test';
import type {Pool,PoolConnection} from 'mysql2/promise';
import {payloadHash} from './actions.ts';
import {RendezvousEvidenceStore,readRendezvousOffer} from './native-rendezvous-evidence.ts';
import type {RendezvousScope} from './rendezvous.ts';
import {rendezvousCommitmentAuthority} from './native-rendezvous-authority.ts';
import {ProposalSchema,OperationSchema} from './commitments.ts';

const uuid=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
function fixture(){
  let now=10000,boot=uuid(1),commits=0,rollbacks=0,releases=0;
  const supplier={soul_id:1,character_guid:10,generation:2},recipient={soul_id:2,character_guid:20,generation:3};
  const scope:RendezvousScope={commitment_id:uuid(2),boot_id:boot,supplier,recipient,
    terms:{kind:'rendezvous',supplier_soul_id:1,recipient_soul_id:2,craft_operation_id:uuid(3),demand_id:uuid(4),
      item_id:41510,count:1,meeting:{spawn_id:30,map_id:571,phase_mask:1,x:0,y:0,z:0}}};
  const offer={kind:'rendezvous_offer',event_id:uuid(5),commitment_id:scope.commitment_id,boot_id:boot,
    actor:supplier,peer:recipient,observed_ms:now,decision:'meet',terms:scope.terms,
    position:{map_id:571,phase_mask:1,x:5,y:0,z:0},eligible:true,attempted:false};
  const sessions=new Map([supplier,recipient].map(a=>[a.soul_id,{...a,boot_id:boot,observed_ms:now,online:true}]));
  const events=new Map<string,Record<string,unknown>>();
  const journal:Record<string,unknown>[]=[];
  const statements:string[]=[];
  const c={beginTransaction:async()=>{},commit:async()=>{commits++;},rollback:async()=>{rollbacks++;},release:()=>{releases++;},
    execute:async(sql:string,args:unknown[]=[])=>{
      statements.push(sql);
      if(sql.startsWith('SELECT boot_id'))return [[{boot_id:boot}]];
      if(sql.includes('FROM soul_playerbot'))return [[{character_guid:Number(args[0])*10}]];
      if(sql.includes('FROM soul_native_actor_session'))return [[sessions.get(Number(args[0]))].filter(Boolean)];
      if(sql.includes('FROM soul_world_event'))return [[events.get(String(args[0]))].filter(Boolean)];
      if(sql.includes('FROM soul_commitment_event'))return [journal];
      if(sql.startsWith('INSERT INTO soul_world_event')){
        events.set(String(args[0]),{event_id:args[0],actor_soul_id:args[1],occurred_at_ms:args[2],payload_hash:args[3],payload_json:args[4],payload_exact_text:args[5]});
        return [{}];
      }
      throw new Error(`Unexpected SQL: ${sql}`);
    }};
  const db={getConnection:async()=>c} as unknown as Pool;
  return {scope,offer,events,sessions,statements,journal,db,c:c as unknown as PoolConnection,
    clock:()=>now,store:new RendezvousEvidenceStore(db,new Set([1,2]),scope,()=>now),
    setNow:(v:number)=>{now=v;},setBoot:(v:string)=>{boot=v;},counters:()=>({commits,rollbacks,releases})};
}
test('records one native offer and acknowledges exact retries without action writes',async()=>{
  const f=fixture();
  expect(await f.store.record(f.offer)).toEqual({duplicate:false,command_authorized:false});
  f.setNow(16000);
  expect(await f.store.record(f.offer)).toEqual({duplicate:true,command_authorized:false});
  expect(f.events.size).toBe(1);
  expect(f.statements.filter(s=>s.startsWith('INSERT'))).toHaveLength(1);
  expect(f.counters()).toEqual({commits:2,rollbacks:0,releases:2});
});
test('rejects current boot, session, offline and freshness failures before insertion',async()=>{
  for(const mutate of [
    (f:ReturnType<typeof fixture>)=>f.setBoot(uuid(99)),
    (f:ReturnType<typeof fixture>)=>{f.sessions.get(2)!.generation++;},
    (f:ReturnType<typeof fixture>)=>{f.sessions.get(1)!.online=false;},
    (f:ReturnType<typeof fixture>)=>{f.sessions.get(2)!.character_guid=99;},
    (f:ReturnType<typeof fixture>)=>f.setNow(15001),
  ]){
    const f=fixture();mutate(f);
    await expect(f.store.record(f.offer)).rejects.toThrow();
    expect(f.events.size).toBe(0);expect(f.counters()).toEqual({commits:0,rollbacks:1,releases:1});
  }
});
test('duplicate event tampering and changed payload cannot be accepted',async()=>{
  for(const corrupt of ['hash','actor','time','event'] as const){
    const f=fixture();await f.store.record(f.offer);
    const row=f.events.get(f.offer.event_id)!;
    if(corrupt==='hash')row.payload_hash='bad';
    if(corrupt==='actor')row.actor_soul_id=2;
    if(corrupt==='time')row.occurred_at_ms=9999;
    if(corrupt==='event'){
      const changed={...f.offer,event_id:uuid(88)};
      row.payload_json=JSON.stringify(changed);row.payload_exact_text=JSON.stringify(changed);row.payload_hash=payloadHash(changed);
    }
    await expect(f.store.record(f.offer)).rejects.toThrow('integrity');
  }
  const f=fixture();await f.store.record(f.offer);
  await expect(f.store.record({...f.offer,observed_ms:10001})).rejects.toThrow('event reused');
});
test('exact evidence survives database JSON numeric rendering without relaxing hashes',async()=>{
  const f=fixture();
  f.scope.terms.meeting.z=402.97198486328125;
  // Fixture store freezes its original scope; use the precise scope explicitly.
  const store=new RendezvousEvidenceStore(f.db,new Set([1,2]),f.scope,f.clock);
  await store.record(f.offer);
  const row=f.events.get(f.offer.event_id)!;
  const rounded=JSON.parse(String(row.payload_json));
  rounded.terms.meeting.z=402.9719848632813;
  row.payload_json=rounded;
  expect((await readRendezvousOffer(f.c,f.offer.event_id)).terms.meeting.z).toBe(402.97198486328125);
  expect(await store.record(f.offer)).toEqual({duplicate:true,command_authorized:false});
  row.payload_exact_text=null;
  await expect(readRendezvousOffer(f.c,f.offer.event_id)).rejects.toThrow('integrity');
  row.payload_exact_text=JSON.stringify(rounded);
  await expect(readRendezvousOffer(f.c,f.offer.event_id)).rejects.toThrow('integrity');
});
test('legacy exact evidence remains readable without synthesizing an exact payload',async()=>{
  const f=fixture();await f.store.record(f.offer);
  f.events.get(f.offer.event_id)!.payload_exact_text=null;
  expect((await readRendezvousOffer(f.c,f.offer.event_id)).event_id).toBe(f.offer.event_id);
});
test('external mutation of the configured trial cannot widen evidence authority',async()=>{
  const f=fixture();f.scope.terms.meeting.spawn_id=99;
  await expect(f.store.record(f.offer)).rejects.toThrow('consent changed');
  expect(f.events.size).toBe(0);
});

test('dispatch authority requires both recorded acceptances and obligation verification',async()=>{
  const f=fixture();let verified=0;
  const authority=rendezvousCommitmentAuthority(f.db,new Set([1,2]),f.scope,async()=>{verified++;},f.clock);
  const p=ProposalSchema.parse({commitment_id:f.scope.commitment_id,source_event_id:f.offer.event_id,
    terms:f.scope.terms,participants:[1,2],deadline_ms:20000});
  const op=OperationSchema.parse({operation_id:uuid(10),commitment_id:p.commitment_id,expected_version:2,
    actor_soul_id:1,evidence_id:f.offer.event_id,action:'dispatch'});
  await f.store.record(f.offer);
  await authority(f.c,p,null);
  await authority(f.c,p,{...op,action:'accept'});
  await expect(authority(f.c,p,op)).rejects.toThrow();
  const buyer={...f.offer,event_id:uuid(6),actor:f.scope.recipient,peer:f.scope.supplier};
  await f.store.record(buyer);
  for(const e of [f.offer,buyer]){
    const accepted={...op,operation_id:uuid(20+e.actor.soul_id),action:'accept',actor_soul_id:e.actor.soul_id,evidence_id:e.event_id};
    f.journal.push({payload_json:accepted,payload_hash:payloadHash(accepted)});
  }
  await authority(f.c,p,op);
  expect(verified).toBe(4);
  const reject=rendezvousCommitmentAuthority(f.db,new Set([1,2]),f.scope,async()=>{throw new Error('obligation unavailable');},f.clock);
  await expect(reject(f.c,p,op)).rejects.toThrow('obligation unavailable');
  f.journal[0]!.payload_hash='bad';
  await expect(authority(f.c,p,op)).rejects.toThrow('journal integrity');
});
test('pre-dispatch expiry does not depend on retired sessions; no completion authority is implied',async()=>{
  const f=fixture();let verified=0;
  const authority=rendezvousCommitmentAuthority(f.db,new Set([1,2]),f.scope,async()=>{verified++;},f.clock);
  const p=ProposalSchema.parse({commitment_id:f.scope.commitment_id,source_event_id:f.offer.event_id,
    terms:f.scope.terms,participants:[1,2],deadline_ms:11000});
  const op=OperationSchema.parse({operation_id:uuid(10),commitment_id:p.commitment_id,expected_version:2,
    actor_soul_id:1,evidence_id:f.offer.event_id,action:'expire'});
  f.setBoot(uuid(99));f.setNow(20000);
  await authority(f.c,p,op);expect(verified).toBe(0);
  await expect(authority(f.c,p,{...op,action:'fail'})).rejects.toThrow('terminal evidence missing');
  for(const action of ['fulfill','resume','start','cancel'] as const)
    await expect(authority(f.c,p,{...op,action})).rejects.toThrow('unsupported');
  // State/deadline enforcement remains in CommitmentStore, not this adapter.
});
test('recorded refusal rejects a proposal but never supplies consent or dispatch authority',async()=>{
  const f=fixture();let verified=0;
  const authority=rendezvousCommitmentAuthority(f.db,new Set([1,2]),f.scope,async()=>{verified++;},f.clock);
  const p=ProposalSchema.parse({commitment_id:f.scope.commitment_id,source_event_id:f.offer.event_id,
    terms:f.scope.terms,participants:[1,2],deadline_ms:20000});
  const refusal={...f.offer,event_id:uuid(60),actor:f.scope.recipient,peer:f.scope.supplier,
    decision:'decline',eligible:false};
  const op=OperationSchema.parse({operation_id:uuid(61),commitment_id:p.commitment_id,expected_version:1,
    actor_soul_id:2,evidence_id:refusal.event_id,action:'decline'});
  await f.store.record(f.offer);
  expect(await f.store.record(refusal)).toEqual({duplicate:false,command_authorized:false});
  await authority(f.c,p,op);expect(verified).toBe(0);
  await expect(authority(f.c,p,{...op,actor_soul_id:1})).rejects.toThrow('refusal actor changed');
  await expect(authority(f.c,p,{...op,evidence_id:f.offer.event_id})).rejects.toThrow('decision changed');
  for(const action of ['accept','dispatch'] as const)
    await expect(authority(f.c,p,{...op,action})).rejects.toThrow('decision changed');
  f.setNow(15001);
  await expect(authority(f.c,p,op)).rejects.toThrow('stale');
  // Recording a retry is still acknowledgement only, not renewed refusal.
  expect(await f.store.record(refusal)).toEqual({duplicate:true,command_authorized:false});
});
