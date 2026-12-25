import {test,expect} from 'bun:test';
import {Hono} from 'hono';
import {validateMeetingSite} from './meeting-site-evidence.ts';
import {createLivingWorldRoute} from '../routes/living-world.ts';
import {createSidecarAuthMiddleware} from '../security.ts';
import {livingWorldConfig} from './config.ts';
const id='00000000-0000-4000-8000-000000000001';
const q={kind:'meeting_site_observation' as const,event_id:id,boot_id:id,supplier:{soul_id:7,character_guid:70,generation:1},
 recipient:{soul_id:8,character_guid:80,generation:1},terms:{craft_operation_id:id,demand_id:id,item_id:41510,count:1},
 site:{first_guid:70,second_guid:80,observed_ms:10000,spawn_id:30,map_id:0,phase_mask:1,x:0,y:-1057.43994140625,z:402.97198486328125,first_distance:20,second_distance:30}};
test('site observations require distinct exact actors, finite world data and freshness',()=>{
 expect(validateMeetingSite(q,10000)).toEqual(q);
 for(const patch of [{first_guid:71},{second_guid:70},{observed_ms:4999},{observed_ms:10001},{first_distance:5001},{x:NaN},{phase_mask:0}])
  expect(()=>validateMeetingSite({...q,site:{...q.site,...patch}},10000)).toThrow();
 expect(()=>validateMeetingSite({...q,recipient:q.supplier},10000)).toThrow();
 expect(()=>validateMeetingSite({...q,command_authorized:true},10000)).toThrow();
});
test('site transport requires authentication and native enablement before database access',async()=>{
 for(const enabled of [false,true]){
  let reads=0;const app=new Hono();app.use('*',createSidecarAuthMiddleware('fixture-token'));
  app.route('/living-world',createLivingWorldRoute(()=>{reads++;throw Error('private database');},livingWorldConfig(enabled?
   {LIVING_WORLD_ENABLED:'1',LIVING_WORLD_NATIVE_EVIDENCE_ENABLED:'1',LIVING_WORLD_COHORT:'7,8'}:{})));
  const path='/living-world/native/meeting-sites',headers={authorization:'Bearer fixture-token','content-type':'application/json'};
  expect((await app.request(path,{method:'POST',body:'{}'})).status).toBe(401);
  expect((await app.request(path,{method:'POST',headers,body:'{}'})).status).toBe(enabled?400:404);
  expect((await app.request(path,{method:'POST',headers,body:' '.repeat(20000)})).status).toBe(413);expect(reads).toBe(0);
  const r=await app.request(path,{method:'POST',headers,body:JSON.stringify(q)});
  expect(r.status).toBe(enabled?503:404);expect(await r.text()).not.toContain('private database');
 }
});
