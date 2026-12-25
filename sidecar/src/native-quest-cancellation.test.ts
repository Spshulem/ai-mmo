import {expect,test} from "bun:test";
import {parseNativeQuestCancellation} from "./native-quest-cancellation.ts";
import {validateQuestCancellation} from "./living-world/quest-cancellation.ts";
const identity={cancellation_id:"11111111-1111-4111-8111-111111111111",commitment_id:"22222222-2222-4222-8222-222222222222",
  boot_id:"33333333-3333-4333-8333-333333333333",expected_version:29,soul_id:7,character_guid:70,generation:2,quest_id:12,group_id:50};
const wire=Object.entries({format:"native-quest-cancellation-v1",...identity,observed_ms:11000,result:"cancelled",
  tagged_focus_revoked:1,selected_quest_id:0,captured_ms:1000,read_ms:1200}).map(([k,v])=>`${k}=${v}`).join(" ");
test("native receipt carries exact attribution and revocation rather than queue-size guesses",()=>{
  const result=parseNativeQuestCancellation(wire);expect(result.available).toBe(true);
  if(!result.available)return;
  expect(result.age_ms).toBe(200);expect(result.receipt.pending_focus_commands).toBeUndefined();
  expect(result.receipt.tagged_focus_revoked).toBe(true);
  expect(validateQuestCancellation({...identity,issued_ms:10000,expires_ms:20000},result.receipt,12000).acknowledged).toBe(true);
  expect(validateQuestCancellation({...identity,issued_ms:10000,expires_ms:20000},result.receipt,17000).acknowledged).toBe(false);
});
test("fresh snapshots cannot refresh old acknowledgements",()=>{
  const result=parseNativeQuestCancellation(wire.replace("observed_ms=11000","observed_ms=1"));
  expect(result.available).toBe(true);
  if(result.available)expect(validateQuestCancellation({...identity,issued_ms:10000,expires_ms:20000},result.receipt,12000).acknowledged).toBe(false);
});
test("duplicates, malformed flags, unknown fields and stale snapshots fail closed",()=>{
  for(const value of [wire+" soul_id=8",wire+" extra=1",wire.replace("revoked=1","revoked=2"),wire.replace("read_ms=1200","read_ms=9000"),"x".repeat(1025)])
    expect(parseNativeQuestCancellation(value).available).toBe(false);
  expect(parseNativeQuestCancellation("format=native-quest-cancellation-v1 unavailable=1 captured_ms=1 read_ms=2")).toEqual({available:false,reason:"not_observed"});
});
test("native refusal is visible but cannot release reservations",()=>{
  for(const status of ["protected","different_objective","group_changed","capacity","identity_changed","stale"]){
    const result=parseNativeQuestCancellation(wire.replace("result=cancelled",`result=${status}`).replace("revoked=1","revoked=0"));
    expect(result.available).toBe(true);
    if(result.available)expect(validateQuestCancellation({...identity,issued_ms:10000,expires_ms:20000},result.receipt,12000).acknowledged).toBe(false);
  }
});
