import {test,expect} from "bun:test";
import {randomUUID} from "node:crypto";
import {type Proposal} from "./commitments.ts";
import {type QuestEvidence,questTermsHash,validateQuestEvidence} from "./quest-evidence.ts";
const boot=randomUUID(),cohort=new Set([7,8]);
const p:Proposal={commitment_id:randomUUID(),source_event_id:randomUUID(),participants:[7,8],terms:{kind:"quest",quest_id:12},deadline_ms:90000};
function evidence(kind:QuestEvidence["kind"]="proposal"):QuestEvidence{
  return {format:"native-quest-commitment-v1",event_id:p.source_event_id,boot_id:boot,commitment_id:p.commitment_id,terms_hash:questTermsHash(p),expected_version:0,actor_soul_id:7,occurred_at_ms:1000,quest_id:12,kind,
    members:[7,8].map(soul_id=>({soul_id,character_guid:soul_id*10,generation:1,is_bot:true,in_world:true,map:0,instance:0,phase:1,x:0,y:0,z:0,group_id:0,quest_status:"incomplete",decision:"none"}))};
}
const validate=(e:QuestEvidence)=>validateQuestEvidence(e,p,e.kind,7,0,1000,boot,cohort);
test("explicit rendezvous permits remote coordination but never remote fulfillment",()=>{
  const plan:Proposal={...p,terms:{kind:"quest",quest_id:12,rendezvous:"quest_objective"}};
  const e=evidence("start");e.terms_hash=questTermsHash(plan);
  e.members.forEach(m=>{m.group_id=50;m.team=0;});e.members[1]!.x=5000;
  const check=(value:QuestEvidence)=>validateQuestEvidence(value,plan,value.kind,7,0,1000,boot,cohort);
  expect(check(e).kind).toBe("start");
  for(const field of [{team:1 as const},{team:undefined},{map:1},{instance:1},{phase:2}]){
    const wrong=structuredClone(e);Object.assign(wrong.members[1]!,field);expect(()=>check(wrong)).toThrow();
  }
  e.kind="fulfill";e.members.forEach(m=>m.quest_status="complete");expect(()=>check(e)).toThrow();
  e.members[1]!.x=10;expect(check(e).kind).toBe("fulfill");
});
test("exact shared quest native proposal validates",()=>{expect(validate(evidence()).quest_id).toBe(12);});
test("quest progress needs group and native counters without claiming completion",()=>{
  const e=evidence("progress");expect(()=>validate(e)).toThrow();
  e.members.forEach(m=>{m.group_id=50;m.objective_counts=[{entry:123,count:0}];});
  expect(validate(e).kind).toBe("progress");
  e.members[0]!.objective_counts![0]!.count=2;expect(validate(e).members[1]!.quest_status).toBe("incomplete");
  e.members[1]!.objective_counts=undefined;expect(()=>validate(e)).toThrow();
});
test("stale, mismatched and cross-audience evidence fail",()=>{
  for(const change of [{boot_id:randomUUID()},{terms_hash:"0".repeat(64)},{expected_version:1},{actor_soul_id:8},{occurred_at_ms:40000},{quest_id:13}])expect(()=>validate({...evidence(),...change})).toThrow();
  for(const change of [{phase:2},{map:1},{instance:1},{x:61},{soul_id:99},{quest_status:"absent" as const},{character_guid:70}]){
    const e=evidence();Object.assign(e.members[1]!,change);expect(()=>validate(e)).toThrow();
  }
});
test("consent and group presence are distinct evidence",()=>{
  const e=evidence("accept");expect(()=>validate(e)).toThrow();e.members[0]!.decision="accept";expect(validate(e).kind).toBe("accept");
  const start=evidence("start");expect(()=>validate(start)).toThrow();start.members.forEach(m=>m.group_id=50);expect(validate(start).kind).toBe("start");
});
test("explicit cancellation does not require continued proximity",()=>{
  const e=evidence("cancel");e.members[0]!.decision="cancel";e.members[1]!.map=1;
  expect(validate(e).kind).toBe("cancel");
});
test("pre-dispatch requires fresh nearby ungrouped actors with shared work",()=>{
  expect(validate(evidence("dispatch")).kind).toBe("dispatch");
  for(const change of [{group_id:50},{quest_status:"complete" as const},{x:61},{map:1}]){
    const e=evidence("dispatch");Object.assign(e.members[1]!,change);expect(()=>validate(e)).toThrow();
  }
});
test("both native quest completions required; wording cannot substitute",()=>{
  const e=evidence("fulfill");e.members.forEach(m=>m.group_id=50);
  expect(()=>validate(e)).toThrow();e.members[0]!.quest_status="rewarded";expect(()=>validate(e)).toThrow();
  e.members[1]!.quest_status="complete";expect(validate(e).kind).toBe("fulfill");
  expect(()=>validate({...e,text:"we finished!"} as QuestEvidence)).toThrow();
  expect(()=>validate(evidence("fail"))).toThrow();
});
test("overdue failure requires released actors, no invitation, and exact native resolution",()=>{
  const e=evidence("fail");e.occurred_at_ms=100000;
  e.resolution={reason:"overdue_unfocused_group_released",original_group_id:50,focus_never_dispatched:true};
  e.members.forEach(m=>m.pending_group_invite=false);
  const check=(value:unknown)=>validateQuestEvidence(value,p,"fail",7,0,100000,boot,cohort);
  expect(check(e).kind).toBe("fail");
  expect(()=>check({...e,resolution:undefined})).toThrow();
  for(const change of [{group_id:50},{pending_group_invite:true},{pending_group_invite:undefined}]){
    const modified=structuredClone(e);Object.assign(modified.members[0]!,change);expect(()=>check(modified)).toThrow();
  }
  expect(()=>validateQuestEvidence({...e,occurred_at_ms:1000},p,"fail",7,0,1000,boot,cohort)).toThrow();
});
