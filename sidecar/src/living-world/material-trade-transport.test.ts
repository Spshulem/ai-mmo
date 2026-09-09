import {expect,test} from 'bun:test';
import {Hono} from 'hono';
import {createLivingWorldRoute} from '../routes/living-world.ts';
import {createSidecarAuthMiddleware} from '../security.ts';
import {livingWorldConfig} from './config.ts';
import {materialTradePaths} from './material-trade-transport.ts';
const trial='11111111-1111-4111-8111-111111111111',other='22222222-2222-4222-8222-222222222222';
const headers={authorization:'Bearer fixture-token','content-type':'application/json'};
const env={LIVING_WORLD_ENABLED:'1',LIVING_WORLD_NATIVE_EVIDENCE_ENABLED:'1',LIVING_WORLD_COHORT:'7,8',
 LIVING_WORLD_MATERIAL_TRADE_TRIAL_ID:trial,LIVING_WORLD_MATERIAL_TRADE_CHARACTERS_SCHEMA:'fixture_characters'};
test('material trade gates reach both services and default to empty',async()=>{
 for(const file of ['runtime/docker-compose.override.yml','runtime/community-policy.override.yml']){
  const source=await Bun.file(new URL(`../../../${file}`,import.meta.url)).text();
  for(const service of ['ac-worldserver','ai-mmo-sidecar']){
   const section=source.split(/^  (?=[a-z][a-z-]*:)/m).find(s=>s.startsWith(`${service}:`));
   for(const suffix of ['TRIAL_ID','CHARACTERS_SCHEMA','SUPPLIER_GUID','RECIPIENT_GUID']){
    const key=`LIVING_WORLD_MATERIAL_TRADE_${suffix}`;
    expect(section).toContain(`${key}: "\${${key}:-}"`);
   }
   if(service==='ac-worldserver')for(const suffix of ['SPELL_ID','ITEM_ID','PRICE_COPPER','SUPPLIER_RESERVE','RECIPIENT_GOLD_RESERVE','DEADLINE_UNIX']){
    const key=`LIVING_WORLD_MATERIAL_TRADE_${suffix}`;
    expect(section).toContain(`${key}: "\${${key}:-}"`);
   }
  }
 }
});
test('trade configuration defaults off and requires a bounded explicit trial and schema',()=>{
 expect(livingWorldConfig({}).materialTradeTrialId).toBeUndefined();
 expect(livingWorldConfig(env).materialTradeTrialId).toBe(trial);
 for(const patch of [{LIVING_WORLD_NATIVE_EVIDENCE_ENABLED:'0'},{LIVING_WORLD_COHORT:'7'},
  {LIVING_WORLD_MATERIAL_TRADE_CHARACTERS_SCHEMA:''},{LIVING_WORLD_MATERIAL_TRADE_CHARACTERS_SCHEMA:'invalid.schema'},
  {LIVING_WORLD_MATERIAL_TRADE_TRIAL_ID:'invalid'}])expect(()=>livingWorldConfig({...env,...patch})).toThrow();
});
test('trade routes require authentication, gates, bounded bodies and exact contracts before DB access',async()=>{
 for(const enabled of [false,true]){
  let reads=0;
  const app=new Hono();app.use('*',createSidecarAuthMiddleware('fixture-token'));
  app.route('/living-world',createLivingWorldRoute(()=>{reads++;throw Error('private database detail');},
   {...livingWorldConfig(env),materialTradeTrialId:enabled?trial:undefined}));
  for(const action of materialTradePaths){
   const path=`/living-world/native/material-trade/${action}`;
   expect((await app.request(path,{method:'POST',body:'{}'})).status).toBe(401);
   expect((await app.request(path,{method:'POST',headers,body:'{}'})).status).toBe(enabled?400:404);
   expect((await app.request(path,{method:'POST',headers,body:' '.repeat(20000)})).status).toBe(413);
  }
  expect(reads).toBe(0);
  if(enabled){
   const proposal={commitment_id:other,source_event_id:other,participants:[7,8],terms:{kind:'material_trade',
    supplier_soul_id:7,recipient_soul_id:8,demand_id:other,demand_version:1,item_id:2589,stack_guid:100,
    count:5,price_copper:20,supplier_reserve:2,recipient_gold_reserve:100},deadline_ms:30000};
   const send=(body:unknown)=>app.request('/living-world/native/material-trade/propose',{method:'POST',headers,body:JSON.stringify(body)});
   expect((await send(proposal)).status).toBe(409);expect(reads).toBe(0);
   const response=await send({...proposal,commitment_id:trial});
   expect(response.status).toBe(503);expect(await response.json()).toEqual({error:'native_evidence_unavailable'});expect(reads).toBe(1);
  }
 }
});
