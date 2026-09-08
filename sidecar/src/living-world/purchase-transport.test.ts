import {expect,test} from 'bun:test';
import {Hono} from 'hono';
import {createLivingWorldRoute} from '../routes/living-world.ts';
import {createSidecarAuthMiddleware} from '../security.ts';
import {livingWorldConfig} from './config.ts';
import {purchasePaths} from './purchase-transport.ts';

const trial='11111111-1111-4111-8111-111111111111';
const other='22222222-2222-4222-8222-222222222222';
const headers={authorization:'Bearer fixture-token','content-type':'application/json'};
test('purchase demand lookup is gated, authenticated, bounded and redacts database failures',async()=>{
  let reads=0;
  for(const enabled of [false,true]){
    const app=new Hono();app.use('*',createSidecarAuthMiddleware('fixture-token'));
    app.route('/living-world',createLivingWorldRoute(()=>{reads++;throw Error('private credentials');},
      {enabled:true,execution:false,cohort:[7],nativeEvidence:true,purchaseTrialId:enabled?trial:undefined}));
    const path='/living-world/native/purchase-demand';
    expect((await app.request(path)).status).toBe(401);
    expect((await app.request(path,{headers})).status).toBe(enabled?400:404);
    expect(reads).toBe(0);
    if(enabled){
      const response=await app.request(path+'?boot_id='+trial+'&item_id=2455',{headers});
      expect(response.status).toBe(503);expect(response.headers.get('cache-control')).toBe('no-store');
      expect(await response.json()).toEqual({error:'native_evidence_unavailable'});
    }
  }
});
test('purchase requires an explicit valid trial and native evidence',()=>{
  expect(livingWorldConfig().purchaseTrialId).toBeUndefined();
  expect(()=>livingWorldConfig({LIVING_WORLD_PURCHASE_TRIAL_ID:trial})).toThrow();
  expect(()=>livingWorldConfig({LIVING_WORLD_PURCHASE_TRIAL_ID:'not-a-uuid'})).toThrow();
  expect(livingWorldConfig({LIVING_WORLD_ENABLED:'1',LIVING_WORLD_COHORT:'7',LIVING_WORLD_NATIVE_EVIDENCE_ENABLED:'1',
    LIVING_WORLD_PURCHASE_TRIAL_ID:trial}).purchaseTrialId).toBe(trial);
});
test('every purchase endpoint is authenticated, gated, body-limited and schema-checked before database access',async()=>{
  let reads=0;
  for(const enabled of [false,true]){
    const app=new Hono();app.use('*',createSidecarAuthMiddleware('fixture-token'));
    app.route('/living-world',createLivingWorldRoute(()=>{reads++;throw Error('private connection details');},
      {enabled:true,execution:false,cohort:[7],nativeEvidence:true,purchaseTrialId:enabled?trial:undefined}));
    for(const action of purchasePaths){
      const path=`/living-world/native/purchase/${action}`;
      expect((await app.request(path,{method:'POST',body:'{}'})).status).toBe(401);
      expect((await app.request(path,{method:'POST',headers,body:'{}'})).status).toBe(enabled?400:404);
      expect((await app.request(path,{method:'POST',headers,body:' '.repeat(20000)})).status).toBe(413);
    }
    expect(reads).toBe(0);
    if(enabled){
      const proposal={commitment_id:other,source_event_id:other,participants:[7],
        terms:{kind:'reagent_purchase',spell_id:2331,item_id:3371,buy_count:1,needed_count:1,max_cost:100,reserve_gold:50},deadline_ms:30000};
      const send=(body:unknown)=>app.request('/living-world/native/purchase/propose',{method:'POST',headers,body:JSON.stringify(body)});
      expect((await send(proposal)).status).toBe(409);expect(reads).toBe(0);
      const response=await send({...proposal,commitment_id:trial});
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({error:'native_evidence_unavailable'});
      expect(reads).toBe(1);
    }
  }
});
