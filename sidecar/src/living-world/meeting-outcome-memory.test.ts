import {expect,test} from 'bun:test';
import type {Pool} from 'mysql2/promise';
import {meetingOutcomeMemory} from './meeting-outcome-memory.ts';
import {payloadHash} from './actions.ts';
const id=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
function fixture(){
 const position={map_id:571,phase_mask:1,x:111.111,y:222.222,z:333.333};
 const p={commitment_id:id(1),source_event_id:id(2),participants:[1,2],deadline_ms:20000,
  terms:{kind:'rendezvous',supplier_soul_id:1,recipient_soul_id:2,craft_operation_id:id(9),demand_id:id(8),
   item_id:41510,count:1,meeting:{...position,spawn_id:123}}};
 const d={operation_id:id(1),commitment_id:id(1),expected_version:2,actor_soul_id:1,evidence_id:id(2),action:'dispatch'};
 const h={kind:'rendezvous_trade_handoff',request:{operation_id:id(3),meeting_operation_id:id(1),meeting_event_id:id(4),
  trade_commitment_id:id(5),supplier_acceptance:{operation_id:id(6),commitment_id:id(5),expected_version:0,actor_soul_id:1,evidence_id:id(10),action:'accept'},
  recipient_acceptance:{operation_id:id(7),commitment_id:id(5),expected_version:1,actor_soul_id:2,evidence_id:id(11),action:'accept'}}};
 const r={format:'native-rendezvous-result-v1',event_id:id(4),operation_id:id(1),commitment_id:id(1),boot_id:id(12),
  spawn_id:123,observed_ms:11000,actors:[1,2].map(soul=>({actor:{soul_id:soul,character_guid:soul*10,generation:0},
   position:{...position},checked_ms:11000,state:'waiting',eligible:true}))};
 const row={commitment_id:id(1),proposal_json:p,proposal_hash:payloadHash(p),state:'fulfilled',version:4,
  self_id:2,self_accepted:1,peer_id:1,peer_accepted:1,peer_guid:10,
  handoff_id:id(3),handoff_json:h,handoff_hash:payloadHash(h),handoff_state:'fulfilled',handoff_version:4,handoff_ms:12000,
  dispatch_json:d,dispatch_hash:payloadHash(d),dispatch_id:id(1),dispatch_state:'indeterminate',dispatch_version:3,issued_ms:10000,
  native_id:id(4),native_actor:1,native_ms:11000,native_json:r,native_hash:payloadHash(r)};
 return {row,p,d,h,r};
}
const db=(rows:unknown[])=>({execute:async(sql:string,args:unknown[])=>{
 expect(args).toEqual([2,10]);expect(sql).toContain('me.accepted=TRUE');expect(sql).toContain('LIMIT 3');return [rows];
}} as unknown as Pool);
test('recalls own past meeting across restart without claiming delivery or leaking coordinates',async()=>{
 const {row}=fixture();const text=await meetingOutcomeMemory(db([row]),2,10,999999);
 expect(text).toContain('"own_experience":"met_this_partner"');expect(text).toContain('"delivery_verified":false');
 expect(text).toContain('"payment_verified":false');expect(text).toContain('not current activity');
 for(const value of [id(1),id(12),'111.111','spawn_id','generation','boot_id'])expect(text).not.toContain(value);
});
test('rejects corrupt, foreign, future, nonconsenting and mismatched meeting records',async()=>{
 for(const patch of [{self_id:1},{peer_id:3},{peer_guid:11},{self_accepted:0},{peer_accepted:0},
  {proposal_hash:'bad'},{handoff_hash:'bad'},{dispatch_hash:'bad'},{native_hash:'bad'},{version:3},
  {state:'indeterminate'},{handoff_state:'failed'},{handoff_version:3},{dispatch_version:2},
  {dispatch_state:'executing'},{native_actor:2},{native_ms:12000},{handoff_ms:17000},{handoff_ms:999999},
  {dispatch_id:id(20)},{handoff_id:id(20)},{native_id:id(20)},{issued_ms:12000}]){
  const {row}=fixture();expect(await meetingOutcomeMemory(db([{...row,...patch}]),2,10,30000)).toBe('');
 }
 for(const change of [(r:ReturnType<typeof fixture>['r'])=>{r.actors[0]!.position.x+=100;},
  (r:ReturnType<typeof fixture>['r'])=>{r.actors[0]!.state='traveling';},
  (r:ReturnType<typeof fixture>['r'])=>{r.actors[0]!.eligible=false;},
  (r:ReturnType<typeof fixture>['r'])=>{r.actors[0]!.actor.character_guid=11;}]){
  const {row,r}=fixture();change(r);row.native_hash=payloadHash(r);
  expect(await meetingOutcomeMemory(db([row]),2,10,30000)).toBe('');
 }
});
test('deduplicates meetings and returns no invented memory for missing or invalid input',async()=>{
 const {row}=fixture();const text=await meetingOutcomeMemory(db([row,row]),2,10,30000);
 expect(text.match(/met_this_partner/g)?.length).toBe(1);
 expect(await meetingOutcomeMemory(db([]),2,10)).toBe('');
 expect(await meetingOutcomeMemory({} as Pool,2,10,NaN)).toBe('');
});
