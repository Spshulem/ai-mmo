import {expect,test} from 'bun:test';
import {Hono} from 'hono';
import {createLivingWorldRoute} from '../routes/living-world.ts';
import {createSidecarAuthMiddleware} from '../security.ts';
import {livingWorldConfig} from './config.ts';
import {productionPaths,productionRejectionDetail} from './production-transport.ts';
import {ProductionRejection} from './native-production-authority.ts';

const trial='11111111-1111-4111-8111-111111111111';
const other='22222222-2222-4222-8222-222222222222';
const headers={authorization:'Bearer fixture-token','content-type':'application/json'};
test('production rejections expose only a stable stage and code',()=>{
  expect(productionRejectionDetail(new ProductionRejection('profession_not_preferred'),'propose')).toEqual({
    error:'native_evidence_conflict',stage:'propose',code:'profession_not_preferred'});
  expect(productionRejectionDetail(new Error('private connection details'),'propose')).toBeUndefined();
});
test('proposal route returns bounded authority diagnostics without private detail',async()=>{
  const app=new Hono();app.use('*',createSidecarAuthMiddleware('fixture-token'));
  app.route('/living-world',createLivingWorldRoute(()=>{throw new ProductionRejection('profession_not_preferred');},
    {enabled:true,execution:false,cohort:[7],nativeEvidence:true,productionTrialId:trial}));
  const proposal={commitment_id:trial,source_event_id:other,participants:[7],
    terms:{kind:'craft_production',spell_id:2331,skill_id:171,demand_id:other,demand_version:1,
      inputs:[{item_id:3371,count:1,reserve:0}],output:{item_id:2455,count:1}},deadline_ms:30000};
  const response=await app.request('/living-world/native/production/propose',{
    method:'POST',headers,body:JSON.stringify(proposal)});
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({error:'native_evidence_conflict',stage:'propose',code:'profession_not_preferred'});
});
test('production requires an explicit valid trial and native evidence',()=>{
  expect(livingWorldConfig({}).productionTrialId).toBeUndefined();
  expect(()=>livingWorldConfig({LIVING_WORLD_PRODUCTION_TRIAL_ID:trial})).toThrow();
  expect(()=>livingWorldConfig({LIVING_WORLD_PRODUCTION_TRIAL_ID:'not-a-uuid'})).toThrow();
  expect(livingWorldConfig({LIVING_WORLD_ENABLED:'1',LIVING_WORLD_COHORT:'7',LIVING_WORLD_NATIVE_EVIDENCE_ENABLED:'1',
    LIVING_WORLD_PRODUCTION_TRIAL_ID:trial}).productionTrialId).toBe(trial);
});
test('every production endpoint is authenticated, gated, body-limited and schema-checked before database access',async()=>{
  let reads=0;
  for(const enabled of [false,true]){
    const app=new Hono();app.use('*',createSidecarAuthMiddleware('fixture-token'));
    app.route('/living-world',createLivingWorldRoute(()=>{reads++;throw Error('private connection details');},
      {enabled:true,execution:false,cohort:[7],nativeEvidence:true,productionTrialId:enabled?trial:undefined}));
    for(const action of productionPaths){
      const path=`/living-world/native/production/${action}`;
      expect((await app.request(path,{method:'POST',body:'{}'})).status).toBe(401);
      expect((await app.request(path,{method:'POST',headers,body:'{}'})).status).toBe(enabled?400:404);
      expect((await app.request(path,{method:'POST',headers,body:' '.repeat(20000)})).status).toBe(413);
    }
    expect(reads).toBe(0);
    if(enabled){
      const proposal={commitment_id:other,source_event_id:other,participants:[7],
        terms:{kind:'craft_production',spell_id:2331,skill_id:171,demand_id:other,demand_version:1,inputs:[{item_id:3371,count:1,reserve:0}],output:{item_id:2455,count:1}},deadline_ms:30000};
      const send=(body:unknown)=>app.request('/living-world/native/production/propose',{method:'POST',headers,body:JSON.stringify(body)});
      expect((await send(proposal)).status).toBe(409);expect(reads).toBe(0);
      const response=await send({...proposal,commitment_id:trial});
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({error:'native_evidence_unavailable'});
      expect(reads).toBe(1);
    }
  }
});
