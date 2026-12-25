import { z } from "zod";
import type { SoulLifeEvent } from "./continuous-life.ts";
import { DEADMINES_LFG_DUNGEON_ID, DEADMINES_MAP_ID } from "./dungeon-ids.ts";

const time=z.number().int().safe().nonnegative();
export const DungeonPreparationReceiptSchema=z.object({
  lease_id:z.string().uuid(),run_id:z.string().uuid(),dispatch_id:z.string().uuid(),boot_id:z.string().uuid(),
  character_guid:z.number().int().positive().max(0xffffffff),native_generation:z.number().int().safe().positive(),
  expires_at_ms:time,observed_at_ms:time,queued_at_ms:time,
  phase:z.enum(["preparation_ended","denied","cancelled","expired","failed"]),
  reason:z.enum(["formed_group_or_instance_observed","native_preparation_admission_denied","native_cancelled",
    "preparation_lease_expired","native_owner_or_boot_changed","native_dungeon_disabled",
    "native_preparation_readiness_changed","native_dungeon_queue_denied","native_dungeon_reservation_unavailable",
    "native_dungeon_packet_queued_authority_withdrawn"]),
  evidence_source:z.literal("native_dungeon_preparation"),gameplay_completion_observed:z.literal(false),
}).strict().superRefine((r,ctx)=>{
  const reason=r.phase==="preparation_ended"?"formed_group_or_instance_observed":r.phase==="denied"?
    "native_preparation_admission_denied":r.phase==="cancelled"?"native_cancelled":r.phase==="expired"?
    "preparation_lease_expired":null;
  if(reason!==null?r.reason!==reason:["formed_group_or_instance_observed","native_preparation_admission_denied",
    "native_cancelled","preparation_lease_expired"].includes(r.reason))ctx.addIssue({code:z.ZodIssueCode.custom,message:"phase_reason_mismatch"});
  if(r.queued_at_ms>r.observed_at_ms ||
    (r.phase==="preparation_ended" || r.reason==="native_dungeon_packet_queued_authority_withdrawn") && r.queued_at_ms===0 ||
    r.phase==="denied" && r.queued_at_ms!==0)
    ctx.addIssue({code:z.ZodIssueCode.custom,message:"native_queue_proof_missing"});
});
export function isDungeonPreparationTerminal(event:SoulLifeEvent) {
  return ["dungeon.preparation.ended","dungeon.preparation.failed"].includes(event.kind);
}
export function validateDungeonPreparationTerminal(event:SoulLifeEvent,expected:{leaseId:string;runId:string;dispatchId:string;
  characterGuid:number;nativeGeneration:number;issuedAtMs:number;expiresAtMs:number}) {
  const r=DungeonPreparationReceiptSchema.parse(event.payload.dungeon_preparation_receipt);
  if(!isDungeonPreparationTerminal(event) || event.source.kind!=="native" || event.source.identity!=="worldserver.quest" ||
    event.authority!=="observed" || event.audience!=="self" || event.actor_soul_id!==event.soul_id ||
    event.actor_generation===null || r.boot_id!==event.source.boot_id || r.lease_id!==expected.leaseId ||
    r.run_id!==expected.runId || r.dispatch_id!==expected.dispatchId || r.character_guid!==expected.characterGuid ||
    r.native_generation!==expected.nativeGeneration || r.expires_at_ms!==expected.expiresAtMs ||
    r.observed_at_ms!==event.occurred_at_ms || event.payload.reason!==r.reason || event.payload.dungeon_id!==DEADMINES_LFG_DUNGEON_ID ||
    r.observed_at_ms<expected.issuedAtMs || r.queued_at_ms>0 &&
      (r.queued_at_ms<expected.issuedAtMs || r.queued_at_ms>=expected.expiresAtMs) ||
    r.phase==="expired" && r.observed_at_ms<expected.expiresAtMs ||
    r.phase==="preparation_ended" && r.observed_at_ms>=expected.expiresAtMs ||
    (event.kind==="dungeon.preparation.ended")!==(r.phase==="preparation_ended"))
    throw new Error("dungeon_preparation_terminal_scope_mismatch");
  return r;
}
