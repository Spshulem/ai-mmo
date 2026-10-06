import {DungeonLootLeaseSchema,type DungeonLootLease} from "./dungeon-loot-store.ts";

/** Canonical native ABI only. Encoding is not current consent, motor
 * readiness, execution or custody. A native current-consent fence and durable
 * own replay reservation are required before the one irreversible attempt. */
export function encodeDungeonLoot(raw:DungeonLootLease,nowMs=Date.now()){
  const l=DungeonLootLeaseSchema.parse(raw),o=l.offer;
  if(!Number.isSafeInteger(nowMs)||nowMs<o.defeat_observed_at_ms||nowMs>=l.expires_at_ms||
      [l.lease_id,o.boot_id,o.encounter_id,o.dispatch_id,o.defeat_lease_id,o.defeat_action_id].some(s=>s!==s.toLowerCase()))
    throw new Error("dungeon_loot_transport_unavailable");
  const wire=["loot1",l.lease_id,o.boot_id,o.encounter_id,o.dispatch_id,o.defeat_lease_id,o.defeat_action_id,
    o.character_guid,o.map_id,o.instance_id,o.group_guid,o.phase_mask,o.target_phase_mask,o.target_entry,
    o.item_id,o.quantity,o.slot,o.loot_method,o.native_generation,o.actor_generation,o.target_guid,
    o.defeat_observed_at_ms,l.expires_at_ms,"ordinary","own",l.member_character_guids.join(";")].join("|");
  if(wire.length>1024||!(/^[\x20-\x7e]+$/).test(wire))throw new Error("dungeon_loot_transport_unavailable");
  return {lease_id:l.lease_id,activity_id:l.activity_id,activity_version:l.activity_version,
    boot_id:o.boot_id,soul_id:l.soul_id,character_guid:o.character_guid,
    actor_generation:o.actor_generation,native_generation:o.native_generation,expires_at_ms:l.expires_at_ms,
    wire,native_execution_observed:false as const,evidence_source:"persisted_dungeon_loot_dispatch" as const};
}
