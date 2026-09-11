import {test,expect} from 'bun:test';
import {Hono} from 'hono';
import type {Pool} from 'mysql2/promise';
import {createLivingWorldRoute} from '../routes/living-world.ts';
import {createSidecarAuthMiddleware} from '../security.ts';
import {livingWorldConfig} from './config.ts';
import {rendezvousPaths} from './rendezvous-transport.ts';
import {meetingRendezvousRequest} from './meeting-rendezvous-transport.ts';
const env={LIVING_WORLD_ENABLED:'1',LIVING_WORLD_NATIVE_EVIDENCE_ENABLED:'1',LIVING_WORLD_COHORT:'7,8'};
const headers={authorization:'Bearer fixture-token','content-type':'application/json'};
test('discovered routes are separately opt-in and reject unauthenticated or malformed input before DB access',async()=>{
 for(const enabled of [false,true]){
  let reads=0;const app=new Hono();app.use('*',createSidecarAuthMiddleware('fixture-token'));
  app.route('/living-world',createLivingWorldRoute(()=>{reads++;throw Error('unexpected database read');},
   livingWorldConfig({...env,LIVING_WORLD_MEETING_RENDEZVOUS_ENABLED:enabled?'1':'0'})));
  for(const action of rendezvousPaths){
   const path=`/living-world/native/meeting-rendezvous/${action}`;
   expect((await app.request(path,{method:'POST',body:'{}'})).status).toBe(401);
   expect((await app.request(path,{method:'POST',headers,body:'{}'})).status).toBe(enabled?400:404);
   expect((await app.request(path,{method:'POST',headers,body:' '.repeat(20000)})).status).toBe(413);
  }
  const ready='/living-world/native/meeting-plans/ready?boot_id=invalid';
  expect((await app.request(ready)).status).toBe(401);
  expect((await app.request(ready,{headers})).status).toBe(enabled?400:404);
  expect(reads).toBe(0);
 }
 expect(livingWorldConfig(env).meetingRendezvous).toBe(false);
 expect(livingWorldConfig({...env,LIVING_WORLD_MATERIAL_TRADE_PRICE_COPPER:'100'}).materialTradePriceCopper).toBe(100);
 for(const patch of [{LIVING_WORLD_NATIVE_EVIDENCE_ENABLED:'0'},{LIVING_WORLD_COHORT:'7'},
  {LIVING_WORLD_MEETING_RENDEZVOUS_ENABLED:'invalid'}])
  expect(()=>livingWorldConfig({...env,LIVING_WORLD_MEETING_RENDEZVOUS_ENABLED:'1',...patch})).toThrow();
 for(const value of ['-1','1.5','2147483648','invalid'])
  expect(()=>livingWorldConfig({...env,LIVING_WORLD_MATERIAL_TRADE_PRICE_COPPER:value})).toThrow();
});
test('dynamic requests cannot fall back to a caller scope or missing durable plan',async()=>{
 const id='00000000-0000-4000-8000-000000000001';let reads=0;
 const db={execute:async()=>{reads++;return [[]];}} as unknown as Pool;
 const operation={operation_id:id,commitment_id:id,actor_soul_id:7,expected_version:2,evidence_id:id,action:'dispatch'};
 await expect(meetingRendezvousRequest('dispatch',operation,()=>db,new Set([7,8]),()=>2000)).rejects.toThrow('meeting plan required');
 expect(reads).toBe(1);
 await expect(meetingRendezvousRequest('dispatch',{...operation,scope:{}},()=>db,new Set([7,8]))).rejects.toThrow();
 expect(reads).toBe(1);
});
