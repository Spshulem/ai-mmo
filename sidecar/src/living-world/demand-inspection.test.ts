import {expect,test} from 'bun:test';
import {Hono} from 'hono';
import {inspectDemandRow,readDemandInspection} from './demand-inspection.ts';
import {createInspectorRoute} from '../routes/inspector.ts';
import {createSidecarAuthMiddleware} from '../security.ts';
const row={demand_id:'11111111-1111-4111-8111-111111111111',item_id:118,version:2,remaining:3,
  observed_ms:10000,expires_ms:40000,current_session:1};
test('Inspector distinguishes active, expired, disconnected and satisfied observations',()=>{
  expect(inspectDemandRow(row,11000).state).toBe('active_at_sample');
  expect(inspectDemandRow(row,40000).state).toBe('expired');
  expect(inspectDemandRow({...row,current_session:0},11000).state).toBe('session_unavailable');
  expect(inspectDemandRow({...row,remaining:0},11000).state).toBe('no_shortage_observed');
  for(const change of [{expires_ms:99999},{version:0},{remaining:99},{observed_ms:100000},{current_session:2}])
    expect(()=>inspectDemandRow({...row,...change},11000)).toThrow();
  expect(inspectDemandRow({...row,private_field:'not exposed'},11000)).not.toHaveProperty('private_field');
});
test('inspection bounds the catalog and exposes no command authority',async()=>{
  let parameters:unknown;
  const db={execute:async(_sql:string,args:unknown)=>{parameters=args;return [[row],[]];}} as never;
  const sample=await readDemandInspection(db,7,11000);
  expect(parameters).toEqual([-19000,16000,7]);
  expect(sample).toMatchObject({available:true,command_authorized:false,completion_certified:false});
  await expect(readDemandInspection({execute:async()=>[Array(17).fill(row),[]]} as never,7,11000)).rejects.toThrow();
});
test('demand inspection requires auth, rejects invalid IDs and redacts database failures',async()=>{
  let queries=0;
  const app=new Hono();app.use('*',createSidecarAuthMiddleware('fixture-token'));
  app.route('/inspector',createInspectorRoute(()=>({execute:async()=>{queries++;throw Error('private details');}}) as never));
  const path='/inspector/api/item-demand/7',headers={authorization:'Bearer fixture-token'};
  expect((await app.request(path)).status).toBe(401);
  expect((await app.request('/inspector/api/item-demand/0',{headers})).status).toBe(400);
  expect(queries).toBe(0);
  const response=await app.request(path,{headers});
  expect(response.status).toBe(503);expect(response.headers.get('cache-control')).toBe('no-store');
  expect(await response.json()).toEqual({available:false,reason:'unavailable'});
});
