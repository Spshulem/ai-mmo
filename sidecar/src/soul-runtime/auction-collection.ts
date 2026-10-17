import { z } from "zod";

const uint = z.number().int().min(0).max(0xffffffff);
const positive = uint.refine(n => n > 0);
const time = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
export const AuctionCollectionWitnessSchema = z.object({
  format: z.literal("native-auction-collection-v1"),
  evidence_source: z.literal("native_mail_take_money"),
  boot_id: z.string().uuid(), character_guid: positive,
  actor_generation: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER), native_generation: time,
  observed_at_ms: time, mail_id: positive, auction_id: positive,
  item_id: z.literal(2589), quantity: z.number().int().min(1).max(20),
  buyer_character_guid: positive, sale_copper: positive, buyout_copper: positive,
  deposit_returned_copper: uint, fee_copper: uint, collected_copper: positive,
  wallet_before_copper: uint, wallet_after_copper: uint, durability_verified: z.literal(false),
  collection_decision_id: z.string().uuid().optional(), collection_snapshot: z.string().min(1).max(1000).optional(),
}).strict().refine(w => w.sale_copper <= w.buyout_copper && w.buyout_copper <= 10000 &&
  w.deposit_returned_copper <= 1000 && w.fee_copper <= w.sale_copper &&
  w.sale_copper + w.deposit_returned_copper - w.fee_copper === w.collected_copper &&
  w.wallet_before_copper + w.collected_copper === w.wallet_after_copper &&
  w.character_guid !== w.buyer_character_guid &&
  Boolean(w.collection_decision_id) === Boolean(w.collection_snapshot), "inconsistent native collection");
export type AuctionCollectionWitness = z.infer<typeof AuctionCollectionWitnessSchema>;

/** Current native reader identity, not the old listing's body epoch. Collection
 * is a new event. It never retroactively supplies consent or a buyer's need. */
export function validateCollectionContext(w: AuctionCollectionWitness, context: {
  boot: string; body: number; generation: number; online: boolean; actorObservedMs: number; nowMs: number;
}) {
  if (w.boot_id !== context.boot || w.character_guid !== context.body || w.actor_generation !== context.generation ||
      !context.online || !Number.isSafeInteger(context.nowMs) || !Number.isSafeInteger(context.actorObservedMs) ||
      context.actorObservedMs > context.nowMs || context.nowMs - context.actorObservedMs > 120000 ||
      w.observed_at_ms > context.nowMs || context.nowMs - w.observed_at_ms > 300000)
    throw new Error("auction_collection_actor_not_current");
  return w;
}
