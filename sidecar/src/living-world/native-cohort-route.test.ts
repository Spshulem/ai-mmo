import {test,expect} from 'bun:test';
import {Hono} from 'hono';
import type {Pool} from 'mysql2/promise';
import {createLivingWorldRoute} from '../routes/living-world.ts';
import {createSidecarAuthMiddleware} from '../security.ts';
const boot='11111111-1111-4111-8111-111111111111';
test('cohort hints are authenticated, boot-bound, bounded and non-authorizing',async()=>{
 let reads=0;
 const connection={beginTransaction:async()=>{},commit:async()=>{},rollback:async()=>{},release:()=>{},
   execute:async(sql:string,args:number[])=>{
     if(sql.includes('soul_native_runtime'))return [[{boot_id:boot}]];
     expect(sql).toContain('LIMIT 50');expect(args).toEqual([7,8]);reads++;
     return [[{soul_id:7,character_guid:70}]];
   }};
 const db={getConnection:async()=>connection} as unknown as Pool;
 const app=new Hono();app.use('*',createSidecarAuthMiddleware('test-cohort-token'));
 app.route('/',createLivingWorldRoute(()=>db,{enabled:true,execution:false,nativeEvidence:true,cohort:[7,8]}));
 const url='/native/cohort?boot_id='+boot,headers={authorization:'Bearer test-cohort-token'};
 expect((await app.request(url)).status).toBe(401);expect(reads).toBe(0);
 expect((await app.request('/native/cohort?boot_id=invalid',{headers})).status).toBe(400);
 expect((await app.request('/native/cohort?boot_id=22222222-2222-4222-8222-222222222222',{headers})).status).toBe(409);expect(reads).toBe(0);
 const result=await app.request(url,{headers});expect(result.status).toBe(200);
 expect(await result.json()).toEqual({boot_id:boot,members:[{soul_id:7,character_guid:70}],observation_only:true,command_authorized:false});
 expect(result.headers.get('Cache-Control')).toBe('no-store');
});
test('disabled native evidence does not read the cohort',async()=>{
 const route=createLivingWorldRoute(()=>{throw Error('must not read');},{enabled:true,execution:false,cohort:[7],nativeEvidence:false});
 expect((await route.request('/native/cohort?boot_id='+boot)).status).toBe(404);
});
