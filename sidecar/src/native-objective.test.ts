import {expect,test} from "bun:test";
import {parseNativeObjective} from "./native-objective.ts";
const sample="format=native-objective-v1 captured_ms=1000 quest_id=12829 objective_index=0 target_set=1 target_distance=321.5 moving=0 in_combat=0 strategy_new_rpg=1 strategy_follow=0 stuck_attempts=2 summon_on_group=0 read_ms=1200";
test("native objective reports cached selection, not completion",()=>{
  const result=parseNativeObjective(sample);expect(result.available).toBe(true);
  if(result.available){expect(result.quest_id).toBe(12829);expect(result.target_distance).toBe(321.5);expect(result.age_ms).toBe(200);expect(result.completion_certified).toBe(false);}
});
test("missing, malformed, duplicate, oversized and stale native state fail closed",()=>{
  for(const value of ["Start to do quest 12829",sample+" quest_id=1",sample.replace("moving=0","moving=2"),sample.replace("read_ms=1200","read_ms=9000"),"x".repeat(1025)])
    expect(parseNativeObjective(value).available).toBe(false);
  expect(parseNativeObjective("format=native-objective-v1 unavailable=1")).toEqual({available:false,reason:"not_observed"});
});
test("native clock wrap remains bounded and missing target is unknown",()=>{
  const result=parseNativeObjective(sample.replace("captured_ms=1000","captured_ms=4294967200").replace("read_ms=1200","read_ms=100").replace("target_set=1","target_set=0").replace("target_distance=321.5","target_distance=-1"));
  expect(result.available).toBe(true);if(result.available){expect(result.age_ms).toBe(196);expect(result.target_distance).toBeNull();}
});
test("ownership is native attribution, not inferred from a matching quest",()=>{
  const id="11111111-1111-4111-8111-111111111111";
  for(const field of [undefined,"none",id]){
    const result=parseNativeObjective(sample+(field?` commitment_id=${field}`:""));
    expect(result.available).toBe(true);
    if(result.available){expect(result.ownership_observed).toBe(field!==undefined);expect(result.commitment_id).toBe(field===id?id:null);expect(result.completion_certified).toBe(false);}
  }
  expect(parseNativeObjective(sample+" commitment_id=pretend").available).toBe(false);
  expect(parseNativeObjective(sample.replace("quest_id=12829","quest_id=0")+` commitment_id=${id}`).available).toBe(false);
});
