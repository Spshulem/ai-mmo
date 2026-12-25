import {z} from "zod";
import {QuestCancellationIntent,QuestCancellationReceipt} from "./quest-cancellation.ts";
const hash=z.string().regex(/^[a-f0-9]{64}$/);
export const CancellationRequest=z.object({cancellation_id:z.string().uuid(),commitment_id:z.string().uuid(),
  boot_id:z.string().uuid(),soul_id:z.number().int().positive().max(0xffffffff),
  expected_version:z.number().int().nonnegative().safe()}).strict();
export const StoredCancellationIntent=z.object({format:z.literal("quest-cancellation-intent-v1"),request:CancellationRequest,
  intent:QuestCancellationIntent,terms_hash:hash}).strict();
export const StoredCancellationAck=z.object({format:z.literal("quest-cancellation-ack-v1"),request:CancellationRequest,
  intent_hash:hash,receipt:QuestCancellationReceipt}).strict();
