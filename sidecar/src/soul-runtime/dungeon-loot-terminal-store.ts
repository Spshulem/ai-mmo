import type {PoolConnection,RowDataPacket} from "mysql2/promise";
import {recordSoulActivity} from "../activity.ts";
import {SoulLifeEventSchema,lifeDigest,type SoulLifeEvent} from "./continuous-life.ts";
import {DungeonLootLeaseSchema} from "./dungeon-loot-store.ts";
import {encodeDungeonLoot} from "./dungeon-loot-transport.ts";
import {validateDungeonLootTerminal} from "./dungeon-loot-terminal.ts";
import {settleDungeonEncounterTerminal} from "./dungeon-encounter-terminal-store.ts";
import {DungeonEncounterReceiptSchema} from "./dungeon-encounter-terminal.ts";
import {DungeonEncounterRunSchema} from "./dungeon-encounter-store.ts";
const decode=(raw:unknown):any=>typeof raw==="string"?JSON.parse(raw):raw;
export async function lockDungeonLootTerminalRuntime(c:PoolConnection,e:SoulLifeEvent){
  const [rows]=await c.execute<RowDataPacket[]>("SELECT boot_id FROM soul_native_runtime WHERE singleton=1 FOR SHARE");
  if(rows[0]?.boot_id!==e.source.boot_id)throw new Error("dungeon_loot_terminal_boot_mismatch");
}
/** Actual own ordinary-slot custody only. Event, original finite lease,
 * custody marker and independent reassessment inbox share one transaction.
 * A later read showing the item gone does not erase its real acquisition,
 * nor does acquisition certify a boss, dungeon, trade or auction outcome. */
