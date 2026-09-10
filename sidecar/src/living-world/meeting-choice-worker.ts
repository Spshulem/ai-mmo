import type {Pool} from 'mysql2/promise';
import type {LivingWorldConfig} from './config.ts';
import {RendezvousScopeSchema,type RendezvousScope} from './rendezvous.ts';
import {MeetingChoiceStore} from './meeting-choice-store.ts';
import {loadMeetingChoiceContext,assertMeetingChoiceScope,MeetingChoice} from './meeting-choice.ts';
import {createMeetingPlanWorker,listMeetingPlanJobs} from './meeting-plan-worker.ts';

type Evaluation={state:'pending'|'complete'|'expired';command_authorized:false};
/** Bounded scheduler, not opportunity discovery. Durable claims live in the DB. */
export function createMeetingChoiceWorker(config:LivingWorldConfig,deadline:number,
 evaluate:(scope:RendezvousScope,soulId:number)=>Promise<Evaluation>,now=Date.now){
 const scope=RendezvousScopeSchema.parse(config.rendezvousScope);
 if(!config.enabled||!config.nativeEvidence||![scope.supplier.soul_id,scope.recipient.soul_id].every(id=>config.cohort.includes(id))||
  !Number.isSafeInteger(deadline)||deadline<=0||deadline>now()+3600000)throw Error('invalid meeting worker scope or deadline');
 let busy=false,stopped=false;const done=new Set<number>();
 return {stop(){stopped=true;},async tick(){
  if(stopped||now()>=deadline)return 'stopped' as const;
  if(busy)return 'busy' as const;
  busy=true;
  try{
   for(const actor of [scope.supplier,scope.recipient]){
    if(stopped||now()>=deadline)return 'stopped' as const;
    if(done.has(actor.soul_id))continue;
    try{
     const result=await evaluate(structuredClone(scope),actor.soul_id);
     if(result.command_authorized===false&&['pending','complete','expired'].includes(result.state))done.add(actor.soul_id);
    }catch{/* A later tick may recheck eligibility; durable claims prevent rebilling. */}
   }
   return done.size===2?'finished' as const:'waiting' as const;
  }finally{busy=false;}
 }};
}

export function startMeetingChoiceWorker(getDb:()=>Pool,config:LivingWorldConfig,
 source:Record<string,string|undefined>=process.env){
 if((source.LIVING_WORLD_MEETING_CHOICES_ENABLED??'0')==='0')return;
 if(source.LIVING_WORLD_MEETING_CHOICES_ENABLED!=='1')throw Error('invalid meeting worker enable flag');
 const deadline=Number(source.LIVING_WORLD_MEETING_CHOICES_DEADLINE_UNIX)*1000;
 const cohort=new Set(config.cohort);
 const evaluate=async(scope:RendezvousScope,soulId:number)=>{
  const db=getDb(),context=await loadMeetingChoiceContext(db,cohort,scope,soulId);
  return new MeetingChoiceStore(db).evaluate(scope,soulId,context,async(system,user)=>{
   const {completeStructured}=await import('../llm.ts');const {env}=await import('../env.ts');
   const result=await completeStructured({model:env.MODEL_DM,system,user,schema:MeetingChoice,
    schemaName:'meeting_choice',maxTokens:600,signal:AbortSignal.timeout(15000)});
   return result.parsed;
  },async()=>{
   if(Date.now()>=deadline)throw Error('meeting worker deadline');
   await assertMeetingChoiceScope(db,cohort,scope,soulId);
  });
 };
 const mode=source.LIVING_WORLD_MEETING_CHOICES_SOURCE??'configured';
 if(mode!=='configured'&&mode!=='discovered')throw Error('invalid meeting choice source');
 const worker=mode==='discovered'
  ?createMeetingPlanWorker(config,deadline,()=>listMeetingPlanJobs(getDb(),cohort),evaluate)
  :createMeetingChoiceWorker(config,deadline,evaluate);
 const tick=async()=>{
  const state=await worker.tick();
  if(state==='stopped'||state==='finished'){
   clearInterval(timer);console.log('[meeting-choice] worker '+state+'; no native authority');
  }
 };
 const timer=setInterval(()=>void tick(),15000);timer.unref();void tick();
 return ()=>{worker.stop();clearInterval(timer);};
}
