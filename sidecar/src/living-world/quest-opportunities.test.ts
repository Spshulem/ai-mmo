import {expect,test} from "bun:test";
import {randomUUID} from "node:crypto";
import {questOpportunity} from "./quest-opportunities.ts";
const input={opportunity_id:randomUUID(),boot_id:randomUUID(),observed_ms:1000,quest_id:12,
  members:[8,7].map(soul_id=>({soul_id,character_guid:soul_id*10,generation:1,is_bot:true,online:true,in_world:true,map:0,instance:0,phase:1,x:0,y:0,z:0,group_id:0,quest_status:"incomplete",decision:"none"}))};
// Strip a deliberately unrelated fixture field: native contracts stay strict.
const clean={...input,members:input.members.map(({online,...m})=>m)};
test("native opportunity retries keep identity, terms and deadline",()=>{
  const a=questOpportunity(clean),b=questOpportunity({...clean,members:[...clean.members].reverse()});
  expect(a).toEqual(b);expect(a.proposal.commitment_id).toBe(input.opportunity_id);
  expect(a.proposal.participants).toEqual([7,8]);expect(a.proposal.deadline_ms).toBe(901000);
  expect(a.evidence.kind).toBe("proposal");expect(a.evidence.members.every(m=>m.decision==="none")).toBe(true);
});
test("unsupported native fields and human bodies are rejected",()=>{
  expect(()=>questOpportunity(input)).toThrow();
  expect(()=>questOpportunity({...clean,members:clean.members.map(m=>({...m,is_bot:false}))})).toThrow();
});
test("rendezvous is a distinct durable agreement, never inferred from position",()=>{
  const ordinary=questOpportunity(clean),remote=questOpportunity({...clean,rendezvous:"quest_objective"});
  expect(remote.proposal.terms).toEqual({kind:"quest",quest_id:12,rendezvous:"quest_objective"});
  expect(remote.evidence.terms_hash).not.toBe(ordinary.evidence.terms_hash);
});
