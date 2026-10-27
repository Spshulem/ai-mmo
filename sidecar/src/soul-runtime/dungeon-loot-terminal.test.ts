import {expect,test} from "bun:test";
import {lootWireFixture} from "../../scripts/dungeon-loot-wire-fixture.ts";
import {SoulLifeEventSchema} from "./continuous-life.ts";
import {DungeonLootReceiptSchema,validateDungeonLootTerminal} from "./dungeon-loot-terminal.ts";
export function lootTerminalFixture(){const l=lootWireFixture(),o=l.offer;
  const receipt={lease_id:l.lease_id,boot_id:o.boot_id,encounter_id:o.encounter_id,dispatch_id:o.dispatch_id,
    defeat_lease_id:o.defeat_lease_id,defeat_action_id:o.defeat_action_id,character_guid:o.character_guid,
    native_generation:o.native_generation,actor_generation:o.actor_generation,defeat_observed_at_ms:o.defeat_observed_at_ms,
    expires_at_ms:l.expires_at_ms,observed_at_ms:2500,map_id:o.map_id,instance_id:o.instance_id,group_guid:o.group_guid,
    phase_mask:o.phase_mask,target_phase_mask:o.target_phase_mask,target_entry:o.target_entry,target_guid:o.target_guid,
    loot_method:o.loot_method,slot:o.slot,item_id:o.item_id,quantity:o.quantity,member_character_guids:l.member_character_guids,
    phase:"completed",reason:"native_corpse_inventory_acquisition",item_guid:"4611686018427388003",in_inventory:true,
    custody_observed:true,dungeon_completion_observed:false,evidence_source:"native_corpse_inventory_acquisition"};
  const event=SoulLifeEventSchema.parse({event_id:crypto.randomUUID(),soul_id:l.soul_id,
    source:{kind:"native",identity:"worldserver.quest",boot_id:o.boot_id},dedupe_key:"loot-fixture",kind:"dungeon.loot.completed",
    actor_soul_id:l.soul_id,actor_generation:o.actor_generation,occurred_at_ms:2500,observed_at_ms:32000,
    audience:"self",authority:"observed",payload_version:1,payload:{execution_lease_id:l.lease_id,
      activity_id:l.activity_id,activity_version:l.activity_version,reason:receipt.reason,dungeon_loot_receipt:receipt}});
  return {lease:l,event,receipt};}
test("actual normal storage before deadline remains attributable after late delivery; current inventory is separate",()=>{
  const f=lootTerminalFixture();expect(validateDungeonLootTerminal(f.event,f.lease,2000).item_guid).toBe(f.receipt.item_guid);
  f.receipt.in_inventory=false;expect(validateDungeonLootTerminal(f.event,f.lease,2000).custody_observed).toBe(true);
  expect(validateDungeonLootTerminal(f.event,f.lease,2000).dungeon_completion_observed).toBe(false);
  expect(()=>validateDungeonLootTerminal(f.event,f.lease,2501)).toThrow();
});
test("terminal custody cannot be inferred from openings, capacity guesses, queue attempts or mismatched scope",()=>{
  const f=lootTerminalFixture();
  for(const patch of [{lease_id:crypto.randomUUID()},{defeat_action_id:crypto.randomUUID()},{character_guid:102},
    {native_generation:23},{actor_generation:1},{target_guid:"f130000284000065"},{slot:1},{quantity:1},
    {member_character_guids:[101,102,103,104,106]},{expires_at_ms:30000},{custody_observed:false},
    {item_guid:"0"},{item_guid:"18446744073709551616"},{item_guid:"04611686018427388003"},
    {dungeon_completion_observed:true},{evidence_source:"queued"},{observed_at_ms:31000}]){
    const e={...f.event,payload:{...f.event.payload,dungeon_loot_receipt:{...f.receipt,...patch}}};
    expect(()=>validateDungeonLootTerminal(e,f.lease,2000)).toThrow();
  }
  for(const patch of [{kind:"dungeon.completed"},{actor_soul_id:2},{actor_generation:1},{audience:"group"},
    {authority:"claimed"},{source:{...f.event.source,boot_id:crypto.randomUUID()}},{occurred_at_ms:2499}])
    expect(()=>validateDungeonLootTerminal({...f.event,...patch} as any,f.lease,2000)).toThrow();
});
test("native failures distinguish no admission from uncertain irreversible attempt, never fabricated zero-effect",()=>{
  for(const [phase,reason] of [["failed","native_scope_unavailable"],["failed","native_loot_cancelled"],
    ["indeterminate","native_slot_attempt_without_custody"],["indeterminate","native_replay_or_durability_uncertain"],
    ["indeterminate","native_consent_or_transport_uncertain"]] as const){
    const f=lootTerminalFixture();Object.assign(f.receipt,{phase,reason,item_guid:"0",custody_observed:false,in_inventory:false});
    f.event.kind="dungeon.loot.failed";f.event.payload.reason=reason;
    expect(validateDungeonLootTerminal(f.event,f.lease,2000).phase).toBe(phase);
    expect(DungeonLootReceiptSchema.safeParse({...f.receipt,phase:"failed",reason:"native_slot_attempt_without_custody"}).success).toBe(false);
  }
});
