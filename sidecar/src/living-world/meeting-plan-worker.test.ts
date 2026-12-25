import {test,expect} from 'bun:test';
import {createMeetingPlanWorker,type MeetingPlanJob} from './meeting-plan-worker.ts';
import {livingWorldConfig} from './config.ts';
const id='00000000-0000-4000-8000-000000000001';
const scope={commitment_id:id,boot_id:id,supplier:{soul_id:7,character_guid:70,generation:1},recipient:{soul_id:8,character_guid:80,generation:1},
 terms:{kind:'rendezvous' as const,supplier_soul_id:7,recipient_soul_id:8,craft_operation_id:id,demand_id:id,item_id:1,count:1,
  meeting:{spawn_id:1,map_id:0,phase_mask:1,x:0,y:0,z:0}}};
const config=livingWorldConfig({LIVING_WORLD_ENABLED:'1',LIVING_WORLD_NATIVE_EVIDENCE_ENABLED:'1',LIVING_WORLD_COHORT:'7,8'});
const jobs:MeetingPlanJob[]=[7,8].map(soulId=>({scope,soulId,expires_ms:50000}));
test('restart at or after a valid deadline stops without reading plans or invoking models',async()=>{
 for(const deadline of [999,1000]){
  let reads=0,evaluations=0;
  const worker=createMeetingPlanWorker(config,deadline,async()=>{reads++;return jobs;},async()=>{evaluations++;},()=>1000);
  expect(await worker.tick()).toBe('stopped');
  expect(await worker.tick()).toBe('stopped');
  expect(reads).toBe(0);expect(evaluations).toBe(0);
 }
});
test('discovered worker serializes, caps evaluations and preserves independent actor scope',async()=>{
 let release!:()=>void;const pending=new Promise<void>(r=>release=r),calls:number[]=[];
 const w=createMeetingPlanWorker(config,100000,async()=>[...jobs,...jobs],async(s,id)=>{
  calls.push(id);s.supplier.soul_id=99;await pending;
 },()=>1000);
 const run=w.tick();expect(await w.tick()).toBe('busy');release();expect(await run).toBe('waiting');
 expect(calls).toEqual([7,8]);expect(scope.supplier.soul_id).toBe(7);
});
test('expired, duplicate, foreign and malformed plans do not cause inference',async()=>{
 for(const invalid of [{...jobs[0]!,expires_ms:6000},{...jobs[0]!,soulId:9},
  {...jobs[0]!,scope:{...scope,recipient:{...scope.recipient,soul_id:99}}}]){
  let calls=0;const w=createMeetingPlanWorker(config,100000,async()=>[invalid],async()=>{calls++;},()=>1000);
  await w.tick();expect(calls).toBe(0);
 }
 let calls=0;const w=createMeetingPlanWorker(config,100000,async()=>[jobs[0]!,jobs[0]!],async()=>{calls++;},()=>1000);
 await w.tick();expect(calls).toBe(1);
});
test('cancellation and deadline stop the second decision; list errors release busy state',async()=>{
 for(const cancel of [true,false]){
  let now=1000,calls=0;const w=createMeetingPlanWorker(config,100000,async()=>jobs,async()=>{calls++;if(cancel)w.stop();else now=100000;},()=>now);
  expect(await w.tick()).toBe('stopped');expect(calls).toBe(1);
 }
 const w=createMeetingPlanWorker(config,100000,async()=>{throw Error('private failure');},async()=>{},()=>1000);
 expect(await w.tick()).toBe('waiting');expect(await w.tick()).toBe('waiting');
 for(const deadline of [0,NaN,5000000])expect(()=>createMeetingPlanWorker(config,deadline,async()=>[],async()=>{},()=>1000)).toThrow();
});
