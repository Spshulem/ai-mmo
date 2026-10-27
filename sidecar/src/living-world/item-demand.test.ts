import {expect,test} from 'bun:test';
import {Hono} from 'hono';
import {ItemDemandStore,demandRemaining} from './item-demand.ts';
import {payloadHash} from './actions.ts';
import {createLivingWorldRoute} from '../routes/living-world.ts';
import {createSidecarAuthMiddleware} from '../security.ts';

const observation={event_id:'11111111-1111-4111-8111-111111111111',
  boot_id:'22222222-2222-4222-8222-222222222222',soul_id:7,character_guid:70,
  generation:1,item_id:118,expected_version:0,desired_count:5,owned_count:2,usable:true,observed_ms:10000};
const receipt={demand_id:observation.event_id,version:1,remaining:3,expires_ms:40000,
  command_authorized:false,completion_certified:false};

function fixture(options:{prior?:unknown;row?:unknown;actor?:unknown;count?:number;failInsert?:boolean}={}){
  const writes:string[]=[];let commits=0,rollbacks=0,releases=0;
  const connection={beginTransaction:async()=>{},commit:async()=>{commits++;},rollback:async()=>{rollbacks++;},release:()=>{releases++;},
    execute:async(sql:string)=>{
      if(sql.includes('FROM soul_native_runtime'))return [[{boot_id:observation.boot_id}]];
      if(sql.includes('FROM soul_playerbot'))return [[{character_guid:70}]];
      if(sql.includes('FROM soul_item_demand_event'))return [options.prior?[options.prior]:[]];
      if(sql.includes('FROM soul_native_actor_session'))return [[options.actor??{...observation,online:1}]];
      if(sql.includes('SELECT demand_id'))return [options.row?[options.row]:[]];
      if(sql.includes('COUNT(*)'))return [[{n:options.count??0}]];
      writes.push(sql);
      if(options.failInsert&&sql.startsWith('INSERT INTO soul_item_demand('))throw Error('unique identity collision');
      return [{affectedRows:1}];
    }};
  return {store:new ItemDemandStore({getConnection:async()=>connection} as never,new Set([7]),()=>10000),
    writes,counts:()=>({commits,rollbacks,releases})};
}

test('shortages respect ownership, usability, freshness and safe expiry arithmetic',()=>{
  expect(demandRemaining(observation,10000)).toBe(3);
  expect(demandRemaining({...observation,owned_count:10},10000)).toBe(0);
  expect(demandRemaining({...observation,usable:false},10000)).toBe(0);
  for(const now of [40000,4999,-1,NaN])expect(()=>demandRemaining(observation,now)).toThrow();
  expect(()=>demandRemaining({...observation,observed_ms:Number.MAX_SAFE_INTEGER},Number.MAX_SAFE_INTEGER)).toThrow();
  expect(()=>demandRemaining({...observation,command:'cast'},10000)).toThrow();
});
test('new observations save a receipt without command authority',async()=>{
  const f=fixture();expect(await f.store.observe(observation)).toEqual({...receipt,duplicate:false});
  expect(f.writes).toHaveLength(2);expect(f.writes[0]).not.toContain('ON DUPLICATE');
  expect(f.counts()).toEqual({commits:1,rollbacks:0,releases:1});
});
test('exact retries return immutable receipts without refreshing demand',async()=>{
  const f=fixture({prior:{payload_hash:payloadHash(observation),result_json:JSON.stringify(receipt)}});
  expect(await f.store.observe(observation)).toEqual({...receipt,duplicate:true});expect(f.writes).toHaveLength(0);
});
test('changed retries and corrupt receipts fail closed',async()=>{
  for(const prior of [{payload_hash:'changed',result_json:receipt},
    {payload_hash:payloadHash(observation),result_json:{...receipt,command_authorized:true}}]){
    const f=fixture({prior});await expect(f.store.observe(observation)).rejects.toThrow();
    expect(f.writes).toHaveLength(0);expect(f.counts().rollbacks).toBe(1);
  }
});
test('stale actors, stale revisions, reordered observations and full catalogs reject writes',async()=>{
  for(const options of [{actor:{...observation,online:0}},
    {actor:{...observation,online:1,generation:2}},
    {row:{demand_id:observation.event_id,version:1,observed_ms:10000}},
    {row:{demand_id:observation.event_id,version:0,observed_ms:10001}}, {count:16}]){
    const f=fixture(options);await expect(f.store.observe(observation)).rejects.toThrow();expect(f.writes).toHaveLength(0);
  }
});
test('updates preserve stable demand identity and unique collisions roll back',async()=>{
  const f=fixture({row:{demand_id:observation.boot_id,version:1,observed_ms:9999}});
  expect(await f.store.observe({...observation,expected_version:1})).toEqual({...receipt,demand_id:observation.boot_id,version:2,duplicate:false});
  expect(f.writes[0]).toStartWith('UPDATE');
  const collision=fixture({failInsert:true});await expect(collision.store.observe(observation)).rejects.toThrow();
  expect(collision.counts()).toEqual({commits:0,rollbacks:1,releases:1});expect(collision.writes).toHaveLength(1);
});
test('demand endpoint authenticates, bounds input and redacts failures',async()=>{
  let connections=0;
  const app=new Hono();app.use('*',createSidecarAuthMiddleware('fixture-token'));
  app.route('/living-world',createLivingWorldRoute(()=>({getConnection:async()=>{connections++;throw Error('private details');}}) as never,
    {enabled:true,execution:false,cohort:[7],nativeEvidence:true}));
  const path='/living-world/native/item-demand',headers={authorization:'Bearer fixture-token','content-type':'application/json'};
  expect((await app.request(path,{method:'POST',body:'{}'})).status).toBe(401);
  expect((await app.request(path,{method:'POST',headers,body:'{}'})).status).toBe(400);
  expect((await app.request(path,{method:'POST',headers,body:' '.repeat(20000)})).status).toBe(413);
  expect(connections).toBe(0);
  const response=await app.request(path,{method:'POST',headers,body:JSON.stringify(observation)});
  expect(response.status).toBe(503);expect(await response.json()).toEqual({error:'native_evidence_unavailable'});
  const read='/living-world/souls/7/item-demand/118';
  expect((await app.request(read)).status).toBe(401);
  expect((await app.request('/living-world/souls/8/item-demand/118',{headers})).status).toBe(404);
  expect((await app.request('/living-world/souls/7/item-demand/0',{headers})).status).toBe(400);
  const unavailable=await app.request(read,{headers});
  expect(unavailable.status).toBe(503);expect(unavailable.headers.get('cache-control')).toBe('no-store');
});
