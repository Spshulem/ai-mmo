import {expect,test} from "bun:test";
import {ownedAccountNames,nativePersona,starterProgram} from "./native-cohort.ts";
import {translateProgram} from "../playerbot-strategy.ts";
test("cohort ownership enumerates exact accounts, never a prefix wildcard",()=>{
  expect(ownedAccountNames("testbots",2)).toEqual(["TESTBOTS0","TESTBOTS1"]);
  for(const prefix of ["%","a' OR 1=1","ab","a.*"]) expect(()=>ownedAccountNames(prefix,3)).toThrow();
  expect(ownedAccountNames("testbots",100)).toHaveLength(100);
  expect(ownedAccountNames("testbots",300)[299]).toBe("TESTBOTS299");
  for(const count of [0,301,1.1,NaN]) expect(()=>ownedAccountNames("testbots",count)).toThrow();
});
test("native race class and name replace only unused synthetic character facts",()=>{
  const p=nativePersona({personality:"helpful",race:"Human"},{name:"Testbot",race:2,class:7,gender:1});
  expect(p).toMatchObject({personality:"helpful",race:"Orc",class:"shaman",gender:"F",name:"Testbot"});
  expect(()=>nativePersona({}, {name:"Bad name",race:1,class:1,gender:0})).toThrow();
});
test("zero-model starter stays soul-owned and validates level and profile",()=>{
  for(const level of [1,55,80]) {
    const p=starterProgram(level,70), plan=translateProgram(p,true);
    expect(plan.non_combat_command).toContain("-new rpg");
    expect(p.pb_strategies.disable).toEqual(["new rpg"]);
    expect(p.objective.target_amount).toBeLessThanOrEqual(80);
  }
  expect(()=>starterProgram(81,50)).toThrow();
  expect(()=>starterProgram(1,NaN)).toThrow();
});
