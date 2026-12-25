import {expect,test} from 'bun:test';
import type {Pool} from 'mysql2/promise';
import {meetingDecisionMemory} from './meeting-decision-memory.ts';
import {payloadHash} from './actions.ts';
const id=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
function fixture(){
 const terms={kind:'rendezvous',supplier_soul_id:1,recipient_soul_id:2,craft_operation_id:id(9),
  demand_id:id(8),item_id:41510,count:1,meeting:{spawn_id:123,map_id:571,phase_mask:1,x:111.111,y:222.222,z:333.333}};
 const p={commitment_id:id(1),source_event_id:id(2),participants:[1,2],terms,deadline_ms:20000};
 const e={kind:'rendezvous_offer',event_id:id(3),commitment_id:id(1),boot_id:id(4),
  actor:{soul_id:2,character_guid:20,generation:1},peer:{soul_id:1,character_guid:10,generation:1},
  observed_ms:10000,decision:'decline',eligible:false,attempted:false,terms,
  position:{map_id:571,phase_mask:1,x:0,y:0,z:0}};
 const op={operation_id:id(5),commitment_id:id(1),expected_version:1,actor_soul_id:2,evidence_id:id(3),action:'decline'};
 const row={proposal_json:p,proposal_hash:payloadHash(p),operation_json:op,operation_hash:payloadHash(op),
  evidence_json:e,evidence_hash:payloadHash(e),version:2,resulting_version:2,state:'declined',
  self_id:2,peer_id:1,peer_guid:10,actor_soul_id:2,occurred_at_ms:10000};
 return {row,p,e,op};
}
const db=(rows:unknown[])=>({execute:async(sql:string,args:unknown[])=>{
 expect(args).toEqual([2,10]);expect(sql).toContain('w.actor_soul_id=me.soul_id');
 expect(sql).toContain('LIMIT 3');return [rows];
}} as unknown as Pool);
test('recalls only own verified refusal without inventing reason, delivery or private coordinates',async()=>{
 const {row}=fixture();const text=await meetingDecisionMemory(db([row]),2,10,15000);
 expect(text).toContain('"own_decision":"declined"');expect(text).toContain('"proposed_count":1');
 expect(text).toContain('No reason was recorded');expect(text).toContain('historical recall');
 expect(text).not.toContain('Both of you accepted');
 for(const value of [id(1),id(3),'111.111','spawn_id','generation','boot_id'])expect(text).not.toContain(value);
});
test('rejects foreign, corrupt, mismatched and future evidence even if returned by storage',async()=>{
 for(const patch of [{self_id:1},{peer_id:3},{peer_guid:11},{actor_soul_id:1},{state:'accepted'},
  {proposal_hash:'bad'},{operation_hash:'bad'},{evidence_hash:'bad'},{version:3},{resulting_version:1},
  {occurred_at_ms:11000},{proposal_json:'invalid'}]){
  const {row}=fixture();expect(await meetingDecisionMemory(db([{...row,...patch}]),2,10,15000)).toBe('');
 }
 for(const mutate of [(e:ReturnType<typeof fixture>['e'])=>{e.decision='meet';},
  (e:ReturnType<typeof fixture>['e'])=>{e.peer.character_guid=11;},
  (e:ReturnType<typeof fixture>['e'])=>{e.terms={...e.terms,count:2};},
  (e:ReturnType<typeof fixture>['e'])=>{e.actor.soul_id=1;}]){
  const {row,e}=fixture();mutate(e);row.evidence_hash=payloadHash(e);
  expect(await meetingDecisionMemory(db([row]),2,10,15000)).toBe('');
 }
 const {row}=fixture();expect(await meetingDecisionMemory(db([row]),2,10,9999)).toBe('');
});
test('missing records and invalid caller identities provide no memory',async()=>{
 expect(await meetingDecisionMemory(db([]),2,10,15000)).toBe('');
 expect(await meetingDecisionMemory({} as Pool,0,10,15000)).toBe('');
 expect(await meetingDecisionMemory({} as Pool,2,10,NaN)).toBe('');
});
