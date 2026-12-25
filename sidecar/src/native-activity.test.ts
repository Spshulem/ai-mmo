import {expect,test} from "bun:test";
import {parseNativeActivity} from "./native-activity.ts";
const sample=Array.from({length:9},(_,i)=>`gate_${i}=${i===8?"blocked":"unknown"}`).join(" ")+" travel_index=3 detailed_move_index=6 party_index=7";
test("cached gates distinguish blocked from unknown without certifying freshness or action",()=>{
  expect(parseNativeActivity(sample)).toEqual({available:true,source:"native_cached_activity",
    general:"blocked",party:"unknown",travel:"unknown",detailed_move:"unknown",
    freshness:"unknown",command_authorized:false,completion_certified:false});
});
test("malformed, missing, duplicate, oversized and incompatible gates fail closed",()=>{
  for(const wire of ["",sample+" gate_8=allowed",sample.replace("gate_8=blocked","gate_8=true"),
    sample.replace("gate_0=unknown ",""),sample.replace("party_index=7","party_index=8"),
    sample+" extra=1","x".repeat(1025)]) expect(parseNativeActivity(wire).available).toBe(false);
});
