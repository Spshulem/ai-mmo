import {test,expect} from "bun:test";
import {randomUUID} from "node:crypto";
import type {PoolConnection} from "mysql2/promise";
import {nativeQuestAuthority,questTermsHash,type QuestEvidence} from "./quest-evidence.ts";
import {type Proposal,nextCommitmentState} from "./commitments.ts";
import {payloadHash} from "./actions.ts";
import {livingWorldConfig} from "./config.ts";
test("resume cannot reopen terminal or unstarted work",()=>{
  expect(nextCommitmentState('executing','resume',true)).toBe('executing');
  expect(nextCommitmentState('indeterminate','resume',true)).toBe('executing');
  for(const state of ['accepted','failed','fulfilled','cancelled','expired'] as const)
    expect(()=>nextCommitmentState(state,'resume',true)).toThrow();
});
test("resumption requires exact opt-in and native focus",()=>{
  expect(livingWorldConfig({}).resumptionTrialId).toBeUndefined();
  expect(()=>livingWorldConfig({LIVING_WORLD_QUEST_RESUME_TRIAL_ID:randomUUID()})).toThrow();
});
test("authority requires a new boot, same group, held reservations and one resume",async()=>{
 const boot=randomUUID(),p:Proposal={commitment_id:randomUUID(),source_event_id:randomUUID(),participants:[7,8],terms:{kind:'quest',quest_id:12},deadline_ms:90000};
 const e:QuestEvidence={format:'native-quest-commitment-v1',event_id:randomUUID(),boot_id:boot,commitment_id:p.commitment_id,terms_hash:questTermsHash(p),expected_version:7,actor_soul_id:7,occurred_at_ms:1000,quest_id:12,kind:'resume',members:[7,8].map(soul_id=>({soul_id,character_guid:soul_id*10,generation:1,is_bot:true,in_world:true,map:0,instance:0,phase:1,x:0,y:0,z:0,group_id:50,quest_status:'incomplete',decision:'none',objective_counts:[{entry:123,count:0}]}))};
 const start:QuestEvidence={...e,event_id:p.source_event_id,boot_id:randomUUID(),kind:'start'};
 let mode='ok';
 const conn={execute:async(sql:string,args:unknown[])=>{
   if(sql.includes('FROM soul_world_event WHERE event_id'))return [[{payload_json:e,payload_hash:payloadHash(e)}]];
   if(sql.includes("='start'")){const s=mode==='same_boot'?{...start,boot_id:boot}:mode==='group'?{...start,members:start.members.map(m=>({...m,group_id:51}))}:start;return [[{payload_json:s,payload_hash:payloadHash(s)}]];}
   if(sql.includes("='resume'"))return [mode==='duplicate'?[{operation_id:randomUUID()}]:[]];
   if(sql.includes('FROM soul_commitment_participant'))return [[7,8].map(soul_id=>({soul_id,accepted:true,reserved_soul_id:mode==='released'?null:soul_id}))];
   if(sql.includes('FROM soul_playerbot'))return [[{character_guid:Number(args[0])*10}]];
   throw Error(sql);
 }} as unknown as PoolConnection;
 const authority=nativeQuestAuthority({resumptionTrialId:p.commitment_id,cohort:new Set([7,8]),clock:()=>1000,bootId:()=>boot,currentActor:async(_,soul)=>({boot_id:boot,character_guid:soul*10,generation:mode==='session'?2:1})});
 const op={operation_id:randomUUID(),commitment_id:p.commitment_id,expected_version:7,actor_soul_id:7,evidence_id:e.event_id,action:'resume' as const};
 await authority(conn,p,op);
 for(mode of ['same_boot','group','duplicate','released','session'])await expect(authority(conn,p,op)).rejects.toThrow();
});
