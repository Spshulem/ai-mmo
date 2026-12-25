import {test,expect} from 'bun:test';
import {Hono} from 'hono';
import {createLivingWorldRoute} from '../routes/living-world.ts';
import {livingWorldConfig} from './config.ts';
import {createSidecarAuthMiddleware} from '../security.ts';
import {MeetingPlanIntentRequest} from './meeting-plan-intent.ts';
test('plan intent transport requires auth and rejects caller-authored scope before database access',async()=>{
 const id='00000000-0000-4000-8000-000000000001';
 expect(()=>MeetingPlanIntentRequest.parse({commitment_id:id,scope:{}})).toThrow();
 for(const enabled of [false,true]){
  let reads=0;const app=new Hono();app.use('*',createSidecarAuthMiddleware('fixture-token'));
  app.route('/living-world',createLivingWorldRoute(()=>{reads++;throw Error('private detail');},livingWorldConfig(enabled?
   {LIVING_WORLD_ENABLED:'1',LIVING_WORLD_NATIVE_EVIDENCE_ENABLED:'1',LIVING_WORLD_COHORT:'7,8'}:{})));
  const path='/living-world/native/meeting-plans/intent',headers={authorization:'Bearer fixture-token','content-type':'application/json'};
  expect((await app.request(path,{method:'POST',body:'{}'})).status).toBe(401);
  expect((await app.request(path,{method:'POST',headers,body:JSON.stringify({commitment_id:id,scope:{}})})).status).toBe(enabled?400:404);
  expect(reads).toBe(0);
  const response=await app.request(path,{method:'POST',headers,body:JSON.stringify({commitment_id:id})});
  expect(response.status).toBe(enabled?503:404);expect(await response.text()).not.toContain('private detail');
 }
});
