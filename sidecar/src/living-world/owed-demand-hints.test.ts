import {test,expect} from 'bun:test';
import {Hono} from 'hono';
import type {Pool} from 'mysql2/promise';
import {createLivingWorldRoute} from '../routes/living-world.ts';
import {createSidecarAuthMiddleware} from '../security.ts';
const boot='11111111-1111-4111-8111-111111111111';
test('owed refresh hints are private, boot-bound and observation-only',async()=>{
 let reads=0;let rows:unknown[]=[{soul_id:7,item_id:100,observed_ms:1}];
 const conn={beginTransaction:async()=>{},commit:async()=>{},rollback:async()=>{},release:()=>{},
  execute:async(sql:string,args:unknown[])=>{
   if(sql.includes('soul_native_runtime'))return [[{boot_id:boot}]];
   expect(args).toEqual([7,8]);expect(sql).toContain("r.state='produced'");
   expect(sql).toContain('r.delivery_operation_id IS NULL');expect(sql).toContain('r.delivered_ms IS NULL');
   expect(sql).toContain('LIMIT 50');reads++;return [rows];
  }};
 const app=new Hono();app.use('*',createSidecarAuthMiddleware('fixture-token'));
 app.route('/',createLivingWorldRoute(()=>({getConnection:async()=>conn} as unknown as Pool),
  {enabled:true,execution:false,nativeEvidence:true,cohort:[7,8]}));
 const url='/native/owed-demand-hints?boot_id='+boot,headers={authorization:'Bearer fixture-token'};
 expect((await app.request(url)).status).toBe(401);expect(reads).toBe(0);
 expect((await app.request('/native/owed-demand-hints?boot_id=invalid',{headers})).status).toBe(400);
 expect((await app.request('/native/owed-demand-hints?boot_id=22222222-2222-4222-8222-222222222222',{headers})).status).toBe(409);
 const response=await app.request(url,{headers});expect(response.status).toBe(200);
 expect(response.headers.get('Cache-Control')).toBe('no-store');
 expect(await response.json()).toEqual({boot_id:boot,hints:[{soul_id:7,item_id:100}],observation_only:true,command_authorized:false});
 rows=[{soul_id:9,item_id:100}];expect((await app.request(url,{headers})).status).toBe(409);
 rows=[{soul_id:7,item_id:0}];expect((await app.request(url,{headers})).status).toBe(409);
 rows=Array.from({length:51},()=>({soul_id:7,item_id:100}));expect((await app.request(url,{headers})).status).toBe(409);
});
test('disabled native hints do not access storage',async()=>{
 const app=createLivingWorldRoute(()=>{throw Error('no database');},{enabled:true,execution:false,nativeEvidence:false,cohort:[7]});
 expect((await app.request('/native/owed-demand-hints?boot_id='+boot)).status).toBe(404);
});
