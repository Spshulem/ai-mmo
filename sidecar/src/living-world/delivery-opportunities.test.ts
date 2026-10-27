import {test,expect} from 'bun:test';
import {Hono} from 'hono';
import {createLivingWorldRoute} from '../routes/living-world.ts';
import {createSidecarAuthMiddleware} from '../security.ts';
import {livingWorldConfig} from './config.ts';
test('delivery discovery requires auth, cohort enablement and a boot; errors stay private',async()=>{
 for(const enabled of [false,true]){
  let reads=0;const app=new Hono();app.use('*',createSidecarAuthMiddleware('fixture-token'));
  app.route('/living-world',createLivingWorldRoute(()=>{reads++;throw Error('private connection detail');},
   livingWorldConfig(enabled?{LIVING_WORLD_ENABLED:'1',LIVING_WORLD_NATIVE_EVIDENCE_ENABLED:'1',LIVING_WORLD_COHORT:'7,8'}:{})));
  const path='/living-world/native/delivery-opportunities',headers={authorization:'Bearer fixture-token'};
  expect((await app.request(path)).status).toBe(401);
  expect((await app.request(path,{headers})).status).toBe(enabled?400:404);expect(reads).toBe(0);
  const r=await app.request(path+'?boot_id=00000000-0000-4000-8000-000000000001',{headers});
  expect(r.status).toBe(enabled?503:404);expect(r.headers.get('cache-control')).toBe('no-store');
  expect(await r.text()).not.toContain('private connection');expect(reads).toBe(enabled?1:0);
 }
});
