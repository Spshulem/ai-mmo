// Synthetic ABI fixture, never a live approval, item grant or permission.
import type {DungeonLootLease} from "../src/soul-runtime/dungeon-loot-store.ts";
import {encodeDungeonLoot} from "../src/soul-runtime/dungeon-loot-transport.ts";
const id=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,"0")}`;
export function lootWireFixture():DungeonLootLease{return {lease_id:id(100),activity_id:id(101),activity_version:1,
  decision_id:id(102),soul_id:1,adapter:"dungeon_loot",member_character_guids:[101,102,103,104,105],
  expires_at_ms:31000,execution_available:false,native_execution_observed:false,offer:{offer_id:id(103),source_event_id:id(104),
    boot_id:id(1),encounter_id:id(2),dispatch_id:id(3),defeat_lease_id:id(4),defeat_action_id:id(5),soul_id:1,
    character_guid:101,native_generation:22,actor_generation:0,defeat_observed_at_ms:1000,observed_at_ms:1100,
    expires_at_ms:31000,map_id:36,instance_id:44,group_guid:55,phase_mask:1,target_phase_mask:3,
    target_guid:"f130000284000064",target_entry:644,loot_method:3,slot:0,item_id:118,quantity:2,
    evidence_source:"native_attributed_corpse_slot_choice",execution_available:false,custody_observed:false,inventory_capacity_verified:false}};}
if(import.meta.main){for(let i=0;i<3;i++){const l=lootWireFixture();
  if(i===1){l.offer.slot=15;l.offer.quantity=255;l.offer.loot_method=0;}
  if(i===2){l.offer.native_generation=Number.MAX_SAFE_INTEGER;l.offer.actor_generation=Number.MAX_SAFE_INTEGER;}
  console.log(encodeDungeonLoot(l,2000).wire);}}
