import {test,expect} from 'bun:test';
import type {PoolConnection} from 'mysql2/promise';
import {assertDiscoveredMeetingChoices} from './meeting-plan-authority.ts';
import {readMeetingChoiceContext} from './meeting-choice.ts';
import {payloadHash} from './actions.ts';
import type {RendezvousScope} from './rendezvous.ts';
const id=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const scope:RendezvousScope={commitment_id:id(1),boot_id:id(2),supplier:{soul_id:7,character_guid:70,generation:1},
 recipient:{soul_id:8,character_guid:80,generation:1},terms:{kind:'rendezvous',supplier_soul_id:7,recipient_soul_id:8,
 craft_operation_id:id(3),demand_id:id(4),item_id:41510,count:1,meeting:{spawn_id:123,map_id:0,phase_mask:1,x:0,y:0,z:0}}};
async function fixture(){
 const plan={commitment_id:scope.commitment_id,craft_operation_id:id(3),active_operation_id:id(3),site_event_id:id(5),
  scope_exact_text:JSON.stringify(scope),scope_hash:payloadHash(scope),created_ms:1000,expires_ms:301000};
 const choices=new Map<number,Record<string,unknown>>();let plans:unknown[]=[plan];const queries:string[]=[];
 const c={execute:async(sql:string,args:unknown[])=>{
  queries.push(sql);
  if(sql.includes('FROM soul_meeting_plan'))return [plans];
  if(sql.includes('FROM soul_meeting_choice'))return [choices.has(Number(args[1]))?[choices.get(Number(args[1]))]:[]];
  if(sql.includes('FROM soul_player_profile')||sql.includes('FROM soul_commitment c'))return [[]];
  throw Error('unexpected query');
 }} as unknown as PoolConnection;
 for(const actor of [scope.supplier,scope.recipient]){
  const context=await readMeetingChoiceContext(c,scope,actor.soul_id,2000);
  const result={choice:'meet',reason:actor.soul_id===7?'honor_owed_work':'need_item',model_response_accepted:true,
   command_authorized:false,native_offer_required:true};
  choices.set(actor.soul_id,{commitment_id:id(1),soul_id:actor.soul_id,request_id:id(actor.soul_id),scope_hash:payloadHash(scope),
   context_hash:payloadHash(context),created_ms:1000,expires_ms:301000,completed_ms:1100,state:'complete',
   result_json:result,result_hash:payloadHash(result)});
 }
 return {c,plan,choices,queries,legacy(){plans=[];}};
}
test('discovered authority requires both independent choices on the supplied connection',async()=>{
 const f=await fixture();await assertDiscoveredMeetingChoices(f.c,scope,2000);
 expect(f.queries.filter(q=>q.includes('FROM soul_meeting_choice'))).toHaveLength(2);
 expect(f.queries.filter(q=>q.includes('FROM soul_meeting_choice')).every(q=>q.endsWith('FOR SHARE'))).toBe(true);
 f.legacy();f.queries.length=0;await assertDiscoveredMeetingChoices(f.c,scope,2000);expect(f.queries).toHaveLength(1);
 await expect(assertDiscoveredMeetingChoices(f.c,scope,2000,true)).rejects.toThrow('meeting plan required');
});
test('expired plans, changed scopes, absent or refused decisions fail closed',async()=>{
 for(const mutation of ['expired','scope','missing','refusal','pending','context']){
  const f=await fixture();const row=f.choices.get(8)!;
  if(mutation==='expired')f.plan.active_operation_id='';
  if(mutation==='scope')f.plan.scope_hash='changed';
  if(mutation==='missing')f.choices.delete(8);
  if(mutation==='pending')row.state='pending';
  if(mutation==='context')row.context_hash='changed';
  if(mutation==='refusal'){
   row.result_json={...(row.result_json as object),choice:'decline',reason:'prefer_other_work'};
   row.result_hash=payloadHash(row.result_json);
  }
  await expect(assertDiscoveredMeetingChoices(f.c,scope,2000)).rejects.toThrow();
 }
 const f=await fixture();await expect(assertDiscoveredMeetingChoices(f.c,scope,296000)).rejects.toThrow();
});
