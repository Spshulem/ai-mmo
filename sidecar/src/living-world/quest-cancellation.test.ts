import {expect,test} from "bun:test";
import {validateQuestCancellation} from "./quest-cancellation.ts";
const request={cancellation_id:"11111111-1111-4111-8111-111111111111",commitment_id:"22222222-2222-4222-8222-222222222222",
 boot_id:"33333333-3333-4333-8333-333333333333",expected_version:20,soul_id:7,character_guid:70,generation:2,
 quest_id:12,group_id:50,issued_ms:10000,expires_ms:20000};
const {issued_ms,expires_ms,...identity}=request;
const receipt={...identity,format:"native-quest-cancellation-v1",observed_ms:11000,result:"cancelled",selected_quest_id:0,pending_focus_commands:0};
test("cancellation acknowledgement is not completion or release authority",()=>{
 expect(validateQuestCancellation(request,receipt,12000)).toEqual({acknowledged:true,result:"cancelled",completion_certified:false});
 expect(validateQuestCancellation(request,{...receipt,result:"already_clear"},12000).acknowledged).toBe(true);
});
test("every action, commitment and native session identity must match",()=>{
 for(const key of Object.keys(identity)){
  const value=receipt[key as keyof typeof receipt];
  expect(validateQuestCancellation(request,{...receipt,[key]:typeof value==='number'?value+1:"44444444-4444-4444-8444-444444444444"},12000).acknowledged).toBe(false);
 }
});
test("stale, future and pre-request acknowledgements fail closed",()=>{
 for(const observed_ms of [9999,12001])expect(validateQuestCancellation(request,{...receipt,observed_ms},12000).acknowledged).toBe(false);
 for(const now of [9999,17000,20001,NaN])expect(validateQuestCancellation(request,receipt,now).acknowledged).toBe(false);
 expect(validateQuestCancellation({...request,expires_ms:50000},receipt,12000).acknowledged).toBe(false);
});
test("protected or changed work and queued commands cannot settle cancellation",()=>{
 for(const update of [{result:"different_objective"},{result:"protected"},{result:"group_changed"},{pending_focus_commands:1},{selected_quest_id:12},{selected_quest_id:99}])
  expect(validateQuestCancellation(request,{...receipt,...update},12000).acknowledged).toBe(false);
 expect(validateQuestCancellation(request,"I stopped questing",12000).acknowledged).toBe(false);
 expect(validateQuestCancellation(request,{...receipt,extra:"untrusted"},12000).acknowledged).toBe(false);
});
test("native execution revocation blocks queued tags without inventing a drained queue",()=>{
 const {pending_focus_commands,...ack}=receipt;
 expect(validateQuestCancellation(request,ack,12000).acknowledged).toBe(false);
 expect(validateQuestCancellation(request,{...ack,tagged_focus_revoked:false},12000).acknowledged).toBe(false);
 expect(validateQuestCancellation(request,{...ack,tagged_focus_revoked:true},12000).acknowledged).toBe(true);
 expect(validateQuestCancellation(request,{...ack,tagged_focus_revoked:true,selected_quest_id:12},12000).acknowledged).toBe(false);
});
