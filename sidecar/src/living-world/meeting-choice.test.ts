import {test,expect} from 'bun:test';
import {evaluateMeetingChoice,MeetingChoice,type ChoiceContext} from './meeting-choice.ts';
const context:ChoiceContext={role:'supplier',item_id:41510,count:1,obligation:'produced_undelivered',
 preferences:{version:'living-policy-v1',helpfulness:0.7,sociability:0.4,competitiveness:0.2,
 preferredContent:[],preferredRoles:[],patienceMinutes:15,preparation:'self_directed',disclosure:'AI-controlled synthetic player'},own_meeting_history:''};
test('own choice requires post-inference grounding and never grants native authority',async()=>{
 let checked=0;
 for(const choice of ['meet','decline','defer'] as const){
  const result=await evaluateMeetingChoice(context,async(system,user)=>{
   expect(system).toContain('never for their partner');expect(JSON.parse(user).role).toBe('supplier');
   expect(system).toContain('supplier meet/honor_owed_work');
   expect(system).toContain('recipient meet/need_item');
   return {choice,reason:choice==='meet'?'honor_owed_work':choice==='decline'?'prefer_other_work':'uncertain'};
  },async()=>{checked++;});
  expect(result.choice).toBe(choice);expect(result.command_authorized).toBe(false);expect(result.native_offer_required).toBe(true);
 }
 expect(checked).toBe(3);
});
test('stale context, failed inference, budget denial and malformed output defer',async()=>{
 for(const infer of [async()=>{throw Error('budget unavailable');},async()=>null,
  async()=>({choice:'meet',reason:'honor_owed_work',command_authorized:true})]){
  expect((await evaluateMeetingChoice(context,infer,async()=>{})).choice).toBe('defer');
 }
 let revalidated=false;
 const result=await evaluateMeetingChoice(context,async()=>({choice:'meet',reason:'honor_owed_work'}),async()=>{revalidated=true;throw Error('actor changed');});
 expect(revalidated).toBe(true);
 expect(result).toMatchObject({choice:'defer',model_response_accepted:false,command_authorized:false});
 expect(MeetingChoice.safeParse({choice:'meet',reason:'invented reason'}).success).toBe(false);
});
test('a participant cannot borrow the other role to justify agreement',async()=>{
 const result=await evaluateMeetingChoice(context,async()=>({choice:'meet',reason:'need_item'}),async()=>{});
 expect(result.choice).toBe('defer');
 const recipient=await evaluateMeetingChoice({...context,role:'recipient'},async()=>({choice:'meet',reason:'need_item'}),async()=>{});
 expect(recipient.choice).toBe('meet');
});
