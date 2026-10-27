import {expect,test} from "bun:test";
import {lootWireFixture} from "../../scripts/dungeon-loot-wire-fixture.ts";
import {encodeDungeonLoot} from "./dungeon-loot-transport.ts";
test("canonical independent one-slot native wire binds exact original defeat, epochs and sorted five bodies",()=>{
  const l=lootWireFixture(),encoded=encodeDungeonLoot(l,2000),f=encoded.wire.split("|");
  expect(f).toHaveLength(26);expect(encoded.native_execution_observed).toBe(false);
  expect(f.slice(7)).toEqual(["101","36","44","55","1","3","644","118","2","0","3","22","0",
    "f130000284000064","1000","31000","ordinary","own","101;102;103;104;105"]);
  expect(f[1]).not.toBe(f[5]);expect(encoded.wire.length).toBeLessThan(1025);
  const shorter=structuredClone(l);shorter.expires_at_ms=21000;
  expect(encodeDungeonLoot(shorter,2000).wire.split("|")[22]).toBe("21000");
});
test("wire rejects reused combat consent, scope substitution, widened window, precision loss and asserted success",()=>{
  for(const change of [(l:any)=>{l.lease_id=l.offer.defeat_lease_id;},(l:any)=>{l.member_character_guids=[102,103,104,105,106];},
    (l:any)=>{l.member_character_guids=[101,102,103,104,104];},(l:any)=>{l.offer.quantity=256;},
    (l:any)=>{l.offer.slot=16;},(l:any)=>{l.offer.native_generation=Number.MAX_SAFE_INTEGER+1;},
    (l:any)=>{l.offer.target_guid=Number.parseInt(l.offer.target_guid,16);},(l:any)=>{l.expires_at_ms=31001;},
    (l:any)=>{l.offer.boot_id=l.offer.boot_id.toUpperCase().replace("00000000","AAAAAAAA");},
    (l:any)=>{l.native_execution_observed=true;},(l:any)=>{l.offer.custody_observed=true;},(l:any)=>{l.extra="permission";}]){
    const l=lootWireFixture();change(l);expect(()=>encodeDungeonLoot(l,2000)).toThrow();
  }
  for(const now of [999,31000,NaN,Infinity,2000.5])expect(()=>encodeDungeonLoot(lootWireFixture(),now)).toThrow();
});
