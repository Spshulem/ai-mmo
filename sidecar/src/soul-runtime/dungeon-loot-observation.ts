import {z} from "zod";
import {lifeDigest,type SoulLifeEvent} from "./continuous-life.ts";
import type {DungeonLootOffer} from "./dungeon-loot-consent.ts";
import {DungeonLootObservationSchema} from "./dungeon-encounter-terminal.ts";

const id=z.number().int().safe().positive().max(0xffffffff),epoch=z.number().int().safe().nonnegative(),uuid=z.string().uuid();
export const DungeonLootRosterSchema=z.array(id).length(5).refine(a=>a.every((n,i)=>i===0||n>a[i-1]!));
export const DungeonLootReadSchema=z.object({character_guid:id,native_generation:epoch.refine(n=>n>0),
  actor_generation:epoch,encounter_id:uuid,dispatch_id:uuid,defeat_lease_id:uuid,
  defeat_action_id:uuid,defeat_observed_at_ms:epoch,member_character_guids:DungeonLootRosterSchema,
  loot_observation:DungeonLootObservationSchema,
}).strict();
/** A fresh read consumes the original defeat window. It cannot renew that
 * window, authorize peer inventory, or prove capacity/storage/custody. */
export function validateFreshDungeonLootRead(e:SoulLifeEvent,o:DungeonLootOffer,roster:readonly number[],nowMs:number){
  const r=DungeonLootReadSchema.parse(e.payload.dungeon_loot_read),v=r.loot_observation;
  if(!Number.isSafeInteger(nowMs)||e.kind!=="quest.snapshot"||e.source.kind!=="native"||
      e.source.identity!=="worldserver.quest"||e.source.boot_id!==o.boot_id||e.soul_id!==o.soul_id||
      e.actor_soul_id!==e.soul_id||e.audience!=="self"||e.authority!=="observed"||
      e.actor_generation!==o.actor_generation||r.actor_generation!==o.actor_generation||
      r.character_guid!==o.character_guid||r.native_generation!==o.native_generation||
      r.encounter_id!==o.encounter_id||r.dispatch_id!==o.dispatch_id||r.defeat_lease_id!==o.defeat_lease_id||
      r.defeat_action_id!==o.defeat_action_id||r.defeat_observed_at_ms!==o.defeat_observed_at_ms||
      e.observed_at_ms>nowMs||e.occurred_at_ms!==v.observed_at_ms||nowMs-e.occurred_at_ms>5000||
      e.occurred_at_ms<o.observed_at_ms||nowMs>=o.expires_at_ms||v.actor_in_combat||!v.native_loot_allowed||
      v.distance_yards>5||v.defeat_action_id!==o.defeat_action_id||v.target_guid!==o.target_guid||
      v.target_entry!==o.target_entry||v.map_id!==o.map_id||v.instance_id!==o.instance_id||
      v.group_guid!==o.group_guid||v.phase_mask!==o.phase_mask||v.target_phase_mask!==o.target_phase_mask||
      v.loot_method!==o.loot_method||lifeDigest(r.member_character_guids)!==lifeDigest(roster)||
      !v.items.some(i=>i.slot===o.slot&&i.item_id===o.item_id&&i.count===o.quantity&&!i.blocked_by_native_distribution))
    throw new Error("dungeon_loot_unavailable");
  return r;
}
