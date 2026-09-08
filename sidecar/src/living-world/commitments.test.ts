import { expect, test } from "bun:test";
import { ProposalSchema, nextCommitmentState } from "./commitments.ts";

test("agreement never implies native execution or completion", () => {
  expect(nextCommitmentState("executing", "progress", true)).toBe("executing");
  expect(()=>nextCommitmentState("accepted", "progress", true)).toThrow();
  expect(nextCommitmentState("proposed", "accept", false)).toBe("proposed");
  expect(nextCommitmentState("proposed", "accept", true)).toBe("accepted");
  expect(() => nextCommitmentState("accepted", "fulfill", true)).toThrow();
  expect(nextCommitmentState("accepted", "start", true)).toBe("executing");
  expect(nextCommitmentState("executing", "fulfill", true)).toBe("fulfilled");
});
test("uncertain execution retains reservation until native resolution", () => {
  expect(nextCommitmentState("executing", "uncertain", true)).toBe("indeterminate");
  for (const action of ["cancel", "expire", "accept", "dispatch", "decline"] as const)
    expect(() => nextCommitmentState("indeterminate", action, true)).toThrow();
  expect(nextCommitmentState("indeterminate", "fail", true)).toBe("failed");
  expect(nextCommitmentState("indeterminate", "fulfill", true)).toBe("fulfilled");
});
test("native dispatch is persisted as uncertainty before any invitation", () => {
  expect(nextCommitmentState("accepted", "dispatch", true)).toBe("indeterminate");
  expect(() => nextCommitmentState("proposed", "dispatch", false)).toThrow();
  expect(() => nextCommitmentState("executing", "dispatch", true)).toThrow();
  // Start is observation-only and requires native shared-group evidence.
  expect(nextCommitmentState("indeterminate", "start", true)).toBe("executing");
});
test("terminal commitments cannot reopen", () => {
  for (const state of ["fulfilled", "failed", "cancelled", "declined", "expired"] as const)
    expect(() => nextCommitmentState(state, "accept", true)).toThrow();
});
test("bounded explicit terms reject ambiguous and duplicated participants", () => {
  const proposal = {commitment_id:"11111111-1111-4111-8111-111111111111", source_event_id:"22222222-2222-4222-8222-222222222222", participants:[7,8], terms:{kind:"quest",quest_id:12}, deadline_ms:3000};
  expect(ProposalSchema.safeParse(proposal).success).toBe(true);
  for (const change of [{participants:[7,7]}, {participants:[7]}, {terms:{kind:"quest"}}, {terms:{kind:"run_command",command:"anything"}}])
    expect(ProposalSchema.safeParse({...proposal,...change}).success).toBe(false);
});
test('training commitments bind one learner and explicit spending limits',()=>{
  const proposal={commitment_id:'11111111-1111-4111-8111-111111111111',source_event_id:'22222222-2222-4222-8222-222222222222',
    participants:[7],terms:{kind:'training',spell_id:2330,skill_id:171,max_cost:100,reserve_gold:50},deadline_ms:30000};
  expect(ProposalSchema.safeParse(proposal).success).toBe(true);
  for(const change of [{participants:[7,8]},{terms:{...proposal.terms,max_cost:-1}},
    {terms:{...proposal.terms,skill_id:999}},{terms:{...proposal.terms,grant_gold:true}}])
    expect(ProposalSchema.safeParse({...proposal,...change}).success).toBe(false);
});
test('reagent purchases bind one buyer, known recipe item and bounded pack terms',()=>{
  const proposal={commitment_id:'11111111-1111-4111-8111-111111111111',source_event_id:'22222222-2222-4222-8222-222222222222',
    participants:[7],terms:{kind:'reagent_purchase',spell_id:2331,item_id:3371,buy_count:1,needed_count:1,max_cost:100,reserve_gold:50},deadline_ms:30000};
  expect(ProposalSchema.safeParse(proposal).success).toBe(true);
  for(const change of [{participants:[7,8]},{terms:{...proposal.terms,buy_count:21}},
    {terms:{...proposal.terms,needed_count:0}},{terms:{...proposal.terms,grant_gold:true}}])
    expect(ProposalSchema.safeParse({...proposal,...change}).success).toBe(false);
});
