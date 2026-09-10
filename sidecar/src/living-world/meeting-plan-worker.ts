import type {Pool,RowDataPacket} from 'mysql2/promise';
import type {LivingWorldConfig} from './config.ts';
import {projectMeetingPlan} from './meeting-plan.ts';
import {RendezvousScopeSchema,type RendezvousScope} from './rendezvous.ts';
export type MeetingPlanJob={scope:RendezvousScope;soulId:number;expires_ms:number};
/** Candidate reads are advisory; the evaluator rechecks native identity, demand,
 * plan lifetime, reservations and durable claims before any provider call. */
export async function listMeetingPlanJobs(db:Pool,cohort:ReadonlySet<number>,now=Date.now()):Promise<MeetingPlanJob[]>{
 const [rows]=await db.execute<RowDataPacket[]>(`SELECT p.* FROM soul_meeting_plan p
  WHERE p.active_operation_id IS NOT NULL AND p.expires_ms>?
   AND NOT EXISTS (SELECT 1 FROM soul_commitment c WHERE c.commitment_id=p.commitment_id)
   AND (SELECT COUNT(*) FROM soul_meeting_choice m WHERE m.commitment_id=p.commitment_id)<2
  ORDER BY p.expires_ms,p.commitment_id LIMIT 20`,[now+5000]);
 const jobs:MeetingPlanJob[]=[];
 for(const row of rows){
  let plan;try{plan=projectMeetingPlan(row,now);}catch{continue;}
  if(plan.state!=='current'||![plan.scope.supplier,plan.scope.recipient].every(a=>cohort.has(a.soul_id)))continue;
  const [claimed]=await db.execute<RowDataPacket[]>('SELECT soul_id FROM soul_meeting_choice WHERE commitment_id=?',[plan.scope.commitment_id]);
  for(const actor of [plan.scope.supplier,plan.scope.recipient]){
   if(claimed.some(c=>Number(c.soul_id)===actor.soul_id))continue;
   jobs.push({scope:plan.scope,soulId:actor.soul_id,expires_ms:plan.expires_ms});
   if(jobs.length===2)return jobs;
  }
 }
 return jobs;
}
export function createMeetingPlanWorker(config:LivingWorldConfig,deadline:number,
 list:()=>Promise<MeetingPlanJob[]>,evaluate:(scope:RendezvousScope,soulId:number)=>Promise<unknown>,now=Date.now){
 if(!config.enabled||!config.nativeEvidence||!config.cohort.length||!Number.isSafeInteger(deadline)||
  deadline<=now()||deadline>now()+3600000)throw Error('invalid discovered meeting worker scope or deadline');
 const cohort=new Set(config.cohort);let busy=false,stopped=false;
 return {stop(){stopped=true;},async tick(){
  if(stopped||now()>=deadline)return 'stopped' as const;
  if(busy)return 'busy' as const;busy=true;
  try{
   const jobs=await list(),seen=new Set<string>();
   for(const job of jobs.slice(0,2)){
    if(stopped||now()>=deadline)return 'stopped' as const;
    try{
     const scope=RendezvousScopeSchema.parse(job.scope),key=scope.commitment_id+':'+job.soulId;
     if(seen.has(key)||!Number.isSafeInteger(job.expires_ms)||job.expires_ms<=now()+5000||
      ![scope.supplier,scope.recipient].every(a=>cohort.has(a.soul_id))||
      ![scope.supplier.soul_id,scope.recipient.soul_id].includes(job.soulId))continue;
     seen.add(key);await evaluate(scope,job.soulId);
    }catch{/* Revalidation fails closed; durable claims prevent uncertain rebilling. */}
   }
   return 'waiting' as const;
  }catch{return 'waiting' as const;}finally{busy=false;}
 }};
}
