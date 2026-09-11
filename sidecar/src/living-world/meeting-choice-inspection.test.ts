import {test,expect} from 'bun:test';
import {inspectMeetingChoices} from './meeting-choice-inspection.ts';
import {payloadHash} from './actions.ts';
import {createInspectorRoute} from '../routes/inspector.ts';
import {createSidecarAuthMiddleware} from '../security.ts';
import {Hono} from 'hono';
const decision={choice:'meet',reason:'honor_owed_work',model_response_accepted:true,command_authorized:false,native_offer_required:true};
const complete={state:'complete',created_ms:1000,expires_ms:301000,completed_ms:1100,result_json:decision,result_hash:payloadHash(decision)};
test('meeting inspection distinguishes pending, expired and invalid without exposing private inputs',async()=>{
 const db={execute:async(sql:string,args:number[])=>{
  expect(sql).toContain('LIMIT 3');expect(args).toEqual([7]);
  return [[complete,{...complete,state:'pending',result_json:null,result_hash:null,completed_ms:null},{...complete,result_hash:'bad',context:'private'}],[]];
 }} as never;
 const r=await inspectMeetingChoices(db,7,2000);
 expect(r.records.map(x=>x.state)).toEqual(['complete','pending']);expect(r.rejected_records).toBe(1);
 expect(r.command_authorized).toBe(false);expect(r.delivery_verified).toBe(false);
 expect(JSON.stringify(r)).not.toContain('private');
 expect((await inspectMeetingChoices(db,7,302000)).records.map(x=>x.state)).toEqual(['expired','expired']);
});
test('meeting inspection retains expired legacy one-minute choices as history',async()=>{
 const legacy={...complete,expires_ms:61000};
 const db={execute:async()=>[[legacy],[]]} as never;
 expect((await inspectMeetingChoices(db,7,62000)).records.map(x=>x.state)).toEqual(['expired']);
});
test('meeting inspection requires authentication and reports missing schema as unavailable',async()=>{
 let calls=0;const app=new Hono();app.use('*',createSidecarAuthMiddleware('test-internal-token'));
 app.route('/inspector',createInspectorRoute(()=>({execute:async()=>{calls++;throw Error('private database failure');}}) as never));
 expect((await app.request('/inspector/api/meeting-choices/7')).status).toBe(401);expect(calls).toBe(0);
 const headers={authorization:'Bearer test-internal-token'};
 expect((await app.request('/inspector/api/meeting-choices/0',{headers})).status).toBe(400);
 const response=await app.request('/inspector/api/meeting-choices/7',{headers});
 expect(response.status).toBe(503);expect(response.headers.get('cache-control')).toBe('no-store');
 expect(await response.json()).toEqual({available:false,reason:'unavailable'});
});