export async function settleDungeonLootTerminal(c:PoolConnection,e:SoulLifeEvent){
  const [rows]=await c.execute<RowDataPacket[]>(`SELECT l.*,UNIX_TIMESTAMP(l.issued_at)*1000 issued_ms,
    UNIX_TIMESTAMP(l.expires_at)*1000 expiry_ms,p.character_guid mapped_guid,
    m.detail_json claim_detail,x.detail_json dispatch_detail
    FROM soul_activity_execution_lease l
    JOIN soul_activity_plan a ON a.activity_id=l.activity_id AND a.version=l.activity_version
      AND a.soul_id=l.soul_id AND a.parent_decision_id=l.decision_id AND a.adapter='dungeon_loot'
    JOIN soul_life_decision d ON d.decision_id=l.decision_id AND d.soul_id=l.soul_id
      AND d.state='committed' AND d.model='gpt-5.6-luna'
    JOIN soul_playerbot p ON p.soul_id=l.soul_id
    JOIN soul_activity_event m ON m.correlation_id=l.lease_id AND m.soul_id=l.soul_id AND m.event_type='dungeon.loot.claimed'
    JOIN soul_activity_event x ON x.correlation_id=l.lease_id AND x.soul_id=l.soul_id AND x.event_type='dungeon.loot.dispatch_committed'
    WHERE l.lease_id=? AND l.adapter='dungeon_loot' FOR UPDATE`,[String(e.payload.execution_lease_id??"")]);
  if(rows.length!==1)throw new Error("dungeon_loot_terminal_unbound");
  const row=rows[0]!,claim=decode(row.claim_detail),dispatch=decode(row.dispatch_detail);
  const lease=DungeonLootLeaseSchema.parse(decode(claim.lease_json));
  const encoded=encodeDungeonLoot(lease,Number(row.issued_ms));
  if(lease.lease_id!==row.lease_id||lease.soul_id!==Number(row.soul_id)||lease.activity_id!==row.activity_id||
      lease.activity_version!==Number(row.activity_version)||lease.decision_id!==row.decision_id||
      lease.offer.boot_id!==row.boot_id||lease.offer.character_guid!==Number(row.character_guid)||
      Number(row.character_guid)!==Number(row.mapped_guid)||lease.offer.actor_generation!==Number(row.actor_generation)||
      lease.offer.target_entry!==Number(row.target_id)||lease.expires_at_ms!==Number(row.expiry_ms)||
      claim.native_outcome_observed!==false||dispatch.native_outcome_observed!==false||
      lifeDigest(decode(dispatch.lease_json))!==lifeDigest(lease)||dispatch.wire!==encoded.wire||
      dispatch.wire_hash!==lifeDigest(encoded.wire))throw new Error("dungeon_loot_terminal_binding_mismatch");
  const [sources]=await c.execute<RowDataPacket[]>(`SELECT e.*,m.detail_json origin_detail FROM soul_activity_execution_lease l
    JOIN soul_life_event e ON e.event_id=l.terminal_event_id
    JOIN soul_activity_event m ON m.correlation_id=l.lease_id AND m.soul_id=l.soul_id AND m.event_type='dungeon.encounter.claimed'
    WHERE l.lease_id=? AND l.soul_id=? AND l.adapter='dungeon_encounter' AND l.state='failed'
      AND l.terminal_event_id=? FOR UPDATE`,[lease.offer.defeat_lease_id,lease.soul_id,lease.offer.source_event_id]);
  if(sources.length!==1)throw new Error("dungeon_loot_terminal_origin_unbound");
  const source=sources[0]!;
  const origin=SoulLifeEventSchema.parse({event_id:source.event_id,soul_id:lease.soul_id,
    source:{kind:source.source_kind,identity:source.source_identity,boot_id:source.source_boot_id},dedupe_key:source.dedupe_key,
    kind:source.event_kind,actor_soul_id:Number(source.actor_soul_id),actor_generation:Number(source.actor_generation),
    occurred_at_ms:Number(source.occurred_at_ms),observed_at_ms:Number(source.observed_at_ms),audience:source.audience,
    authority:source.authority,payload_version:Number(source.payload_version),payload:decode(source.payload_json)});
  await settleDungeonEncounterTerminal(c,origin);
  const defeat=DungeonEncounterReceiptSchema.parse(origin.payload.dungeon_encounter_receipt),o=lease.offer;
  const run=DungeonEncounterRunSchema.parse(decode(decode(source.origin_detail).run_json)),b=run.bindings.find(b=>b.lease_id===o.defeat_lease_id);
  if(!b||!defeat.defeat||defeat.lease_id!==o.defeat_lease_id||defeat.dispatch_id!==o.dispatch_id||
      defeat.encounter_id!==o.encounter_id||defeat.boot_id!==o.boot_id||defeat.character_guid!==o.character_guid||
      defeat.native_generation!==o.native_generation||defeat.actor_generation!==o.actor_generation||
      defeat.defeat.action_id!==o.defeat_action_id||defeat.defeat.observed_at_ms!==o.defeat_observed_at_ms||
      defeat.defeat.target_guid!==o.target_guid||defeat.defeat.target_entry!==o.target_entry||
      lifeDigest(run.bindings.map(b=>b.observation.instance.character_guid).sort((a,b)=>a-b))!==lifeDigest(lease.member_character_guids)||
      b.observation.instance.map_id!==o.map_id||b.observation.instance.instance_id!==o.instance_id||
      b.observation.instance.group_guid!==o.group_guid||b.observation.instance.actor_phase_mask!==o.phase_mask||
      b.observation.target.phase_mask!==o.target_phase_mask)throw new Error("dungeon_loot_terminal_origin_mismatch");
  const r=validateDungeonLootTerminal(e,lease,Number(row.issued_ms));
  if(row.terminal_event_id===e.event_id)return;
  if(row.terminal_event_id||!["acknowledged","expired","indeterminate"].includes(String(row.state)))
    throw new Error("dungeon_loot_terminal_conflict");
  const state=r.phase;
  const [updated]=await c.execute<any>(`UPDATE soul_activity_execution_lease SET state=?,terminal_event_id=?
    WHERE lease_id=? AND terminal_event_id IS NULL AND state IN ('acknowledged','expired','indeterminate')`,[state,e.event_id,row.lease_id]);
  if(updated.affectedRows!==1)throw new Error("dungeon_loot_terminal_conflict");
  await c.execute(`UPDATE soul_activity_plan SET state=?,terminal_event_id=? WHERE activity_id=? AND version=?
    AND terminal_event_id IS NULL`,[state==="indeterminate"?"failed":state,e.event_id,row.activity_id,row.activity_version]);
  await c.execute(`UPDATE soul_life_state SET active_activity_id=NULL,state_version=state_version+1
    WHERE soul_id=? AND active_activity_id=?`,[lease.soul_id,row.activity_id]);
  if(state==="completed"&&!await recordSoulActivity(c,{eventType:"dungeon.loot.custody_observed",source:"coordination",
    soulId:lease.soul_id,correlationId:lease.lease_id,summary:"Native own ordinary-slot inventory acquisition observed; no dungeon or sale outcome.",
    detail:{event_id:e.event_id,boot_id:r.boot_id,character_guid:r.character_guid,item_guid:r.item_guid,item_id:r.item_id,
      quantity:r.quantity,target_guid:r.target_guid,slot:r.slot,defeat_action_id:r.defeat_action_id,
      observed_at_ms:r.observed_at_ms,in_inventory:r.in_inventory,dungeon_completion_observed:false}}))
    throw new Error("dungeon_loot_terminal_marker_failed");
}
