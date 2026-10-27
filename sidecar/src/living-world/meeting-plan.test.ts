import {test,expect} from 'bun:test';
import {projectMeetingPlan,MeetingPlanRequest,assertCurrentMeetingPlan,canSupersedeMeetingCommitment} from './meeting-plan.ts';
import {canReconcileRetiredMeeting} from './meeting-restart-recovery.ts';
import type {PoolConnection} from 'mysql2/promise';
import {payloadHash} from './actions.ts';
const id='00000000-0000-4000-8000-000000000001';
const scope={commitment_id:id,boot_id:id,supplier:{soul_id:7,character_guid:70,generation:1},recipient:{soul_id:8,character_guid:80,generation:1},
 terms:{kind:'rendezvous' as const,supplier_soul_id:7,recipient_soul_id:8,craft_operation_id:id,demand_id:id,item_id:1,count:1,
  meeting:{spawn_id:1,map_id:0,phase_mask:1,x:0,y:-1057.43994140625,z:402.97198486328125}}};
const row={commitment_id:id,site_event_id:id,craft_operation_id:id,active_operation_id:id,scope_exact_text:JSON.stringify(scope),
 scope_hash:payloadHash(scope),created_ms:10000,expires_ms:310000};
test('meeting plan projection preserves scope and distinguishes expiry from authority',()=>{
 const result=projectMeetingPlan(row,10000);expect(result.scope).toEqual(scope);expect(result.state).toBe('current');
 expect(result.command_authorized).toBe(false);expect(result.native_offer_required).toBe(true);
 expect(projectMeetingPlan(row,310000).state).toBe('expired');
 expect(projectMeetingPlan({...row,expires_ms:70000},10000).state).toBe('expired');
 expect(projectMeetingPlan({...row,active_operation_id:null},10000).state).toBe('expired');
 for(const patch of [{scope_hash:'bad'},{expires_ms:70001},{commitment_id:'bad'},{craft_operation_id:'bad'},{scope_exact_text:'{}'}])
  expect(()=>projectMeetingPlan({...row,...patch},10000)).toThrow();
 expect(()=>MeetingPlanRequest.parse({event_id:id,scope})).toThrow();
});
test('discovered choices cannot use an expired, superseded or altered plan',async()=>{
 const s=projectMeetingPlan(row,10000).scope;
 const connection=(rows:unknown[])=>({execute:async()=>[rows,[]]}) as unknown as PoolConnection;
 await assertCurrentMeetingPlan(connection([]),s,10000);
 await assertCurrentMeetingPlan(connection([row]),s,10000);
 await expect(assertCurrentMeetingPlan(connection([row]),s,310000)).rejects.toThrow();
 await expect(assertCurrentMeetingPlan(connection([{...row,active_operation_id:null}]),s,10000)).rejects.toThrow();
 await expect(assertCurrentMeetingPlan(connection([row]),{...s,boot_id:'00000000-0000-4000-8000-000000000002'},10000)).rejects.toThrow();
});
test('only safely reconciled terminal states release an expired plan',()=>{
 for(const state of ['failed','expired','cancelled','declined'])expect(canSupersedeMeetingCommitment(state,4)).toBe(true);
 for(const state of ['proposed','accepted','executing','indeterminate','fulfilled','quarantined',null])
  expect(canSupersedeMeetingCommitment(state,4)).toBe(false);
 expect(canSupersedeMeetingCommitment('failed',0)).toBe(false);
 expect(canSupersedeMeetingCommitment('failed',Number.NaN)).toBe(false);
});
test('only a non-economic indeterminate meeting from a retired boot can be reconciled',()=>{
 const next='00000000-0000-4000-8000-000000000002';
 expect(canReconcileRetiredMeeting('indeterminate',3,id,next,0)).toBe(true);
 expect(canReconcileRetiredMeeting('indeterminate',3,id,id,0)).toBe(false);
 expect(canReconcileRetiredMeeting('indeterminate',2,id,next,0)).toBe(false);
 expect(canReconcileRetiredMeeting('indeterminate',3,id,next,1)).toBe(false);
 expect(canReconcileRetiredMeeting('fulfilled',4,id,next,0)).toBe(false);
});
