import type {PoolConnection,RowDataPacket} from "mysql2/promise";
import {DungeonInstanceObservationSchema} from "./dungeon-observation.ts";
import {encodeDungeonPreparation} from "./dungeon-native-transport.ts";
import {validateDungeonPreparationTerminal} from "./dungeon-preparation-terminal.ts";
import {lifeDigest,SoulLifeEventSchema,type SoulLifeEvent} from "./continuous-life.ts";
const decode=(v:any):any=>typeof v==="string"?JSON.parse(v):v;
export const isDungeonRunEvent=(e:SoulLifeEvent)=>["dungeon.run.progress","dungeon.run.completed"].includes(e.kind);

export function validateDungeonRunEvent(e:SoulLifeEvent,row:Record<string,any>){
  const instance=DungeonInstanceObservationSchema.parse(e.payload.dungeon_run_observation),p=instance.run_progress;
  const claim=decode(row.claim_detail),dispatch=decode(row.dispatch_detail);
  if(!p||!isDungeonRunEvent(e)||e.source.kind!=="native"||e.source.identity!=="worldserver.quest"||
    e.authority!=="observed"||e.audience!=="self"||e.soul_id!==e.actor_soul_id||
    e.soul_id!==Number(row.soul_id)||e.actor_generation!==instance.actor_generation||
    instance.actor_generation!==Number(row.actor_generation)||instance.character_guid!==Number(row.character_guid)||
    instance.character_guid!==Number(row.mapped_guid)||p.boot_id!==e.source.boot_id||p.boot_id!==row.boot_id||
    p.preparation_lease_id!==row.lease_id||p.observed_at_ms!==e.occurred_at_ms||
    e.observed_at_ms<e.occurred_at_ms||e.payload.gameplay_certified!==false||
    e.payload.completion_scope!=="own_native_catalog_observation"||
    claim.native_outcome_observed!==false||dispatch.native_outcome_observed!==false||
    dispatch.boot_id!==row.boot_id||lifeDigest(decode(claim.run_json))!==lifeDigest(decode(dispatch.run_json)))
    throw Error("dungeon_run_event_binding_mismatch");
  const wire=encodeDungeonPreparation({run:decode(claim.run_json),boot_id:row.boot_id,
    dispatch_id:dispatch.dispatch_id,native_execution_observed:false},Number(row.issued_ms));
  const own=wire.members.find(m=>m.lease_id===row.lease_id);
  if(!own||own.soul_id!==e.soul_id||own.activity_id!==row.activity_id||own.activity_version!==Number(row.activity_version)||
    wire.run_id!==p.run_id||wire.dispatch_id!==p.dispatch_id||wire.expires_at_ms!==p.preparation_expires_at_ms||
    wire.expires_at_ms!==Number(row.expiry_ms)||own.native_generation!==instance.native_generation||
    own.actor_generation!==instance.actor_generation||own.native_role!==instance.native_role||
    lifeDigest(wire.members.map(m=>m.character_guid))!==lifeDigest(instance.member_character_guids))
    throw Error("dungeon_run_event_origin_mismatch");
  const prep=SoulLifeEventSchema.parse(decode(row.preparation_event));
  const receipt=validateDungeonPreparationTerminal(prep,{leaseId:own.lease_id,runId:wire.run_id,
    dispatchId:wire.dispatch_id,characterGuid:own.character_guid,nativeGeneration:own.native_generation,
    issuedAtMs:Number(row.issued_ms),expiresAtMs:wire.expires_at_ms});
  if(prep.soul_id!==e.soul_id||prep.actor_generation!==e.actor_generation||receipt.phase!=="preparation_ended"||
    receipt.queued_at_ms!==p.queued_at_ms||receipt.observed_at_ms!==p.preparation_ended_at_ms||
    p.observed_at_ms<receipt.observed_at_ms||p.observed_at_ms-Number(row.issued_ms)>86400000||
    (e.kind==="dungeon.run.completed")!==(p.completed_mask===p.required_mask))
    throw Error("dungeon_run_event_progress_mismatch");
  return {instance,progress:p,wire};
}

/** Historical provenance only. This never settles or reopens preparation,
 * changes an active plan, confers permission, or writes a peer's memory. */
export async function validateStoredDungeonRunEvent(c:PoolConnection,e:SoulLifeEvent){
  const p=DungeonInstanceObservationSchema.parse(e.payload.dungeon_run_observation).run_progress;
  if(!p)throw Error("dungeon_run_event_missing_progress");
  const [rows]=await c.execute<RowDataPacket[]>(DUNGEON_RUN_ORIGIN_SQL+" AND l.lease_id=? FOR SHARE",[p.preparation_lease_id]);
  if(rows.length!==1)throw Error("dungeon_run_event_unbound");
  return validateDungeonRunEvent(e,rows[0]!);
}
export const DUNGEON_RUN_ORIGIN_SQL=`SELECT l.*,UNIX_TIMESTAMP(l.issued_at)*1000 issued_ms,
  UNIX_TIMESTAMP(l.expires_at)*1000 expiry_ms,p.character_guid mapped_guid,
  d.result_json consent_json,d.model consent_model,UNIX_TIMESTAMP(d.committed_at)*1000 consent_ms,
  a.scope_json plan_scope,a.parent_decision_id parent_id,m.detail_json claim_detail,x.detail_json dispatch_detail,
  JSON_OBJECT('event_id',e.event_id,'soul_id',e.actor_soul_id,'actor_soul_id',e.actor_soul_id,
    'actor_generation',e.actor_generation,'source',JSON_OBJECT('kind',e.source_kind,'identity',e.source_identity,'boot_id',e.source_boot_id),
    'dedupe_key',e.dedupe_key,'kind',e.event_kind,'occurred_at_ms',e.occurred_at_ms,'observed_at_ms',e.observed_at_ms,
    'audience',e.audience,'authority',e.authority,'payload_version',e.payload_version,'payload',e.payload_json) preparation_event
  FROM soul_activity_execution_lease l
  JOIN soul_activity_plan a ON a.activity_id=l.activity_id AND a.version=l.activity_version AND a.soul_id=l.soul_id
    AND a.parent_decision_id=l.decision_id AND a.adapter='dungeon'
  JOIN soul_life_decision d ON d.decision_id=l.decision_id AND d.soul_id=l.soul_id AND d.state='committed' AND d.model='gpt-5.6-luna'
  JOIN soul_playerbot p ON p.soul_id=l.soul_id
  JOIN soul_activity_event m ON m.correlation_id=l.lease_id AND m.soul_id=l.soul_id AND m.event_type='dungeon.run.claimed'
  JOIN soul_activity_event x ON x.correlation_id=l.lease_id AND x.soul_id=l.soul_id AND x.event_type='dungeon.run.dispatch_committed'
  JOIN soul_life_event e ON e.event_id=l.terminal_event_id
  WHERE l.adapter='dungeon' AND l.target_id=6`;
