import { expect, test } from "bun:test";
import { encodeDungeonPreparation } from "./dungeon-native-transport.ts";
import type { DungeonDispatchCommit } from "./dungeon-consent-store.ts";

function fixture(): DungeonDispatchCommit {
  return { dispatch_id: crypto.randomUUID(), boot_id: crypto.randomUUID(), native_execution_observed: false,
    run: { run_constraint: `dungeon_run:${crypto.randomUUID()}`, execution_available: false, team_id: 0,
      bindings: [50,10,30,20,40].map((body,i) => ({ lease_id: crypto.randomUUID(), soul_id: i+1,
        activity_id: crypto.randomUUID(), activity_version: 1, character_guid: body,
        actor_generation: 7+i, native_generation: 50+i, expires_at_ms: 301000,
        native_role: i === 0 ? "tank" : i === 1 ? "healer" : "damage" })) } };
}
test("persisted faction and roles retain exact identities in canonical native-body order", () => {
  const f = fixture(), encoded = encodeDungeonPreparation(f,1000);
  expect(encoded.members.map(m => m.character_guid)).toEqual([10,20,30,40,50]);
  expect(encoded.members.map(m => m.soul_id)).toEqual([2,4,3,5,1]);
  expect(encoded.members.map(m => m.role_mask)).toEqual([4,8,8,8,2]);
  expect(encoded.members[0]!.actor_generation).toBe(8);
  expect(encoded.members[0]!.native_generation).toBe(51);
  expect(encoded.roster_encoding.split(";")).toEqual(encoded.members.map(m =>
    `${m.character_guid}:${m.native_generation}:${m.role_mask}:${m.lease_id}`));
  expect(encoded.run_id).toBe(f.run.run_constraint.slice(12));
  expect(encoded.native_execution_observed).toBe(false);
  expect(encoded.team_id).toBe(0); f.run.team_id=1;
  expect(encodeDungeonPreparation(f,1000).team_id).toBe(1);
  expect(f.run.bindings.map(m => m.character_guid)).toEqual([50,10,30,20,40]);
});
test("partial, substituted, duplicate and falsely executable transports fail closed", () => {
  for (const key of ["lease_id","soul_id","activity_id","character_guid"] as const) {
    const f=fixture(); (f.run.bindings[1] as any)[key]=f.run.bindings[0]![key];
    expect(() => encodeDungeonPreparation(f,1000)).toThrow();
  }
  for (const patch of [{ native_role:"unknown" },{ native_role:"tank" },{ character_guid:4294967296 },
    { native_generation:9007199254740992 },{ native_generation:0 },{ actor_generation:0 },
    { expires_at_ms:301001 },{ role_mask:2 },{ lease_id:"bad" },{ activity_version:0 }]) {
    const f=fixture(); Object.assign(f.run.bindings[2]!,patch);
    expect(() => encodeDungeonPreparation(f,1000)).toThrow();
  }
  for (const mutation of ["count","execution","native_execution","team","run","boot","extra"]) {
    const f:any=fixture();
    if(mutation==="count")f.run.bindings.pop();
    if(mutation==="execution")f.run.execution_available=true;
    if(mutation==="native_execution")f.native_execution_observed=true;
    if(mutation==="team")f.run.team_id=2;
    if(mutation==="run")f.run.run_constraint="dungeon_run:bad";
    if(mutation==="boot")f.boot_id="bad";
    if(mutation==="extra")f.consent=true;
    expect(() => encodeDungeonPreparation(f,1000)).toThrow();
  }
});
test("transport cannot extend, backdate or round a finite native preparation window", () => {
  for (const now of [0,301000,301001,-1,1.5,NaN,Infinity])
    expect(() => encodeDungeonPreparation(fixture(),now)).toThrow();
  const f=fixture(); expect(encodeDungeonPreparation(f,1001).expires_at_ms).toBe(301000);
  f.run.bindings[0]!.expires_at_ms=301000.5;
  expect(() => encodeDungeonPreparation(f,1000)).toThrow();
});
