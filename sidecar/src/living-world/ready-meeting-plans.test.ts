import {test,expect} from 'bun:test';
import type {Pool} from 'mysql2/promise';
import {listReadyMeetingPlans} from './ready-meeting-plans.ts';
import {WorkConflict} from './actions.ts';

const boot='00000000-0000-4000-8000-000000000001';
const ids=['00000000-0000-4000-8000-000000000011','00000000-0000-4000-8000-000000000012',
 '00000000-0000-4000-8000-000000000013'];
const actor=(soul_id:number)=>({soul_id,character_guid:soul_id+100,generation:1});
const scope=(commitment_id:string)=>({commitment_id,boot_id:boot,supplier:actor(7),recipient:actor(8),terms:{kind:'rendezvous' as const,
 supplier_soul_id:7,recipient_soul_id:8,craft_operation_id:'00000000-0000-4000-8000-000000000099',
 demand_id:'00000000-0000-4000-8000-000000000098',item_id:1,count:1,
 meeting:{spawn_id:30,map_id:0,phase_mask:1,x:0,y:0,z:0}}});

test('ready meeting listing is bounded, advisory and revalidates each candidate',async()=>{
 const db={execute:async()=>[[...ids.map(commitment_id=>({commitment_id})),...Array.from({length:18},(_,i)=>({commitment_id:`invalid-${i}`}))]]} as unknown as Pool;
 const seen:string[]=[];
 const read=async(_get:()=>Pool,_cohort:ReadonlySet<number>,raw:unknown)=>{
  const id=(raw as {commitment_id:string}).commitment_id;seen.push(id);
  if(id===ids[1])throw new WorkConflict('concurrently claimed');
  return {operation_id:id,expires_ms:20000,scope:scope(id),choices:[{soul_id:7,choice:'meet' as const,expires_ms:20000},
   {soul_id:8,choice:'meet' as const,expires_ms:20000}],both_chose_meet:true,command_authorized:false as const,native_offer_required:true as const};
 };
 const result=await listReadyMeetingPlans(()=>db,new Set([7,8]),boot,()=>10000,read);
 expect(result.plans.map(p=>p.operation_id)).toEqual([ids[0],ids[2]]);
 expect(result.truncated).toBe(true);
 expect(result.command_authorized).toBe(false);
 expect(result.revalidation_required).toBe(true);
 expect(seen).toEqual(ids);
});

test('ready meeting listing does not disguise an infrastructure failure as an empty realm',async()=>{
 const db={execute:async()=>[[{commitment_id:ids[0]}]]} as unknown as Pool;
 const read=async()=>{throw Error('database offline');};
 await expect(listReadyMeetingPlans(()=>db,new Set([7,8]),boot,()=>10000,read)).rejects.toThrow('database offline');
});

test('ready meeting listing rejects the wrong boot and filters declined intent',async()=>{
 const db={execute:async()=>[[{commitment_id:ids[0]}]]} as unknown as Pool;
 const read=async()=>({operation_id:ids[0],expires_ms:20000,scope:scope(ids[0]),choices:[],both_chose_meet:false,
  command_authorized:false as const,native_offer_required:true as const});
 expect((await listReadyMeetingPlans(()=>db,new Set([7,8]),boot,()=>10000,read)).plans).toEqual([]);
 await expect(listReadyMeetingPlans(()=>db,new Set([7,8]),'wrong',()=>10000,read)).rejects.toThrow();
});
