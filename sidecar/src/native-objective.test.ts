import {expect,test} from "bun:test";
import {parseNativeObjective} from "./native-objective.ts";
const sample="format=native-objective-v1 captured_ms=1000 quest_id=12829 objective_index=0 target_set=1 target_distance=321.5 moving=0 in_combat=0 strategy_new_rpg=1 strategy_follow=0 stuck_attempts=2 summon_on_group=0 read_ms=1200";
test('meeting observations are atomic, age-scoped and never delivery evidence',()=>{
  const fields=' rendezvous_operation=11111111-1111-4111-8111-111111111111 rendezvous_spawn=30 rendezvous_state=waiting rendezvous_checked_ms=1100 rendezvous_distance=4';
  const parsed=parseNativeObjective(sample+fields);
  expect(parsed.available).toBe(true);
  if(parsed.available)expect(parsed.rendezvous).toMatchObject({state:'waiting',fresh:true,checked_age_ms:100,
    distance:4,command_authorized:false,meeting_verified:false,delivery_verified:false});
  const stale=parseNativeObjective(sample+fields.replace('checked_ms=1100','checked_ms=4294960000'));
  if(stale.available)expect(stale.rendezvous?.fresh).toBe(false);else throw Error('expected stale leg in fresh snapshot');
  const old=parseNativeObjective(sample);if(old.available)expect(old.rendezvous).toBeNull();
  for(const bad of [fields.replace(' rendezvous_spawn=30',''),fields.replace('state=waiting','state=delivered'),
    fields.replace('spawn=30','spawn=0'),fields.replace('distance=4','distance=nan')])
    expect(parseNativeObjective(sample+bad).available).toBe(false);
  const terminal=parseNativeObjective(sample+fields.replace('state=waiting','state=wait_expired').replace('distance=4','distance=-1'));
  expect(terminal.available).toBe(true);
  if(terminal.available){expect(terminal.rendezvous?.distance).toBeNull();expect(terminal.rendezvous?.meeting_verified).toBe(false);}
});
test('travel snapshot remains optional, atomic and distinct from completion',()=>{
  const selection=parseNativeObjective(sample+' reagent_selection=1 reagent_selection_ms=1100');
  if(selection.available){expect(selection.reagent_selection).toEqual({result:'accepted',reason:null,age_ms:100});expect(selection.completion_certified).toBe(false);}
  expect(selection.available).toBe(true);
  expect(parseNativeObjective(sample+' reagent_selection=1').available).toBe(false);
  const old=parseNativeObjective(sample);if(old.available)expect(old.travel).toBeNull();
  const fields=' travel_set=1 travel_forced=1 travel_entry=29909 travel_distance=1000 strategy_travel=0';
  const current=parseNativeObjective(sample+fields);expect(current.available).toBe(true);
  if(current.available){expect(current.travel).toEqual({target_set:true,forced:true,entry:29909,distance:1000,strategy_enabled:false});expect(current.completion_certified).toBe(false);}
  expect(parseNativeObjective(sample+' travel_set=1').available).toBe(false);
  expect(parseNativeObjective(sample+fields.replace('travel_forced=1','travel_forced=2')).available).toBe(false);
});
test('reagent rejection reasons are bounded, consistent and backwards compatible',()=>{
  const selected=sample+' reagent_selection=2 reagent_selection_ms=1100';
  for(const reason of ['actor_ineligible','target_protected','spell_unavailable','unsupported_effect',
    'unsupported_output','duplicate_reagent','no_shortage','vendor_not_found','target_inactive',
    'position_unavailable','cross_map'] as const){
    const result=parseNativeObjective(selected+' reagent_reason='+reason);
    expect(result.available).toBe(true);
    if(result.available){expect(result.reagent_selection?.reason).toBe(reason);expect(result.completion_certified).toBe(false);}
  }
  for(const text of [selected+' reagent_reason=none',selected+' reagent_reason=pretend',
    sample+' reagent_reason=cross_map',sample+' reagent_selection=1 reagent_selection_ms=1100 reagent_reason=cross_map'])
    expect(parseNativeObjective(text).available).toBe(false);
  expect(parseNativeObjective(selected).available).toBe(true);
});
test('activity evidence has atomic fields and does not turn old cache into a live grant',()=>{
  const fields=' reagent_lease=1 world_tick_max_ms=240 activity_all=0 activity_all_ms=1100 activity_travel=1 activity_travel_ms=0 activity_move=1 activity_move_ms=4294960000';
  const result=parseNativeObjective(sample+fields);
  expect(result.available).toBe(true);
  if(result.available){
    expect(result.reagent_runtime?.all).toEqual({state:'blocked',age_ms:100});
    expect(result.reagent_runtime?.travel).toEqual({state:'not_observed',age_ms:null});
    expect(result.reagent_runtime?.detailed_move.state).toBe('stale');
    expect(result.reagent_runtime?.world_tick_max_ms).toBe(240);
    expect(result.reagent_runtime?.command_authorized).toBe(false);
  }
  const wrap=parseNativeObjective(sample+fields.replace('activity_move_ms=4294960000','activity_move_ms=4294967200'));
  if(wrap.available)expect(wrap.reagent_runtime?.detailed_move).toEqual({state:'allowed',age_ms:1296});
  expect(wrap.available).toBe(true);
  expect(parseNativeObjective(sample+' reagent_lease=1').available).toBe(false);
  expect(parseNativeObjective(sample+fields.replace('activity_all=0','activity_all=2')).available).toBe(false);
});
test('rendezvous load evidence uses current tick and p95 while retaining historical max diagnostics',()=>{
  const activity=' reagent_lease=1 world_tick_max_ms=344 activity_all=0 activity_all_ms=1100 activity_travel=0 activity_travel_ms=1100 activity_move=0 activity_move_ms=1100';
  const ready=parseNativeObjective(sample+activity+' world_tick_last_ms=120 world_tick_p95_ms=180');
  expect(ready.available).toBe(true);
  if(ready.available)expect(ready.reagent_runtime?.load_gate).toEqual({last_ms:120,p95_ms:180,ready:true});
  const slow=parseNativeObjective(sample+activity+' world_tick_last_ms=201 world_tick_p95_ms=180');
  if(slow.available)expect(slow.reagent_runtime?.load_gate?.ready).toBe(false);else throw Error('expected valid slow load evidence');
  expect(parseNativeObjective(sample+activity+' world_tick_last_ms=120').available).toBe(false);
});
test('native field names may contain bounded digits without widening token syntax',()=>{
  const activity=' reagent_lease=1 world_tick_max_ms=344 activity_all=0 activity_all_ms=1100 activity_travel=0 activity_travel_ms=1100 activity_move=0 activity_move_ms=1100';
  expect(parseNativeObjective(sample+activity+' world_tick_last_ms=120 world_tick_p95_ms=180').available).toBe(true);
  expect(parseNativeObjective(sample+activity+' 9world_tick_ms=1').available).toBe(false);
  expect(parseNativeObjective(sample+activity+' world-tick-p95-ms=1').available).toBe(false);
});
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
