import {expect,test} from 'bun:test';
import {validateRendezvousResult} from './rendezvous-result.ts';
const uuid=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
function fixture(){
 const supplier={soul_id:1,character_guid:10,generation:2},recipient={soul_id:2,character_guid:20,generation:3};
 const position={map_id:571,phase_mask:1,x:0,y:0,z:0};
 const dispatch={operation_id:uuid(1),issued_ms:10000,expires_ms:30000,scope:{commitment_id:uuid(2),boot_id:uuid(3),supplier,recipient,
  terms:{kind:'rendezvous',supplier_soul_id:1,recipient_soul_id:2,craft_operation_id:uuid(4),demand_id:uuid(5),item_id:2455,count:1,
   meeting:{...position,spawn_id:30}}}};
 const result={format:'native-rendezvous-result-v1',event_id:uuid(6),operation_id:uuid(1),commitment_id:uuid(2),boot_id:uuid(3),spawn_id:30,
  observed_ms:12000,actors:[supplier,recipient].map(actor=>({actor,position:{...position},checked_ms:12000,state:'waiting',eligible:true}))};
 return {dispatch,result};
}
test('fresh simultaneous waiting is meeting observation, not release or delivery',()=>{
 const {dispatch,result}=fixture();
 expect(validateRendezvousResult(dispatch,result,12000)).toEqual({status:'meeting_observed',command_authorized:false,
  reservations_releasable:false,delivery_verified:false});
 expect(validateRendezvousResult(dispatch,{...result,actors:result.actors.reverse()},12000).status).toBe('meeting_observed');
});
test('two arrivals do not establish proximity, shared phase, eligibility or simultaneity',()=>{
 for(const patch of [{state:'traveling'},{eligible:false},{position:{map_id:0,phase_mask:1,x:0,y:0,z:0}},
  {position:{map_id:571,phase_mask:2,x:0,y:0,z:0}},{position:{map_id:571,phase_mask:1,x:6,y:0,z:0}}]){
  const {dispatch,result}=fixture();Object.assign(result.actors[1]!,patch);
  expect(validateRendezvousResult(dispatch,result,12000).status).toBe('unconfirmed');
 }
 const {dispatch,result}=fixture();result.actors[0]!.position.x=-4;result.actors[1]!.position.x=4;
 expect(validateRendezvousResult(dispatch,result,12000).status).toBe('unconfirmed');
});
test('changed identity, stale state, duplicated actors and future timestamps reject',()=>{
 for(const patch of [{operation_id:uuid(99)},{boot_id:uuid(99)},{spawn_id:31},{observed_ms:12001}]){
  const {dispatch,result}=fixture();expect(()=>validateRendezvousResult(dispatch,{...result,...patch},12000)).toThrow();
 }
 for(const checked_ms of [9999,12001]){const {dispatch,result}=fixture();result.actors[0]!.checked_ms=checked_ms;
  expect(()=>validateRendezvousResult(dispatch,result,12000)).toThrow();}
 const {dispatch,result}=fixture();result.actors[1]=result.actors[0]!;
 expect(()=>validateRendezvousResult(dispatch,result,12000)).toThrow();
 expect(()=>validateRendezvousResult(dispatch,fixture().result,18000)).toThrow('stale');
});
test('terminal observations never silently release reservations or replay',()=>{
 const {dispatch,result}=fixture();
 result.actors[0]!.state='wait_expired';result.actors[1]!.state='interrupted';
 expect(validateRendezvousResult(dispatch,result,12000)).toMatchObject({status:'both_legs_ended',reservations_releasable:false,command_authorized:false});
});
test('native cancellation fences both legs but is never delivery or direct release authority',()=>{
 const {dispatch,result}=fixture();
 result.actors[0]!.state='cancelled';
 expect(validateRendezvousResult(dispatch,result,12000).status).toBe('unconfirmed');
 result.actors[1]!.state='cancelled';
 expect(validateRendezvousResult(dispatch,result,12000)).toEqual({status:'both_legs_ended',
  reservations_releasable:false,command_authorized:false,delivery_verified:false});
 result.actors[0]!.checked_ms=9999;
 expect(()=>validateRendezvousResult(dispatch,result,12000)).toThrow('leg observation stale');
});
test('transport age and leg age share one freshness budget',()=>{
 const {dispatch,result}=fixture();
 result.observed_ms=15000;
 for(const actor of result.actors)actor.checked_ms=10000;
 // Each separate interval would be below five seconds, but their sum is not.
 expect(()=>validateRendezvousResult(dispatch,result,19000)).toThrow('leg observation stale');
 for(const actor of result.actors)actor.checked_ms=14000;
 expect(validateRendezvousResult(dispatch,result,19000).status).toBe('meeting_observed');
 expect(()=>validateRendezvousResult(dispatch,result,19001)).toThrow('leg observation stale');
});
test('fresh native pair read can confirm staggered immutable terminal legs, never old active legs',()=>{
 const {dispatch,result}=fixture();
 result.observed_ms=100000;
 result.actors[0]!.state='stalled';result.actors[0]!.checked_ms=11000;
 result.actors[1]!.state='expired';result.actors[1]!.checked_ms=99000;
 expect(validateRendezvousResult(dispatch,result,100000).status).toBe('both_legs_ended');
 expect(()=>validateRendezvousResult(dispatch,result,105001)).toThrow('result stale');
 result.actors[0]!.state='waiting';
 expect(()=>validateRendezvousResult(dispatch,result,100000)).toThrow('leg observation stale');
 result.actors[0]!.state='stalled';result.actors[0]!.checked_ms=9999;
 expect(()=>validateRendezvousResult(dispatch,result,100000)).toThrow('leg observation stale');
});
