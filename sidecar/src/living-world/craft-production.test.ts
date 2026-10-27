import {test,expect} from 'bun:test';
import {validateCraftProduction} from './craft-production.ts';
const identity={operation_id:'11111111-1111-4111-8111-111111111111',
  commitment_id:'22222222-2222-4222-8222-222222222222',boot_id:'33333333-3333-4333-8333-333333333333',
  soul_id:7,character_guid:70,generation:2,expected_version:4,spell_id:2331,skill_id:171};
const intent={...identity,issued_ms:1000,expires_ms:20000,demand_id:'44444444-4444-4444-8444-444444444444',
  demand_version:1,inputs:[{item_id:3371,count:1,reserve:2},{item_id:765,count:1,reserve:0}],output:{item_id:2455,count:1}};
const receipt={...identity,format:'native-craft-production-v1',observed_ms:1500,attempted:true,cast_succeeded:true,
  inputs:[{item_id:765,before:1,after:0},{item_id:3371,before:3,after:2}],output:{item_id:2455,before:0,after:1},
  skill_before:25,skill_after:26};
const check=(r:unknown=receipt,i:unknown=intent,now=1600)=>validateCraftProduction(i,r,now);
test('exact native single-cast deltas retain reserves without certifying an earned loop',()=>{
  expect(check()).toMatchObject({acknowledged:true,skill_gain:1,earned_provenance_verified:false,completion_certified:false});
  expect(check({...receipt,skill_after:25})).toMatchObject({acknowledged:true,skill_gain:0});
});
test('reject wrong actor, boot, recipe, generation and dispatch identities',()=>{
  for(const key of Object.keys(identity)){
    const old=identity[key as keyof typeof identity];
    const altered=typeof old==='number'?old+1:'55555555-5555-4555-8555-555555555555';
    expect(check({...receipt,[key]:altered}).acknowledged).toBe(false);
  }
});
test('requires real consumption and exact output, not counts increasing elsewhere',()=>{
  for(const change of [
    {inputs:receipt.inputs.slice(1)}, {inputs:[receipt.inputs[0],receipt.inputs[0]]},
    {inputs:[receipt.inputs[0],{item_id:3371,before:3,after:3}]},
    {inputs:[receipt.inputs[0],{item_id:3371,before:2,after:1}]},
    {output:{item_id:2455,before:0,after:2}}, {output:{item_id:2455,before:1,after:1}},
    {cast_succeeded:false},{attempted:false},{skill_after:24},{skill_after:27},
  ])expect(check({...receipt,...change}).acknowledged).toBe(false);
});
test('bounds freshness and rejects ambiguous recipe inputs',()=>{
  for(const now of [999,20000,7000,NaN])expect(check(receipt,intent,now).acknowledged).toBe(false);
  expect(check({...receipt,observed_ms:1601}).acknowledged).toBe(false);
  expect(check({...receipt,observed_ms:999}).acknowledged).toBe(false);
  expect(check(receipt,{...intent,inputs:[intent.inputs[0],intent.inputs[0]]}).acknowledged).toBe(false);
  expect(check(receipt,{...intent,output:{item_id:3371,count:1}}).acknowledged).toBe(false);
  expect(check(receipt,{...intent,expires_ms:40000}).acknowledged).toBe(false);
});
