import {expect,test} from 'bun:test';
import {Hono} from 'hono';
import {createLivingWorldRoute} from '../routes/living-world.ts';
import {createSidecarAuthMiddleware} from '../security.ts';
import {livingWorldConfig} from './config.ts';
import {rendezvousPaths} from './rendezvous-transport.ts';
import type {RendezvousScope} from './rendezvous.ts';
const uuid=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const scope:RendezvousScope={commitment_id:uuid(1),boot_id:uuid(2),supplier:{soul_id:7,character_guid:70,generation:1},
 recipient:{soul_id:8,character_guid:80,generation:2},terms:{kind:'rendezvous',supplier_soul_id:7,recipient_soul_id:8,
 craft_operation_id:uuid(3),demand_id:uuid(4),item_id:2455,count:1,meeting:{spawn_id:20,map_id:0,phase_mask:1,x:0,y:0,z:0}}};
const env={LIVING_WORLD_ENABLED:'1',LIVING_WORLD_NATIVE_EVIDENCE_ENABLED:'1',LIVING_WORLD_COHORT:'7,8',
 LIVING_WORLD_RENDEZVOUS_SCOPE:JSON.stringify(scope)};
const headers={authorization:'Bearer fixture-token','content-type':'application/json'};
test('handoff requires both configured trials and authentication before database access',async()=>{
 for(const enabled of [false,true]){
  let reads=0;const app=new Hono();app.use('*',createSidecarAuthMiddleware('fixture-token'));
  const config=livingWorldConfig({...env,...(enabled?{LIVING_WORLD_MATERIAL_TRADE_TRIAL_ID:uuid(7),
   LIVING_WORLD_MATERIAL_TRADE_CHARACTERS_SCHEMA:'fixture_characters'}:{})});
  app.route('/living-world',createLivingWorldRoute(()=>{reads++;throw Error('must not read');},config));
  const path='/living-world/native/rendezvous/handoff';
  expect((await app.request(path,{method:'POST',body:'{}'})).status).toBe(401);
  expect((await app.request(path,{method:'POST',headers,body:'{}'})).status).toBe(enabled?400:404);
  expect((await app.request(path,{method:'POST',headers,body:' '.repeat(20000)})).status).toBe(413);
  expect(reads).toBe(0);
 }
});
test('compose passes only a disabled-by-default sidecar agreement scope',async()=>{
 for(const file of ['runtime/docker-compose.override.yml','runtime/community-policy.override.yml']){
  const source=await Bun.file(new URL(`../../../${file}`,import.meta.url)).text();
  const section=source.split(/^  (?=[a-z][a-z-]*:)/m).find(s=>s.startsWith('ai-mmo-sidecar:'));
  expect(section).toContain('LIVING_WORLD_RENDEZVOUS_SCOPE: "${LIVING_WORLD_RENDEZVOUS_SCOPE:-}"');
 }
});
test('rendezvous config is opt-in, bounded and does not echo private configuration',()=>{
 expect(livingWorldConfig({}).rendezvousScope).toBeUndefined();
 expect(livingWorldConfig(env).rendezvousScope).toEqual(scope);
 for(const patch of [{LIVING_WORLD_NATIVE_EVIDENCE_ENABLED:'0'},{LIVING_WORLD_COHORT:'7'},
  {LIVING_WORLD_RENDEZVOUS_SCOPE:'private-invalid-json'},{LIVING_WORLD_RENDEZVOUS_SCOPE:' '.repeat(4097)},
  {LIVING_WORLD_RENDEZVOUS_SCOPE:JSON.stringify({...scope,recipient:scope.supplier})}]){
  expect(()=>livingWorldConfig({...env,...patch})).toThrow('invalid rendezvous scope');
 }
});
test('routes enforce auth, disabled gates and bounded contracts before database access',async()=>{
 for(const enabled of [false,true]){
  let reads=0;const app=new Hono();app.use('*',createSidecarAuthMiddleware('fixture-token'));
  app.route('/living-world',createLivingWorldRoute(()=>{reads++;throw Error('private database detail');},
   {...livingWorldConfig(env),rendezvousScope:enabled?livingWorldConfig(env).rendezvousScope:undefined}));
  for(const action of [...rendezvousPaths,'choices']){
   const path=`/living-world/native/rendezvous/${action}`;
   expect((await app.request(path,{method:'POST',body:'{}'})).status).toBe(401);
   expect((await app.request(path,{method:'POST',headers,body:'{}'})).status).toBe(enabled?400:404);
   expect((await app.request(path,{method:'POST',headers,body:' '.repeat(20000)})).status).toBe(413);
  }
  expect(reads).toBe(0);
  expect((await app.request('/living-world/native/rendezvous/settle',{method:'POST',headers,body:'{}'})).status).toBe(404);
  if(!enabled)continue;
  const proposal={commitment_id:scope.commitment_id,source_event_id:uuid(5),participants:[7,8],terms:scope.terms,deadline_ms:30000};
  const send=(action:string,body:unknown)=>app.request(`/living-world/native/rendezvous/${action}`,{method:'POST',headers,body:JSON.stringify(body)});
  expect((await send('choices',{...scope,boot_id:uuid(99)})).status).toBe(409);
  expect((await send('propose',{...proposal,commitment_id:uuid(99)})).status).toBe(409);
  expect((await send('propose',{...proposal,terms:{...scope.terms,count:2}})).status).toBe(409);
  expect((await send('accept',{operation_id:uuid(6),commitment_id:scope.commitment_id,expected_version:1,
   actor_soul_id:7,evidence_id:uuid(5),action:'dispatch'})).status).toBe(409);
  expect(reads).toBe(0);
  const response=await send('propose',proposal);
  expect(response.status).toBe(503);expect(await response.json()).toEqual({error:'native_evidence_unavailable'});
  expect(reads).toBe(1);
  const refusal={kind:'rendezvous_offer',event_id:uuid(7),commitment_id:scope.commitment_id,
   boot_id:scope.boot_id,actor:scope.recipient,peer:scope.supplier,observed_ms:10000,
   decision:'decline',eligible:false,attempted:false,terms:scope.terms,
   position:{map_id:0,phase_mask:1,x:0,y:0,z:0}};
  expect((await send('evidence',refusal)).status).toBe(503);
  expect((await send('decline',{operation_id:uuid(8),commitment_id:scope.commitment_id,expected_version:1,
   actor_soul_id:8,evidence_id:refusal.event_id,action:'decline'})).status).toBe(503);
  expect(reads).toBe(3); // Valid refusal reaches the mandatory durable verifier.
 }
});
