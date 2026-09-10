import {test,expect} from 'bun:test';
import {createMeetingChoiceWorker,startMeetingChoiceWorker} from './meeting-choice-worker.ts';
import {livingWorldConfig} from './config.ts';
import {randomUUID as uuid} from 'node:crypto';
const scope={commitment_id:uuid(),boot_id:uuid(),supplier:{soul_id:7,character_guid:70,generation:1},recipient:{soul_id:8,character_guid:80,generation:1},
 terms:{kind:'rendezvous',supplier_soul_id:7,recipient_soul_id:8,craft_operation_id:uuid(),demand_id:uuid(),item_id:41510,count:1,
 meeting:{spawn_id:123,map_id:571,phase_mask:1,x:0,y:0,z:0}}};
const config=livingWorldConfig({LIVING_WORLD_ENABLED:'1',LIVING_WORLD_NATIVE_EVIDENCE_ENABLED:'1',LIVING_WORLD_COHORT:'7,8',LIVING_WORLD_RENDEZVOUS_SCOPE:JSON.stringify(scope)});
test('expired configured and discovered workers start safely without database activity',async()=>{
 for(const mode of ['configured','discovered']){
  let reads=0;
  const stop=startMeetingChoiceWorker(()=>{reads++;throw Error('must not read');},config,{
   LIVING_WORLD_MEETING_CHOICES_ENABLED:'1',LIVING_WORLD_MEETING_CHOICES_SOURCE:mode,
   LIVING_WORLD_MEETING_CHOICES_DEADLINE_UNIX:String(Math.floor(Date.now()/1000)-1),
  });
  await Promise.resolve();expect(reads).toBe(0);expect(typeof stop).toBe('function');stop?.();
 }
});
test('worker serializes ticks, evaluates each participant independently and stops repeating',async()=>{
 let release!:()=>void;const calls:number[]=[];const pending=new Promise<void>(r=>release=r);
 const worker=createMeetingChoiceWorker(config,100000,async(s,id)=>{calls.push(id);s.supplier.soul_id=99;await pending;return {state:'complete',command_authorized:false};},()=>1000);
 const run=worker.tick();expect(await worker.tick()).toBe('busy');release();expect(await run).toBe('finished');
 expect(calls).toEqual([7,8]);expect(await worker.tick()).toBe('finished');expect(calls).toHaveLength(2);
 expect(config.rendezvousScope?.supplier.soul_id).toBe(7);
});
test('worker handles eligibility errors but does not repeat pending or expired durable claims',async()=>{
 const calls:number[]=[];let first=true;
 const worker=createMeetingChoiceWorker(config,100000,async(_,id)=>{
  calls.push(id);if(first&&id===7){first=false;throw Error('not ready');}
  return {state:id===7?'pending':'expired',command_authorized:false};
 },()=>1000);
 expect(await worker.tick()).toBe('waiting');expect(await worker.tick()).toBe('finished');expect(calls).toEqual([7,8,7]);
});
test('worker deadline or cancellation prevents evaluation of the next participant',async()=>{
 for(const cancel of [false,true]){
  let now=1000;const calls:number[]=[];
  const worker=createMeetingChoiceWorker(config,2000,async(_,id)=>{
   calls.push(id);if(cancel)worker.stop();else now=2000;return {state:'complete',command_authorized:false};
  },()=>now);
  expect(await worker.tick()).toBe('stopped');expect(calls).toEqual([7]);
 }
});
test('disabled worker has no database activity; malformed scope and unbounded deadlines fail closed',()=>{
 expect(startMeetingChoiceWorker(()=>{throw Error('must not read');},livingWorldConfig({}),{})).toBeUndefined();
 for(const deadline of [NaN,0,5000000])expect(()=>createMeetingChoiceWorker(config,deadline,async()=>({state:'complete',command_authorized:false}),()=>1000)).toThrow();
 expect(()=>createMeetingChoiceWorker({...config,nativeEvidence:false},2000,async()=>({state:'complete',command_authorized:false}),()=>1000)).toThrow();
});
