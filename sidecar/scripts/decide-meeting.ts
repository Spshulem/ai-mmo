// Explicit private, single-participant evaluation. No manifests or game commands.
import {pool,closePool} from '../src/db.ts';
import {livingWorldConfig} from '../src/living-world/config.ts';
import {MeetingChoice,loadMeetingChoiceContext,assertMeetingChoiceScope} from '../src/living-world/meeting-choice.ts';
import {MeetingChoiceStore} from '../src/living-world/meeting-choice-store.ts';
try{
 const [mode,id,...extra]=process.argv.slice(2),soul=Number(id);
 if(!['--preview','--evaluate'].includes(mode??'')||!Number.isSafeInteger(soul)||soul<=0||extra.length)
  throw Error('usage');
 const config=livingWorldConfig(),scope=config.rendezvousScope;
 if(!config.enabled||!config.nativeEvidence||!scope)throw Error('disabled');
 const cohort=new Set(config.cohort),context=await loadMeetingChoiceContext(pool(),cohort,scope,soul);
 if(mode==='--preview')console.log(JSON.stringify({context,model_called:false,command_authorized:false}));
 else{
  const {completeStructured}=await import('../src/llm.ts');const {env}=await import('../src/env.ts');
  const result=await new MeetingChoiceStore(pool()).evaluate(scope,soul,context,async(system,user)=>{
   const r=await completeStructured({model:env.MODEL_DM,system,user,schema:MeetingChoice,
    schemaName:'meeting_choice',maxTokens:600,signal:AbortSignal.timeout(15000)});
   return r.parsed;
  },()=>assertMeetingChoiceScope(pool(),cohort,scope,soul));
  console.log(JSON.stringify(result));
 }
}catch{
 console.error('Meeting choice unavailable. Use --preview SOUL_ID or --evaluate SOUL_ID with a private current trial scope; check eligibility privately.');
 process.exitCode=1;
}finally{await closePool();}
