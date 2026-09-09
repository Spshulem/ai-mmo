import {expect,test} from 'bun:test';
import {Hono} from 'hono';
import {createLivingWorldRoute} from '../routes/living-world.ts';
import {createSidecarAuthMiddleware} from '../security.ts';
import {livingWorldConfig} from './config.ts';
import {purchasePaths} from './purchase-transport.ts';

const trial='11111111-1111-4111-8111-111111111111';
const other='22222222-2222-4222-8222-222222222222';
const headers={authorization:'Bearer fixture-token','content-type':'application/json'};
test('demand lookup excludes undersized demand and unavailable buyer sessions',async()=>{
  let reserved=false,mapped=100,generation=1;
  let tick=150,age=100,available=true;
  const conn={beginTransaction:async()=>{},commit:async()=>{},rollback:async()=>{},release:()=>{},
    execute:async(sql:string)=>{
      if(sql.includes('soul_native_runtime'))return [[{boot_id:trial}]];
      if(sql.includes('FROM soul_item_demand'))return [[{demand_id:other,soul_id:7,item_id:2455,version:1,remaining:2,expires_ms:20000}]];
      if(sql.includes('soul_native_actor_session'))return [[{character_guid:100,generation,boot_id:trial,online:1,observed_ms:10000}]];
      if(sql.includes('soul_playerbot'))return [[{character_guid:mapped}]];
      if(sql.includes('soul_commitment_participant'))return [reserved?[{commitment_id:other}]:[]];
      throw Error('unexpected SQL');
    }};
  const app=new Hono();app.use('*',createSidecarAuthMiddleware('fixture-token'));
  app.route('/living-world',createLivingWorldRoute(()=>({getConnection:async()=>conn}) as never,
    {enabled:true,execution:false,cohort:[7],nativeEvidence:true,purchaseTrialId:trial},()=>new Date(10000),
    async()=>({available,age_ms:age,reagent_runtime:{world_tick_max_ms:tick}})));
  const path='/living-world/native/purchase-demand?boot_id='+trial+'&item_id=2455&buyer_soul_id=7&character_guid=100&generation=1';
  const read=async(extra='')=>{const r=await app.request(path+extra,{headers});expect(r.status).toBe(200);return r.json() as Promise<{buyer_available:boolean;demand:unknown;travel_headroom_available:boolean}>;};
  expect((await read()).buyer_available).toBe(true);
  expect((await read()).travel_headroom_available).toBe(true);
  for(const invalid of [201,-1,NaN]){tick=invalid;expect((await read()).travel_headroom_available).toBe(false);}
  tick=200;expect((await read()).travel_headroom_available).toBe(true);
  age=5001;expect((await read()).travel_headroom_available).toBe(false);age=100;
  available=false;expect((await read()).travel_headroom_available).toBe(false);available=true;
  expect((await read('&output_count=3')).demand).toBeNull();
  reserved=true;expect((await read()).buyer_available).toBe(false);reserved=false;
  mapped=101;expect((await read()).buyer_available).toBe(false);mapped=100;
  generation=2;expect((await read()).buyer_available).toBe(false);
  expect((await app.request(path.replace('&generation=1',''),{headers})).status).toBe(400);
});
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
