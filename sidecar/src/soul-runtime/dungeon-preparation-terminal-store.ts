import type {PoolConnection,RowDataPacket} from "mysql2/promise";
import {lifeDigest,type SoulLifeEvent} from "./continuous-life.ts";
import {validateDungeonPreparationTerminal} from "./dungeon-preparation-terminal.ts";
import {encodeDungeonPreparation} from "./dungeon-native-transport.ts";
import type {DungeonRunLease} from "./dungeon-consent-store.ts";
const decode=(raw:unknown):any=>typeof raw==="string"?JSON.parse(raw):raw;

/** Acquire runtime before life/plan/lease locks, like five-body claim. */
export async function lockDungeonPreparationRuntime(connection:PoolConnection,event:SoulLifeEvent) {
  const [rows]=await connection.execute<RowDataPacket[]>("SELECT boot_id FROM soul_native_runtime WHERE singleton=1 FOR SHARE");
  if(rows[0]?.boot_id!==event.source.boot_id)throw new Error("dungeon_preparation_terminal_boot_mismatch");
}

/** Own native receipt settles only this actor's preparation, atomically with
 * its event/inbox. It never completes a dungeon, settles peers, renews scope,
 * erases a newer plan or emits inferred boss/loot evidence. */
export async function settleDungeonPreparationTerminal(connection:PoolConnection,event:SoulLifeEvent) {
  const [rows]=await connection.execute<RowDataPacket[]>(`SELECT l.*,UNIX_TIMESTAMP(l.issued_at)*1000 issued_ms,
    UNIX_TIMESTAMP(l.expires_at)*1000 expiry_ms,p.character_guid mapped_guid,
    m.detail_json claim_detail,x.detail_json dispatch_detail
    FROM soul_activity_execution_lease l
    JOIN soul_activity_plan a ON a.activity_id=l.activity_id AND a.version=l.activity_version AND a.soul_id=l.soul_id
    JOIN soul_life_decision d ON d.decision_id=l.decision_id AND d.state='committed' AND d.model='gpt-5.6-luna'
      AND a.parent_decision_id=d.decision_id
    JOIN soul_playerbot p ON p.soul_id=l.soul_id
    JOIN soul_activity_event m ON m.correlation_id=l.lease_id AND m.soul_id=l.soul_id AND m.event_type='dungeon.run.claimed'
    JOIN soul_activity_event x ON x.correlation_id=l.lease_id AND x.soul_id=l.soul_id AND x.event_type='dungeon.run.dispatch_committed'
    WHERE l.lease_id=? AND l.adapter='dungeon' AND l.target_id=6 FOR UPDATE`,[String(event.payload.execution_lease_id??"")]);
  if(rows.length!==1)throw new Error("dungeon_preparation_terminal_unbound");
  const row=rows[0]!,run=decode(decode(row.claim_detail).run_json) as DungeonRunLease,dispatch=decode(row.dispatch_detail);
  if(row.boot_id!==event.source.boot_id || Number(row.soul_id)!==event.soul_id ||
    Number(row.actor_generation)!==event.actor_generation || Number(row.character_guid)!==Number(row.mapped_guid) ||
    row.activity_id!==event.payload.activity_id || Number(row.activity_version)!==event.payload.activity_version ||
    !run || run.execution_available!==false || !Array.isArray(run.bindings) || run.bindings.length!==5 ||
    dispatch.boot_id!==row.boot_id || dispatch.native_outcome_observed!==false ||
    lifeDigest(decode(dispatch.run_json))!==lifeDigest(run))throw new Error("dungeon_preparation_terminal_binding_mismatch");
  // Reconstruct the immutable dispatch at its original admission time. An
  // expiry receipt necessarily arrives after the execution window; delivery
  // latency must not erase it or prevent idempotent settlement/reassessment.
  // This never submits a dispatch or renews authority. Receipt execution times
  // are still checked against the original persisted lease below.
  const encoded=encodeDungeonPreparation({run,dispatch_id:dispatch.dispatch_id,boot_id:row.boot_id,
    native_execution_observed:false},Number(row.issued_ms));
  const own=encoded.members.find(m=>m.lease_id===row.lease_id);
  if(!own || own.soul_id!==event.soul_id || own.character_guid!==Number(row.character_guid) ||
    own.actor_generation!==event.actor_generation || own.activity_id!==row.activity_id ||
    own.activity_version!==Number(row.activity_version) || own.expires_at_ms!==Number(row.expiry_ms))
    throw new Error("dungeon_preparation_terminal_binding_mismatch");
  const receipt=validateDungeonPreparationTerminal(event,{leaseId:row.lease_id,runId:encoded.run_id,
    dispatchId:encoded.dispatch_id,characterGuid:own.character_guid,nativeGeneration:own.native_generation,
    issuedAtMs:Number(row.issued_ms),expiresAtMs:Number(row.expiry_ms)});
  if(row.terminal_event_id===event.event_id)return;
  if(row.terminal_event_id || !["acknowledged","expired"].includes(String(row.state)))
    throw new Error("dungeon_preparation_terminal_conflict");
  // A preparation boundary is not a completed dungeon activity. Preserve the
  // terminal fact in its receipt while stopping (not completing) that scope.
  const stopped=receipt.phase==="preparation_ended" || receipt.phase==="cancelled";
  const [updated]=await connection.execute<any>(`UPDATE soul_activity_execution_lease SET state=?,terminal_event_id=?
    WHERE lease_id=? AND state IN ('acknowledged','expired') AND terminal_event_id IS NULL`,
  ["failed",event.event_id,row.lease_id]);
  if(updated.affectedRows!==1)throw new Error("dungeon_preparation_terminal_conflict");
  await connection.execute(`UPDATE soul_activity_plan SET state=?,terminal_event_id=?
    WHERE activity_id=? AND version=? AND terminal_event_id IS NULL`,[stopped?"suspended":"failed",event.event_id,row.activity_id,row.activity_version]);
  await connection.execute(`UPDATE soul_life_state SET active_activity_id=NULL,state_version=state_version+1
    WHERE soul_id=? AND active_activity_id=?`,[event.soul_id,row.activity_id]);
}
