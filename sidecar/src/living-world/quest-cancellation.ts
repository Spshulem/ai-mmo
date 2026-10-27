import {z} from "zod";

const id=z.number().int().positive().max(0xffffffff);
const uuid=z.string().uuid();
export const QuestCancellationIntent=z.object({
  cancellation_id:uuid,commitment_id:uuid,boot_id:uuid,
  expected_version:z.number().int().nonnegative().safe(),
  soul_id:id,character_guid:id,generation:z.number().int().nonnegative().safe(),
  quest_id:id,group_id:id,issued_ms:z.number().int().positive().safe(),
  expires_ms:z.number().int().positive().safe(),
}).strict().refine(v=>v.expires_ms>v.issued_ms&&v.expires_ms-v.issued_ms<=30000);

export const QuestCancellationReceipt=z.object({
  format:z.literal("native-quest-cancellation-v1"),
  cancellation_id:uuid,commitment_id:uuid,boot_id:uuid,
  expected_version:z.number().int().nonnegative().safe(),
  soul_id:id,character_guid:id,generation:z.number().int().nonnegative().safe(),
  quest_id:id,group_id:id,observed_ms:z.number().int().positive().safe(),
  result:z.enum(["cancelled","already_clear","different_objective","protected","group_changed","stale","capacity","identity_changed"]),
  pending_focus_commands:z.number().int().nonnegative().max(10000).optional(),
  tagged_focus_revoked:z.boolean().optional(),
  selected_quest_id:z.number().int().nonnegative().max(0xffffffff),
}).strict();

/** Validate an exact native acknowledgement, not chat or a cached objective.
 * No dispatch, group release or reservation mutation is authorized by this
 * helper alone. The caller must authenticate provenance and revalidate the
 * durable commitment/current native session inside the settlement transaction.
 */
export function validateQuestCancellation(intent:unknown,receipt:unknown,now:number){
  const i=QuestCancellationIntent.safeParse(intent),r=QuestCancellationReceipt.safeParse(receipt);
  if(!i.success||!r.success||!Number.isSafeInteger(now))return {acknowledged:false as const,reason:"invalid"};
  const request=i.data,ack=r.data;
  for(const key of ["cancellation_id","commitment_id","boot_id","expected_version","soul_id","character_guid","generation","quest_id","group_id"] as const){
    if(request[key]!==ack[key])return {acknowledged:false as const,reason:"identity_changed"};
  }
  if(now>request.expires_ms||now<request.issued_ms||ack.observed_ms<request.issued_ms||ack.observed_ms>now||now-ack.observed_ms>5000)
    return {acknowledged:false as const,reason:"stale"};
  if(!["cancelled","already_clear"].includes(ack.result)||ack.selected_quest_id!==0||
      (ack.pending_focus_commands!==0&&ack.tagged_focus_revoked!==true))
    return {acknowledged:false as const,reason:"native_not_clear"};
  return {acknowledged:true as const,result:ack.result,completion_certified:false as const};
}
