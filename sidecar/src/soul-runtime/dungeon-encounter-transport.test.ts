import { expect,test } from "bun:test";
import { encounterWireFixture } from "../../scripts/dungeon-encounter-wire-fixture.ts";
import { encodeDungeonEncounter } from "./dungeon-encounter-transport.ts";

test("encounter wire binds each own body to exact target, both phases and canonical all-five generations",()=>{
  const f=encounterWireFixture(),encoded=encodeDungeonEncounter(f,1000000);
  expect(encoded.native_execution_observed).toBe(false);expect(encoded.members.map(m=>m.character_guid)).toEqual([101,102,103,104,105]);
  expect(encoded.members.map(m=>m.soul_id)).toEqual([2,4,3,5,1]);
  for(const member of encoded.members){
    const fields=member.wire.split("|");expect(fields).toHaveLength(15);
    expect(fields.slice(4,14)).toEqual([String(member.character_guid),"6","36","44","55","1","3","644","f130000284000064","1060000"]);
    expect(fields[14]).toBe(encoded.members.map(m=>{
      const b=f.run.bindings.find(b=>b.soul_id===m.soul_id)!;
      return `${m.character_guid}:${b.observation.instance.native_generation}:${b.observation.instance.actor_generation}:${b.observation.instance.native_role==="tank"?2:b.observation.instance.native_role==="healer"?4:8}:${m.lease_id}`;
    }).join(";"));
    expect(member.wire.length).toBeLessThan(2048);
  }
  expect(f.run.bindings.map(b=>b.observation.instance.character_guid)).toEqual([105,101,103,102,104]);
});
test("partial, substituted, uncertain and out-of-scope encounter transport fails closed",()=>{
  for(const fault of ["phase","target","body","native","actor","role","lease","decision","count","expiry","native_success","execution","dispatch","extra"]){
    const f:any=encounterWireFixture(),b=f.run.bindings[2];
    if(fault==="phase")b.observation.target.phase_mask=1;
    if(fault==="target")b.observation.target.guid="f130000284000065";
    if(fault==="body")b.observation.instance.character_guid=101;
    if(fault==="native")b.observation.instance.native_generation=9007199254740992;
    if(fault==="actor")b.observation.instance.actor_generation=9007199254740992;
    if(fault==="role")b.observation.instance.native_role="tank";
    if(fault==="lease")b.lease_id=f.run.bindings[1].lease_id;
    if(fault==="decision")b.decision_id=f.run.bindings[1].decision_id;
    if(fault==="count")f.run.bindings.pop();
    if(fault==="expiry")f.run.expires_at_ms=1120001;
    if(fault==="native_success")f.native_execution_observed=true;
    if(fault==="execution")f.run.execution_available=true;
    if(fault==="dispatch")f.dispatch_id="preparation";
    if(fault==="extra")f.consent=true;
    expect(()=>encodeDungeonEncounter(f,1000000)).toThrow();
  }
  for(const now of [0,-1,1.5,NaN,Infinity,1060000,1060001])expect(()=>encodeDungeonEncounter(encounterWireFixture(),now)).toThrow();
});
