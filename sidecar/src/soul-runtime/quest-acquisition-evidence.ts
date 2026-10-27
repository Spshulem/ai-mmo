import { z } from "zod";

const stages=["admitted_not_executed","action_entered","giver_unavailable","approach_requested",
  "interaction_ready","accept_called","accept_rejected","accepted"] as const;
const time=z.number().int().safe().positive();
const id=z.number().int().min(0).max(0xffffffff);
const traceSchema=z.object({lease_id:z.string().uuid(),quest_id:id.min(1),expires_at_ms:time,
  observed_at_ms:time,stage:z.enum(stages),giver_guid:id,giver_entry:id,
  distance_milliyards:z.number().int().min(-1).max(100_000_000),
  counts:z.array(z.number().int().min(0).max(65535)).length(8),
}).strict();

/** A historical native diagnostic, not an acceptance event or execution permission. */
export function questAcquisitionEvidence(value:unknown,binding:{leaseId:string;questId:number;
  issuedAtMs:number;expiresAtMs:number;terminalAtMs:number}) {
  const result=traceSchema.safeParse(value);
  if(!result.success)return null;
  const r=result.data;
  if(r.lease_id!==binding.leaseId||r.quest_id!==binding.questId||r.expires_at_ms!==binding.expiresAtMs||
    !Number.isSafeInteger(binding.issuedAtMs)||!Number.isSafeInteger(binding.terminalAtMs)||
    r.observed_at_ms<binding.issuedAtMs||r.observed_at_ms>=binding.expiresAtMs||
    r.observed_at_ms>binding.terminalAtMs||r.counts[0]!==1||r.counts[7]! > 1||
    r.counts[stages.indexOf(r.stage)]! < 1||(r.counts[7]===1&&r.stage!=="accepted")||
    (r.giver_guid===0)!==(r.giver_entry===0)||(r.giver_guid===0&&r.distance_milliyards!==-1))return null;
  return {source:"native_acquisition_execution_trace" as const,stage:r.stage,observed_at_ms:r.observed_at_ms,
    action_entries:r.counts[1]!,giver_unavailable_checks:r.counts[2]!,approach_requests:r.counts[3]!,
    interaction_ready_checks:r.counts[4]!,accept_calls:r.counts[5]!,accept_rejections:r.counts[6]!,
    native_status_became_held:r.counts[7]===1,giver_guid:r.giver_guid,giver_entry:r.giver_entry,
    distance_milliyards:r.distance_milliyards,gameplay_completion_observed:false as const};
}
