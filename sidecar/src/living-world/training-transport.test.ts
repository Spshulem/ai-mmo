import {expect,test} from 'bun:test';
import {Hono} from 'hono';
import {createLivingWorldRoute} from '../routes/living-world.ts';
import {createSidecarAuthMiddleware} from '../security.ts';
import {livingWorldConfig} from './config.ts';
import {trainingPaths} from './training-transport.ts';

const trial='11111111-1111-4111-8111-111111111111';
const other='22222222-2222-4222-8222-222222222222';
const headers={authorization:'Bearer fixture-token','content-type':'application/json'};
test('training requires an explicit valid trial and native evidence',()=>{
  expect(livingWorldConfig().trainingTrialId).toBeUndefined();
  expect(()=>livingWorldConfig({LIVING_WORLD_TRAINING_TRIAL_ID:trial})).toThrow();
  expect(()=>livingWorldConfig({LIVING_WORLD_TRAINING_TRIAL_ID:'not-a-uuid'})).toThrow();
  expect(livingWorldConfig({LIVING_WORLD_ENABLED:'1',LIVING_WORLD_COHORT:'7',LIVING_WORLD_NATIVE_EVIDENCE_ENABLED:'1',
    LIVING_WORLD_TRAINING_TRIAL_ID:trial}).trainingTrialId).toBe(trial);
});
test('every training endpoint is authenticated, gated, body-limited and schema-checked before database access',async()=>{
  let reads=0;
  for(const enabled of [false,true]){
    const app=new Hono();app.use('*',createSidecarAuthMiddleware('fixture-token'));
    app.route('/living-world',createLivingWorldRoute(()=>{reads++;throw Error('private connection details');},
      {enabled:true,execution:false,cohort:[7],nativeEvidence:true,trainingTrialId:enabled?trial:undefined}));
    for(const action of trainingPaths){
      const path=`/living-world/native/training/${action}`;
      expect((await app.request(path,{method:'POST',body:'{}'})).status).toBe(401);
      expect((await app.request(path,{method:'POST',headers,body:'{}'})).status).toBe(enabled?400:404);
      expect((await app.request(path,{method:'POST',headers,body:' '.repeat(20000)})).status).toBe(413);
    }
    expect(reads).toBe(0);
    if(enabled){
      const proposal={commitment_id:other,source_event_id:other,participants:[7],
        terms:{kind:'training',spell_id:2330,skill_id:171,max_cost:100,reserve_gold:50},deadline_ms:30000};
      const send=(body:unknown)=>app.request('/living-world/native/training/propose',{method:'POST',headers,body:JSON.stringify(body)});
      expect((await send(proposal)).status).toBe(409);expect(reads).toBe(0);
      const response=await send({...proposal,commitment_id:trial});
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({error:'native_evidence_unavailable'});
      expect(reads).toBe(1);
    }
  }
});
