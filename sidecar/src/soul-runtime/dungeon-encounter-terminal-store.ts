import type {PoolConnection,RowDataPacket} from "mysql2/promise";
import {lifeDigest,type SoulLifeEvent} from "./continuous-life.ts";
import {DungeonEncounterRunSchema} from "./dungeon-encounter-store.ts";
import {encodeDungeonEncounter} from "./dungeon-encounter-transport.ts";
import {validateDungeonEncounterTerminal} from "./dungeon-encounter-terminal.ts";
const decode=(raw:unknown):any=>typeof raw==="string"?JSON.parse(raw):raw;
export async function lockDungeonEncounterTerminalRuntime(c:PoolConnection,e:SoulLifeEvent){
  const [rows]=await c.execute<RowDataPacket[]>("SELECT boot_id FROM soul_native_runtime WHERE singleton=1 FOR SHARE");
  if(rows[0]?.boot_id!==e.source.boot_id)throw new Error("dungeon_encounter_terminal_boot_mismatch");
}
/** One owner's native boundary, never inferred peer completion or loot. The
 * event, finite lease settlement and own reassessment inbox commit together. */
export async function settleDungeonEncounterTerminal(c:PoolConnection,e:SoulLifeEvent){
  const [rows]=await c.execute<RowDataPacket[]>(`SELECT l.*,UNIX_TIMESTAMP(l.issued_at)*1000 issued_ms,
    UNIX_TIMESTAMP(l.expires_at)*1000 expiry_ms,p.character_guid mapped_guid,
    m.detail_json claim_detail,x.detail_json dispatch_detail
    FROM soul_activity_execution_lease l
    JOIN soul_activity_plan a ON a.activity_id=l.activity_id AND a.version=l.activity_version AND a.soul_id=l.soul_id
      AND a.parent_decision_id=l.decision_id AND a.adapter='dungeon_encounter'
    JOIN soul_life_decision d ON d.decision_id=l.decision_id AND d.soul_id=l.soul_id
      AND d.state='committed' AND d.model='gpt-5.6-luna'
    JOIN soul_playerbot p ON p.soul_id=l.soul_id
    JOIN soul_activity_event m ON m.correlation_id=l.lease_id AND m.soul_id=l.soul_id AND m.event_type='dungeon.encounter.claimed'
    JOIN soul_activity_event x ON x.correlation_id=l.lease_id AND x.soul_id=l.soul_id AND x.event_type='dungeon.encounter.dispatch_committed'
    WHERE l.lease_id=? AND l.adapter='dungeon_encounter' FOR UPDATE`,[String(e.payload.execution_lease_id??"")]);
  if(rows.length!==1)throw new Error("dungeon_encounter_terminal_unbound");
  const row=rows[0]!,claimed=decode(row.claim_detail),dispatch=decode(row.dispatch_detail);
  const run=DungeonEncounterRunSchema.parse(decode(claimed.run_json));
  if(row.boot_id!==e.source.boot_id||Number(row.soul_id)!==e.soul_id||Number(row.actor_generation)!==e.actor_generation||
      Number(row.character_guid)!==Number(row.mapped_guid)||run.boot_id!==row.boot_id||
      claimed.native_outcome_observed!==false||dispatch.native_outcome_observed!==false||
      dispatch.boot_id!==row.boot_id||lifeDigest(decode(dispatch.run_json))!==lifeDigest(run))
    throw new Error("dungeon_encounter_terminal_binding_mismatch");
  // Reconstruct immutable wire at its original admission window, not delivery
  // time. Late transport is evidence, never renewed execution authority.
  const encoded=encodeDungeonEncounter({run,dispatch_id:dispatch.dispatch_id,
    native_execution_observed:false},run.expires_at_ms-1);
  const b=run.bindings.find(b=>b.lease_id===row.lease_id),own=encoded.members.find(m=>m.lease_id===row.lease_id);
  if(!b||!own||b.soul_id!==e.soul_id||b.activity_id!==row.activity_id||b.activity_version!==Number(row.activity_version)||
      b.observation.instance.character_guid!==Number(row.character_guid)||
      b.observation.instance.actor_generation!==Number(row.actor_generation)||
      b.observation.target.entry!==Number(row.target_id)||run.expires_at_ms!==Number(row.expiry_ms))
    throw new Error("dungeon_encounter_terminal_binding_mismatch");
  const o=b.observation,r=validateDungeonEncounterTerminal(e,{leaseId:row.lease_id,encounterId:run.encounter_id,
    dispatchId:encoded.dispatch_id,characterGuid:Number(row.character_guid),nativeGeneration:o.instance.native_generation,
    actorGeneration:Number(row.actor_generation),targetGuid:o.target.guid,targetEntry:o.target.entry,
    issuedAtMs:Number(row.issued_ms),expiresAtMs:Number(row.expiry_ms),mapId:o.instance.map_id,
    instanceId:o.instance.instance_id,groupGuid:o.instance.group_guid,phaseMask:o.instance.actor_phase_mask,
    targetPhaseMask:o.target.phase_mask});
  if(r.defeat){
    const [actions]=await c.execute<RowDataPacket[]>(`SELECT detail_json,UNIX_TIMESTAMP(occurred_at)*1000 authorized_ms
      FROM soul_activity_event WHERE soul_id=? AND correlation_id=? AND event_type=? FOR UPDATE`,
    [e.soul_id,r.defeat.action_id,r.defeat.spell_id?"dungeon.encounter.cast_authorized":"dungeon.encounter.melee_authorized"]);
    const a=actions.length===1?decode(actions[0]!.detail_json):null;
    if(!a||a.boot_id!==row.boot_id||a.encounter_id!==run.encounter_id||a.dispatch_id!==encoded.dispatch_id||
        a.owner_lease_id!==row.lease_id||a.action_id!==r.defeat.action_id||a.wire_hash!==lifeDigest(own.wire)||
        a.native_execution_observed!==false||r.observed_at_ms<Number(actions[0]!.authorized_ms)||
        r.observed_at_ms>=Number(a.expires_at_ms)||r.defeat.spell_id&&
          (a.spell_id!==r.defeat.spell_id||a.heal!==false||a.recipient_guid!==o.target.guid))
      throw new Error("dungeon_encounter_terminal_action_mismatch");
  }
  if(row.terminal_event_id===e.event_id)return;
  if(row.terminal_event_id||!["acknowledged","expired"].includes(String(row.state)))
    throw new Error("dungeon_encounter_terminal_conflict");
  const [updated]=await c.execute<any>(`UPDATE soul_activity_execution_lease SET state='failed',terminal_event_id=?
    WHERE lease_id=? AND state IN ('acknowledged','expired') AND terminal_event_id IS NULL`,[e.event_id,row.lease_id]);
  if(updated.affectedRows!==1)throw new Error("dungeon_encounter_terminal_conflict");
  // An exact-target boundary stops this scope; it cannot complete the dungeon.
  await c.execute(`UPDATE soul_activity_plan SET state=?,terminal_event_id=? WHERE activity_id=? AND version=?
    AND terminal_event_id IS NULL`,[r.phase==="encounter_ended"||r.phase==="cancelled"?"suspended":"failed",
    e.event_id,row.activity_id,row.activity_version]);
  await c.execute(`UPDATE soul_life_state SET active_activity_id=NULL,state_version=state_version+1
    WHERE soul_id=? AND active_activity_id=?`,[e.soul_id,row.activity_id]);
}
