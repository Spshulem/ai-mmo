import { expect, test } from "bun:test";
import { validatePvpNativeWitness, pvpScoreContribution, type PvpNativeWitness } from "./pvp-witness.ts";

function fixture() {
  const bootId=crypto.randomUUID();
  const binding={characterGuid:101,snapshot:"7:101:0:15:0:0:1:0:0",instanceId:17,phase:"entered",
    createdAtMs:1000,nowMs:5000,bootId,bootStartedMs:500,actorGeneration:3,actorOnline:true,actorObservedMs:4999};
  const entry:PvpNativeWitness={format:"native-warsong-score-v1",boot_id:bootId,actor_generation:3,native_generation:7,
    character_guid:101,instance_id:17,map_id:489,observed_at_ms:4000,match_elapsed_ms:3000,phase:"entered",
    match_in_progress:true,winner_pvp_team_id:null,damage_done:10,healing_done:0,killing_blows:0,
    evidence_source:"native_battleground_scoreboard"};
  const terminal:PvpNativeWitness={...entry,observed_at_ms:20000,match_elapsed_ms:19000,phase:"completed",
    match_in_progress:false,winner_pvp_team_id:1,damage_done:500,killing_blows:1};
  return {binding,entry,terminal};
}
test("native entry-to-terminal scoreboard yields contribution, not full BG or productive hours",()=>{
  const f=fixture();expect(validatePvpNativeWitness(f.entry,f.binding)).toEqual(f.entry);
  expect(validatePvpNativeWitness(f.terminal,{...f.binding,phase:"completed",nowMs:21000},f.entry)).toEqual(f.terminal);
  expect(pvpScoreContribution(f.entry,f.terminal)).toEqual({damage_done:490,healing_done:0,killing_blows:1,
    combat_participation_observed:true,productive_duration_certified:false,callout_to_action_certified:false});
});
test("wrong body, boot, generation, scope, clock or stale actor fail closed",()=>{
  const f=fixture();
  for(const change of [{characterGuid:102},{instanceId:18},{bootId:crypto.randomUUID()},{actorGeneration:4},
    {actorOnline:false},{nowMs:3000},{nowMs:20001},{actorObservedMs:5001},{bootStartedMs:1001},
    {snapshot:"8:101:0:15:0:0:1:0:0"},{snapshot:"7:101:0:80:0:0:1:0:0"}])
    expect(()=>validatePvpNativeWitness(f.entry,{...f.binding,...change})).toThrow();
});
test("scoreboard admission uses the same bounded bracket as idle ingress",()=>{
  const f=fixture();
  for(const level of [10,15,19])
    expect(validatePvpNativeWitness(f.entry,{...f.binding,snapshot:`7:101:0:${level}:0:0:1:0:0`})).toEqual(f.entry);
  for(const level of [9,20,50,55,59,80])
    expect(()=>validatePvpNativeWitness(f.entry,{...f.binding,snapshot:`7:101:0:${level}:0:0:1:0:0`})).toThrow();
});
test("terminal needs an earlier same-match entry and monotonic counters",()=>{
  const f=fixture(),binding={...f.binding,phase:"completed",nowMs:21000};
  expect(()=>validatePvpNativeWitness(f.terminal,binding)).toThrow();
  for(const change of [{instance_id:18},{boot_id:crypto.randomUUID()},{actor_generation:4},
    {native_generation:8},{observed_at_ms:20000},{match_elapsed_ms:19000},{damage_done:501},
    {phase:"completed",match_in_progress:false,winner_pvp_team_id:1}])
    expect(()=>validatePvpNativeWitness(f.terminal,binding,{...f.entry,...change})).toThrow();
});
test("queue-only, idle score, malformed winner and old terminal cannot manufacture a pass",()=>{
  const f=fixture();
  expect(pvpScoreContribution(f.entry,{...f.terminal,damage_done:10,killing_blows:0}).combat_participation_observed).toBe(false);
  for(const change of [{phase:"queued"},{winner_pvp_team_id:99},{match_in_progress:true},
    {observed_at_ms:3601001}])expect(()=>validatePvpNativeWitness({...f.terminal,...change},
      {...f.binding,phase:"completed",nowMs:3601001,actorObservedMs:3601001},f.entry)).toThrow();
});
