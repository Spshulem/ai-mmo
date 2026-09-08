import {expect,test} from "bun:test";
import {livingWorldConfig} from "./config.ts";
test("cancellation issuance is default-off and requires a native cohort",()=>{
  expect(livingWorldConfig({}).cancellationTrialId).toBeUndefined();
  expect(livingWorldConfig({}).cancellationRelease).toBe(false);
  expect(()=>livingWorldConfig({LIVING_WORLD_QUEST_RELEASE_TRIAL_ENABLED:"1"})).toThrow();
  const id="11111111-1111-4111-8111-111111111111";
  expect(()=>livingWorldConfig({LIVING_WORLD_QUEST_CANCELLATION_TRIAL_ID:id})).toThrow();
  expect(livingWorldConfig({LIVING_WORLD_ENABLED:"1",LIVING_WORLD_COHORT:"7,8",LIVING_WORLD_NATIVE_EVIDENCE_ENABLED:"1",LIVING_WORLD_QUEST_CANCELLATION_TRIAL_ID:id}).cancellationTrialId).toBe(id);
  expect(()=>livingWorldConfig({LIVING_WORLD_ENABLED:"1",LIVING_WORLD_COHORT:"7,8",LIVING_WORLD_NATIVE_EVIDENCE_ENABLED:"1",
    LIVING_WORLD_QUEST_CANCELLATION_TRIAL_ID:id,LIVING_WORLD_QUEST_ABANDON_TRIAL_ID:id})).toThrow();
});
test("abandonment is an exact default-off native trial incompatible with quest focus",()=>{
  expect(livingWorldConfig({}).abandonmentTrialId).toBeUndefined();
  const base={LIVING_WORLD_ENABLED:"1",LIVING_WORLD_COHORT:"7,8",LIVING_WORLD_NATIVE_EVIDENCE_ENABLED:"1",
    LIVING_WORLD_QUEST_ABANDON_TRIAL_ID:"11111111-1111-4111-8111-111111111111"};
  expect(livingWorldConfig(base).abandonmentTrialId).toBe(base.LIVING_WORLD_QUEST_ABANDON_TRIAL_ID);
  expect(()=>livingWorldConfig({...base,LIVING_WORLD_QUEST_EXECUTION_TRIAL_ENABLED:"1"})).toThrow();
  expect(()=>livingWorldConfig({...base,LIVING_WORLD_NATIVE_EVIDENCE_ENABLED:"0"})).toThrow();
  expect(()=>livingWorldConfig({...base,LIVING_WORLD_QUEST_ABANDON_TRIAL_ID:"any"})).toThrow();
});
test("remote rendezvous requires native cohort and explicit focus enablement",()=>{
  expect(livingWorldConfig({}).questRendezvous).toBe(false);
  const base={LIVING_WORLD_ENABLED:"1",LIVING_WORLD_COHORT:"7,8",LIVING_WORLD_NATIVE_EVIDENCE_ENABLED:"1",
    LIVING_WORLD_QUEST_RENDEZVOUS_ENABLED:"1",LIVING_WORLD_QUEST_EXECUTION_TRIAL_ENABLED:"1"};
  expect(livingWorldConfig(base).questRendezvous).toBe(true);
  expect(()=>livingWorldConfig({...base,LIVING_WORLD_QUEST_EXECUTION_TRIAL_ENABLED:"0"})).toThrow();
  expect(()=>livingWorldConfig({...base,LIVING_WORLD_NATIVE_EVIDENCE_ENABLED:"0"})).toThrow();
});
