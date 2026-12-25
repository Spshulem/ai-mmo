import {test,expect} from 'bun:test';
import {randomUUID as uuid} from 'node:crypto';
import type {RowDataPacket} from 'mysql2/promise';
import {projectMeetingChoice} from './meeting-choice-consumption.ts';
import {payloadHash} from './actions.ts';
import type {RendezvousScope} from './rendezvous.ts';
import type {ChoiceContext} from './meeting-choice.ts';
import {normalizePolicy} from './policy.ts';
import {generateSyntheticPlayerProfile} from '../living-population.ts';
const scope:RendezvousScope={commitment_id:uuid(),boot_id:uuid(),supplier:{soul_id:7,character_guid:70,generation:1},
 recipient:{soul_id:8,character_guid:80,generation:1},terms:{kind:'rendezvous',supplier_soul_id:7,recipient_soul_id:8,
 craft_operation_id:uuid(),demand_id:uuid(),item_id:41510,count:1,meeting:{spawn_id:123,map_id:571,phase_mask:1,x:0,y:0,z:0}}};
const context:ChoiceContext={role:'supplier',item_id:41510,count:1,obligation:'produced_undelivered',
 preferences:normalizePolicy(generateSyntheticPlayerProfile(7,'meeting-consumption-test')),own_meeting_history:''};
const result={choice:'meet',reason:'honor_owed_work',model_response_accepted:true,command_authorized:false,native_offer_required:true};
const row={commitment_id:scope.commitment_id,soul_id:7,request_id:uuid(),scope_hash:payloadHash(scope),context_hash:payloadHash(context),
 state:'complete',created_ms:1000,expires_ms:301000,completed_ms:1100,result_json:result,result_hash:payloadHash(result)} as unknown as RowDataPacket;
test('consumption exposes bounded independent intent, not command authority',()=>{
 expect(projectMeetingChoice(row,scope,7,context,2000)).toEqual({soul_id:7,choice:'meet',expires_ms:301000});
 for(const choice of ['decline','defer'] as const){
  const r={...result,choice,reason:choice==='decline'?'prefer_other_work':'uncertain'};
  expect(projectMeetingChoice({...row,result_json:JSON.stringify(r),result_hash:payloadHash(r)},scope,7,context,2000).choice).toBe(choice);
 }
});
test('consumption rejects missing authority, stale intent, changed scope/context and hash corruption',()=>{
 for(const patch of [{state:'pending'},{soul_id:8},{scope_hash:'bad'},{context_hash:'bad'},{result_hash:'bad'},
  {expires_ms:301001},{created_ms:3000},{completed_ms:3000},{request_id:'bad'}])
  expect(()=>projectMeetingChoice({...row,...patch},scope,7,context,2000)).toThrow();
 expect(()=>projectMeetingChoice(row,scope,7,context,296000)).toThrow();
 for(const patch of [{reason:'need_item'},{model_response_accepted:false},{command_authorized:true}]){
  const r={...result,...patch};expect(()=>projectMeetingChoice({...row,result_json:r,result_hash:payloadHash(r)},scope,7,context,2000)).toThrow();
 }
});
