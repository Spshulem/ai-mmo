import {z} from "zod";
import {lifeDigest,type SoulLifeEvent} from "./continuous-life.ts";
import type {DungeonLootLease} from "./dungeon-loot-store.ts";
import {DungeonLootRosterSchema} from "./dungeon-loot-observation.ts";
import { DEADMINES_LFG_DUNGEON_ID, DEADMINES_MAP_ID } from "./dungeon-ids.ts";
const id=z.number().int().safe().positive().max(0xffffffff),time=z.number().int().safe().nonnegative(),uuid=z.string().uuid();
const reasons={completed:["native_corpse_inventory_acquisition"],failed:["native_scope_unavailable","native_loot_cancelled"],
  indeterminate:["native_replay_or_durability_uncertain","native_slot_attempt_without_custody","native_loot_cancelled","native_consent_or_transport_uncertain"]} as const;
export const DungeonLootReceiptSchema=z.object({lease_id:uuid,boot_id:uuid,encounter_id:uuid,dispatch_id:uuid,
  defeat_lease_id:uuid,defeat_action_id:uuid,character_guid:id,native_generation:time.refine(n=>n>0),actor_generation:time,
  defeat_observed_at_ms:time,expires_at_ms:time,observed_at_ms:time,map_id:z.literal(DEADMINES_MAP_ID),instance_id:id,group_guid:id,
  phase_mask:id,target_phase_mask:id,target_entry:id,target_guid:z.string().regex(/^[0-9a-f]{16}$/),
  loot_method:z.number().int().min(0).max(4),slot:z.number().int().min(0).max(15),item_id:id,
  quantity:z.number().int().min(1).max(255),member_character_guids:DungeonLootRosterSchema,
  phase:z.enum(["completed","failed","indeterminate"]),reason:z.string(),
  item_guid:z.string().regex(/^(0|[1-9][0-9]{0,19})$/).refine(s=>BigInt(s)<=0xffffffffffffffffn),
  in_inventory:z.boolean(),custody_observed:z.boolean(),dungeon_completion_observed:z.literal(false),
  evidence_source:z.literal("native_corpse_inventory_acquisition"),
}).strict().superRefine((r,ctx)=>{
  const acquired=r.phase==="completed";
  if(!(reasons[r.phase] as readonly string[]).includes(r.reason)||r.lease_id===r.defeat_lease_id||
      r.target_guid==="0000000000000000"||r.expires_at_ms>r.defeat_observed_at_ms+30000||
      r.observed_at_ms<r.defeat_observed_at_ms||!(r.phase_mask&r.target_phase_mask)||
      acquired&&(r.observed_at_ms>=r.expires_at_ms||r.item_guid==="0"||!r.custody_observed)||
      !acquired&&(r.item_guid!=="0"||r.custody_observed||r.in_inventory))
    ctx.addIssue({code:z.ZodIssueCode.custom,message:"dungeon_loot_terminal_evidence_mismatch"});
});
export const isDungeonLootTerminal=(e:SoulLifeEvent)=>["dungeon.loot.completed","dungeon.loot.failed"].includes(e.kind);
export function validateDungeonLootTerminal(e:SoulLifeEvent,l:DungeonLootLease,issuedAtMs:number){
  const r=DungeonLootReceiptSchema.parse(e.payload.dungeon_loot_receipt),o=l.offer;
  const exact={lease_id:l.lease_id,boot_id:o.boot_id,encounter_id:o.encounter_id,dispatch_id:o.dispatch_id,
    defeat_lease_id:o.defeat_lease_id,defeat_action_id:o.defeat_action_id,character_guid:o.character_guid,
    native_generation:o.native_generation,actor_generation:o.actor_generation,defeat_observed_at_ms:o.defeat_observed_at_ms,
    expires_at_ms:l.expires_at_ms,map_id:o.map_id,instance_id:o.instance_id,group_guid:o.group_guid,
    phase_mask:o.phase_mask,target_phase_mask:o.target_phase_mask,target_entry:o.target_entry,target_guid:o.target_guid,
    loot_method:o.loot_method,slot:o.slot,item_id:o.item_id,quantity:o.quantity,member_character_guids:l.member_character_guids};
  if(!isDungeonLootTerminal(e)||e.source.kind!=="native"||e.source.identity!=="worldserver.quest"||
      e.source.boot_id!==o.boot_id||e.soul_id!==l.soul_id||e.actor_soul_id!==e.soul_id||
      e.actor_generation!==o.actor_generation||e.audience!=="self"||e.authority!=="observed"||
      e.payload.execution_lease_id!==l.lease_id||e.payload.activity_id!==l.activity_id||
      e.payload.activity_version!==l.activity_version||e.payload.reason!==r.reason||e.occurred_at_ms!==r.observed_at_ms||
      !Number.isSafeInteger(issuedAtMs)||r.observed_at_ms<issuedAtMs||
      (e.kind==="dungeon.loot.completed")!==(r.phase==="completed")||
      Object.entries(exact).some(([k,v])=>lifeDigest(r[k as keyof typeof r])!==lifeDigest(v)))
    throw new Error("dungeon_loot_terminal_scope_mismatch");
  return r;
}
