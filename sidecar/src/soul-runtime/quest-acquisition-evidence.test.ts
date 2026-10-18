import { expect,test } from "bun:test";
import { questAcquisitionEvidence } from "./quest-acquisition-evidence.ts";
import { readExecutionExperience } from "./execution-experience.ts";
const id="11111111-1111-4111-8111-111111111111";
const binding={leaseId:id,questId:44,issuedAtMs:100,expiresAtMs:300,terminalAtMs:310};
const trace=()=>({lease_id:id,quest_id:44,expires_at_ms:300,observed_at_ms:200,stage:"accept_rejected",
  giver_guid:7,giver_entry:8,distance_milliyards:1234,counts:[1,2,0,1,1,1,1,0]});
test("exact native acquisition diagnostics distinguish admission, execution and actual acceptance",()=>{
  expect(questAcquisitionEvidence(trace(),binding)).toMatchObject({stage:"accept_rejected",accept_calls:1,
    accept_rejections:1,native_status_became_held:false,gameplay_completion_observed:false});
  const idle={...trace(),stage:"admitted_not_executed",observed_at_ms:100,
    giver_guid:0,giver_entry:0,distance_milliyards:-1,counts:[1,0,0,0,0,0,0,0]};
  expect(questAcquisitionEvidence(idle,binding)).toMatchObject({action_entries:0,accept_calls:0});
  expect(questAcquisitionEvidence({...trace(),stage:"accepted",counts:[1,1,0,1,1,1,0,1]},binding))
    .toMatchObject({native_status_became_held:true,gameplay_completion_observed:false});
});
test("mismatched lease, target, expiry, time and malformed counters are not native facts",()=>{
  const changes=[{lease_id:"22222222-2222-4222-8222-222222222222"},{quest_id:45},{expires_at_ms:301},
    {observed_at_ms:99},{observed_at_ms:300},{observed_at_ms:200.5},{stage:"invented"},
    {giver_guid:0},{giver_entry:0},{distance_milliyards:Infinity},{distance_milliyards:-2},
    {counts:[1,2,0,1,1,1,1]},{counts:[2,2,0,1,1,1,1,0]},{counts:[1,2,0,1,1,1,0,0]},
    {counts:[1,2,0,1,1,1,1,1]},{counts:[1,2,0,1,1,1,1,2]},
    {counts:[1,65536,0,1,1,1,1,0]},{private_text:"not evidence"}];
  for(const change of changes)expect(questAcquisitionEvidence({...trace(),...change},binding)).toBeNull();
  for(const value of [null,{},[],"private transcript"])expect(questAcquisitionEvidence(value,binding)).toBeNull();
  expect(questAcquisitionEvidence(trace(),{...binding,terminalAtMs:199})).toBeNull();
  expect(questAcquisitionEvidence(trace(),{...binding,issuedAtMs:NaN})).toBeNull();
});
test("only the correlated native quest outcome exposes the bounded acquisition trace in memory",async()=>{
  const row={lease_id:id,adapter:"quest",target_id:44,state:"failed",boot_id:id,actor_generation:1,
    issued_at_ms:100,expires_at_ms:300,event_id:id,event_kind:"quest.execution.failed",terminal_at_ms:310,
    reason:"lease_expired",acquisition_trace:JSON.stringify(trace())};
  for(const [change,allowed] of [[{},true],[{event_id:null},false],[{state:"expired"},false],
    [{event_kind:"gathering.failed"},false],[{adapter:"gather",event_kind:"gathering.failed"},false],
    [{acquisition_trace:null},false],[{expires_at_ms:301},false]] as Array<[Record<string,unknown>,boolean]>){
    let sql="";const db={execute:async(q:string)=>{sql=q;return [[{...row,...change}],[]]}};
    const result=(await readExecutionExperience(db as never,7)).attempts[0]!;
    expect(sql).toContain("'$.native_acquisition_trace'");
    expect(result.acquisition_diagnostic!=null).toBe(allowed);
    expect(result.quest_lease_evidence?.full_quest_lifecycle_certified??false).toBe(false);
  }
});
