import {expect,test} from "bun:test";
import {DungeonPreparationReceiptSchema,validateDungeonPreparationTerminal} from "./dungeon-preparation-terminal.ts";
import type {SoulLifeEvent} from "./continuous-life.ts";
const id=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,"0")}`;
const receipt=()=>({lease_id:id(1),run_id:id(2),dispatch_id:id(3),boot_id:id(4),character_guid:101,
  native_generation:22,expires_at_ms:3000,observed_at_ms:2000,queued_at_ms:1500,
  phase:"preparation_ended",reason:"formed_group_or_instance_observed",
  evidence_source:"native_dungeon_preparation",gameplay_completion_observed:false});
const event=()=>({event_id:id(5),soul_id:1,source:{kind:"native",identity:"worldserver.quest",boot_id:id(4)},
  dedupe_key:"fixture",kind:"dungeon.preparation.ended",actor_soul_id:1,actor_generation:7,
  occurred_at_ms:2000,observed_at_ms:2000,audience:"self",authority:"observed",payload_version:1,
  payload:{dungeon_id:6,reason:"formed_group_or_instance_observed",dungeon_preparation_receipt:receipt()}} as SoulLifeEvent);
const scope={leaseId:id(1),runId:id(2),dispatchId:id(3),characterGuid:101,nativeGeneration:22,issuedAtMs:1000,expiresAtMs:3000};
test("preparation receipt proves only its exact finite actor scope, never gameplay",()=>{
  expect(validateDungeonPreparationTerminal(event(),scope).gameplay_completion_observed).toBe(false);
  for(const change of [{leaseId:id(9)},{runId:id(9)},{dispatchId:id(9)},{characterGuid:102},
    {nativeGeneration:23},{issuedAtMs:2100},{expiresAtMs:2000}])
    expect(()=>validateDungeonPreparationTerminal(event(),{...scope,...change})).toThrow();
  for(const change of [{source:{kind:"native",identity:"worldserver.quest",boot_id:id(9)}},
    {actor_soul_id:2},{authority:"intent"},{kind:"dungeon.completed"},{occurred_at_ms:1999}])
    expect(()=>validateDungeonPreparationTerminal({...event(),...change} as SoulLifeEvent,scope)).toThrow();
});
test("terminal phase, reason, native queue and false completion are mandatory",()=>{
  for(const change of [{gameplay_completion_observed:true},{phase:"queued"},{reason:"native_cancelled"},
    {queued_at_ms:0},{queued_at_ms:2001},{private_chat:"not allowed"}])
    expect(DungeonPreparationReceiptSchema.safeParse({...receipt(),...change}).success).toBe(false);
  for(const [phase,reason,queue] of [["denied","native_preparation_admission_denied",0],
    ["cancelled","native_cancelled",1500],["expired","preparation_lease_expired",1500],
    ["failed","native_dungeon_queue_denied",0]] as const){
    const e=event();e.kind="dungeon.preparation.failed";e.payload.reason=reason;
    e.occurred_at_ms=phase==="expired"?3000:2000;
    e.payload.dungeon_preparation_receipt={...receipt(),phase,reason,queued_at_ms:queue,observed_at_ms:e.occurred_at_ms};
    expect(validateDungeonPreparationTerminal(e,scope).phase).toBe(phase);
  }
});
