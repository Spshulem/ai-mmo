import {expect,test} from 'bun:test';
import {Hono} from 'hono';
import {createLivingWorldRoute} from '../routes/living-world.ts';
import {createSidecarAuthMiddleware} from '../security.ts';

test('native profession planning is authenticated, body-limited and never accepts command fields',async()=>{
  let connections=0;
  const db=()=>({getConnection:async()=>{connections++;throw Error('private database details');}}) as never;
  const app=new Hono();app.use('*',createSidecarAuthMiddleware('fixture-token'));
  app.route('/living-world',createLivingWorldRoute(db,{enabled:true,execution:false,cohort:[7],nativeEvidence:true}));
  const path='/living-world/native/profession-plan';
  expect((await app.request(path,{method:'POST',body:'{}'})).status).toBe(401);
  const headers={authorization:'Bearer fixture-token','content-type':'application/json'};
  expect((await app.request(path,{method:'POST',headers,body:JSON.stringify({command:'cast'})})).status).toBe(400);
  expect((await app.request(path,{method:'POST',headers,body:' '.repeat(20000)})).status).toBe(413);
  expect(connections).toBe(0);
  const body={boot_id:'11111111-1111-4111-8111-111111111111',soul_id:7,character_guid:70,generation:1,expected_version:1,
    snapshot:{observed_ms:10000,skills:[],recipes:[],inventory:[],reserves:[]},demand:[]};
  const response=await app.request(path,{method:'POST',headers,body:JSON.stringify(body)});
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({error:'native_evidence_unavailable'});
  expect(connections).toBe(1);
  const current='/living-world/native/profession-plan-current';
  expect((await app.request(current,{method:'POST',body:'{}'})).status).toBe(401);
  expect((await app.request(current,{method:'POST',headers,body:JSON.stringify(body)})).status).toBe(400);
  expect(connections).toBe(1);
  const {demand,...native}=body;
  const stored=await app.request(current,{method:'POST',headers,body:JSON.stringify(native)});
  expect(stored.status).toBe(503);
  expect(await stored.json()).toEqual({error:'native_evidence_unavailable'});
});
