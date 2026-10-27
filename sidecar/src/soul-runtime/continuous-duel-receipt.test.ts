import "../test-env.ts";
import { expect, test } from "bun:test";
import { SoulLifeEventSchema } from "./continuous-life.ts";
import { validateDuelTerminal, type DuelExecutionBinding, type DuelNativeReceipt } from "./continuous-duel-receipt.ts";

function fixture() {
  const pairId=crypto.randomUUID(),bootId=crypto.randomUUID(),ids=[crypto.randomUUID(),crypto.randomUUID()];
  const bindings=ids.map((leaseId,i)=>({pairId,bootId,leaseId,peerLeaseId:ids[1-i]!,soulId:i+1,peerSoulId:2-i,
    activityId:crypto.randomUUID(),activityVersion:1,characterGuid:101+i,peerCharacterGuid:102-i,
    actorGeneration:7+i,peerActorGeneration:8-i,nativeGeneration:17+i,peerNativeGeneration:18-i,
    mapId:0,actorPhaseMask:1,peerPhaseMask:1,issuedAtMs:1000,dispatchAuthorizedAtMs:1100,expiresAtMs:121000})) as [DuelExecutionBinding,DuelExecutionBinding];
  const receipts=bindings.map(b=>({pair_id:b.pairId,boot_id:b.bootId,lease_id:b.leaseId,peer_lease_id:b.peerLeaseId,
    character_guid:b.characterGuid,peer_character_guid:b.peerCharacterGuid,native_generation:b.nativeGeneration,
    peer_native_generation:b.peerNativeGeneration,map_id:b.mapId,actor_phase_mask:b.actorPhaseMask,peer_phase_mask:b.peerPhaseMask,
    expires_at_ms:b.expiresAtMs,admitted_at_ms:1200,requested_at_ms:1300,started_at_ms:4500,ended_at_ms:20000,
    phase:'completed',reason:'native_duel_damage_win',end_type:1,winner_character_guid:101,arbiter_guid:'18446744073709551615',
    native_damage_finish:true,evidence_source:'native_duel_lifecycle'})) as [DuelNativeReceipt,DuelNativeReceipt];
  const a=bindings[0],event=SoulLifeEventSchema.parse({event_id:crypto.randomUUID(),soul_id:a.soulId,
    source:{kind:'native',identity:'worldserver.quest',boot_id:a.bootId},dedupe_key:crypto.randomUUID(),kind:'duel.completed',
    actor_soul_id:a.soulId,actor_generation:a.actorGeneration,occurred_at_ms:20000,observed_at_ms:20000,
    authority:'observed',audience:'self',payload_version:1,payload:{execution_lease_id:a.leaseId,
      activity_id:a.activityId,activity_version:a.activityVersion,duel_receipt:receipts[0],peer_duel_receipt:receipts[1]}});
  return{event,bindings,nowMs:21000,receipts};
}

test('a duel completion requires two reciprocal scoped native damage-end receipts',()=>{
  const f=fixture();expect(validateDuelTerminal(f)).toEqual(f.receipts);
  f.event.observed_at_ms=150000;f.nowMs=150000;
  expect(validateDuelTerminal(f)).toEqual(f.receipts); // Authentic pre-expiry completion can be delivered late.
});
test('request, acceptance, forfeit, interrupted duel and one-sided evidence cannot certify completion',()=>{
  for(const change of [{phase:'requested'},{phase:'started'},{native_damage_finish:false},{end_type:0},{end_type:2},
    {reason:'native_duel_forfeit_or_unproven_damage'},{requested_at_ms:0},{started_at_ms:0},{arbiter_guid:'0'},
    {winner_character_guid:999},{ended_at_ms:121000}]){
    const f=fixture();Object.assign(f.receipts[0],change);expect(()=>validateDuelTerminal(f)).toThrow();
  }
  const f=fixture();delete f.event.payload.peer_duel_receipt;expect(()=>validateDuelTerminal(f)).toThrow();
});
test('wrong lease, boot, body, generation, map, phase and timestamps fail closed',()=>{
  for(const change of [{lease_id:crypto.randomUUID()},{peer_lease_id:crypto.randomUUID()},{pair_id:crypto.randomUUID()},
    {boot_id:crypto.randomUUID()},{character_guid:999},{peer_character_guid:999},{native_generation:99},
    {peer_native_generation:99},{map_id:1},{actor_phase_mask:3},{peer_phase_mask:3},{expires_at_ms:122000},
    {admitted_at_ms:1099},{requested_at_ms:1199},{started_at_ms:1299},{ended_at_ms:19999},
    {arbiter_guid:'18446744073709551616'},{arbiter_guid:'01'}]){
    const f=fixture();Object.assign(f.receipts[1],change);expect(()=>validateDuelTerminal(f)).toThrow();
  }
});
test('native proof binds original bilateral leases and the originating self event, not caller scope',()=>{
  for(const change of [{leaseId:crypto.randomUUID()},{pairId:crypto.randomUUID()},{peerSoulId:3},
    {peerActorGeneration:9},{actorPhaseMask:2},{expiresAtMs:122000},{dispatchAuthorizedAtMs:121000},
    {issuedAtMs:1101},{activityVersion:0}]){
    const f=fixture();Object.assign(f.bindings[1],change);expect(()=>validateDuelTerminal(f)).toThrow();
  }
  for(const change of [{kind:'quest.completed'},{actor_generation:99},{actor_soul_id:2},{audience:'public'},
    {observed_at_ms:22000}]){
    const f=fixture();Object.assign(f.event,change);expect(()=>validateDuelTerminal(f)).toThrow();
  }
});
test('reciprocal native expiry receipts establish failure, never a win',()=>{
  const f=fixture();f.event.kind='duel.failed';f.event.occurred_at_ms=f.event.observed_at_ms=f.nowMs=121001;
  for(const r of f.receipts)Object.assign(r,{phase:'failed',reason:'native_duel_lease_expired',ended_at_ms:121001,
    end_type:-1,winner_character_guid:0,native_damage_finish:false});
  expect(validateDuelTerminal(f)).toEqual(f.receipts);
  f.receipts[1].reason='native_duel_interrupted';expect(()=>validateDuelTerminal(f)).toThrow();
});
test('failed receipts cannot report a request after their terminal instant',()=>{
  const f=fixture();f.event.kind='duel.failed';
  for(const r of f.receipts)Object.assign(r,{phase:'failed',reason:'native_duel_request_not_observed',requested_at_ms:21000,
    started_at_ms:0,end_type:-1,winner_character_guid:0,native_damage_finish:false});
  expect(()=>validateDuelTerminal(f)).toThrow();
});
