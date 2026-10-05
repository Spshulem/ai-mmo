import {z} from "zod";
import type {SoulLifeEvent} from "./continuous-life.ts";

const time=z.number().int().safe().nonnegative();
const reasons={
  encounter_ended:["native_exact_target_defeated"],
  denied:["native_encounter_admission_denied"],cancelled:["native_cancelled"],
  expired:["encounter_lease_expired"],failed:["native_encounter_scope_changed",
    "native_encounter_replay_unavailable","native_encounter_replay_uncertain",
    "native_encounter_readiness_changed","native_encounter_consume_denied","native_encounter_path_unavailable"],
} as const;
export const DungeonEncounterReceiptSchema=z.object({
  lease_id:z.string().uuid(),encounter_id:z.string().uuid(),dispatch_id:z.string().uuid(),boot_id:z.string().uuid(),
  character_guid:z.number().int().positive().max(0xffffffff),native_generation:time.refine(n=>n>0),
  actor_generation:time,expires_at_ms:time,observed_at_ms:time,
  phase:z.enum(["encounter_ended","denied","cancelled","expired","failed"]),reason:z.string(),
  evidence_source:z.literal("native_encounter_owner_bridge"),gameplay_completion_observed:z.literal(false),
  defeat:z.object({action_id:z.string().uuid(),spell_id:z.number().int().min(0).max(0xffffffff),
    target_guid:z.string().regex(/^[0-9a-f]{16}$/).refine(s=>s!=="0000000000000000"),
    target_entry:z.number().int().positive().max(0xffffffff),observed_at_ms:time,
    evidence_source:z.literal("native_unit_kill_action")}).strict().nullable().default(null),
}).strict().superRefine((r,ctx)=>{
  if(!(reasons[r.phase] as readonly string[]).includes(r.reason)||
      (r.phase==="encounter_ended")!==(r.defeat!==null)||
      r.defeat&&(r.defeat.observed_at_ms!==r.observed_at_ms||r.observed_at_ms>=r.expires_at_ms)||
      r.phase==="expired"&&r.observed_at_ms<r.expires_at_ms)
    ctx.addIssue({code:z.ZodIssueCode.custom,message:"encounter_terminal_evidence_mismatch"});
});
export const isDungeonEncounterTerminal=(e:SoulLifeEvent)=>
  ["dungeon.encounter.ended","dungeon.encounter.failed"].includes(e.kind);
export function validateDungeonEncounterTerminal(e:SoulLifeEvent,scope:{leaseId:string;encounterId:string;
  dispatchId:string;characterGuid:number;nativeGeneration:number;actorGeneration:number;
  targetGuid:string;targetEntry:number;issuedAtMs:number;expiresAtMs:number}){
  const r=DungeonEncounterReceiptSchema.parse(e.payload.dungeon_encounter_receipt);
  if(!isDungeonEncounterTerminal(e)||e.source.kind!=="native"||e.source.identity!=="worldserver.quest"||
      e.audience!=="self"||e.authority!=="observed"||e.actor_soul_id!==e.soul_id||
      e.actor_generation!==scope.actorGeneration||r.actor_generation!==scope.actorGeneration||
      e.source.boot_id!==r.boot_id||e.payload.execution_lease_id!==r.lease_id||e.payload.reason!==r.reason||
      r.lease_id!==scope.leaseId||r.encounter_id!==scope.encounterId||r.dispatch_id!==scope.dispatchId||
      r.character_guid!==scope.characterGuid||r.native_generation!==scope.nativeGeneration||
      r.expires_at_ms!==scope.expiresAtMs||r.observed_at_ms!==e.occurred_at_ms||r.observed_at_ms<scope.issuedAtMs||
      (e.kind==="dungeon.encounter.ended")!==(r.phase==="encounter_ended")||
      r.defeat&&(r.defeat.target_guid!==scope.targetGuid||r.defeat.target_entry!==scope.targetEntry))
    throw new Error("dungeon_encounter_terminal_scope_mismatch");
  return r;
}
