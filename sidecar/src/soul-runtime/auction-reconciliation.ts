import { z } from "zod";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { EarnedAuctionIntent, reconcileOwnedAuction, type AuctionSnapshot } from "../owned-auction-receipt.ts";
import { SoulLifeEventSchema } from "./continuous-life.ts";
import { AuctionListingOriginSchema } from './auction-listing.ts';
import { resolveCoreDialect, type CoreDialectConfig } from "../core-dialect.ts";
import { AUCTION_MAIL, auctionByItemSql, auctionMailSubject, normalizeAuctionRows } from "./auction-dialect.ts";

// The authenticated native producer supplies its durable pre-dispatch journal,
// not a listing/sale claim. All economic outcome data is read from native DB.
export const AuctionJournalSchema = z.string().min(1).max(2048).transform((raw, ctx) => {
  try { return JSON.parse(raw) as unknown; }
  catch { ctx.addIssue({ code: "custom", message: "invalid auction journal" }); return z.NEVER; }
}).pipe(z.object({ decision_id: z.string().uuid(), source: z.literal("native_loot_event"),
  owner: z.number().int().positive().max(0xffffffff), item: z.number().int().positive().max(0xffffffff),
  entry: z.literal(2589), count: z.number().int().min(1).max(20),
  bid: z.number().int().positive(), buyout: z.number().int().positive(),
  observed_at: z.number().int().positive(), attempt_at: z.number().int().positive(),
  money_before: z.number().int().nonnegative().max(0xffffffff),
  native_origin: AuctionListingOriginSchema.optional(),
}).strict()).refine(v => EarnedAuctionIntent.safeParse(v).success);
export type AuctionJournal = z.infer<typeof AuctionJournalSchema>;

/** Original independent accepted/claimed native opportunity, never new consent. */
export function auctionJournalMatches(j: AuctionJournal, row: Record<string, any>): boolean {
  try {
    const request = typeof row.request_json === "string" ? JSON.parse(row.request_json) : row.request_json;
    const result = typeof row.result_json === "string" ? JSON.parse(row.result_json) : row.result_json;
    const fields = typeof request?.snapshot === "string" ? request.snapshot.split("|") : [];
    const numeric = fields.slice(0, 9).map((v: string) => /^\d+$/.test(v) ? Number(v) : NaN);
    const [owner, item, count, bag, slot, observed, bid, buyout, money] = numeric;
    const facts = request?.economic_observation;
    return row.decision_id === j.decision_id && row.character_guid === j.owner && row.player_guid === j.owner &&
      request.character_guid === j.owner && request.player_guid === j.owner && request.channel === "activity" &&
      result.choice === "accept" && result.action === "list_auction" && ["claimed", "observed"].includes(row.state) &&
      ["issued", "unknown"].includes(result.dispatch_outcome) && fields.length >= 11 &&
      numeric.length === 9 && numeric.every(Number.isSafeInteger) && bag >= 0 && slot >= 0 &&
      owner === j.owner && item === j.item && count === j.count && observed === j.observed_at &&
      bid === j.bid && buyout === j.buyout && money === j.money_before &&
      facts?.source === "native_loot_and_inventory" && facts.item_id === j.entry && facts.stack_count === j.count &&
      facts.wallet_copper === j.money_before && facts.retained_count >= 2 &&
      Number.isSafeInteger(row.created_seconds) && j.attempt_at >= row.created_seconds &&
      j.attempt_at <= row.created_seconds + 345;
  } catch { return false; }
}

export async function readAuctionSnapshot(db: Pick<PoolConnection, "execute">,
  j: AuctionJournal, prior?: { auction: number }, d: CoreDialectConfig = resolveCoreDialect()): Promise<AuctionSnapshot> {
  const c = d.schemas.characters;
  const query = async (sql: string, args: (string | number)[] = []) => (await db.execute<RowDataPacket[]>(sql, args))[0];
  const clock = await query("SELECT UNIX_TIMESTAMP(NOW()) now_seconds, CAST(UNIX_TIMESTAMP(NOW(3))*1000 AS UNSIGNED) now_ms");
  const auctions = normalizeAuctionRows(d, await query(auctionByItemSql(d), [j.item]));
  const items = await query(`SELECT guid,owner_guid,itemEntry,count FROM ${c}.item_instance WHERE guid=?`, [j.item]);
  const inventory = await query(`SELECT guid FROM ${c}.character_inventory WHERE item=? LIMIT 2`, [j.item]);
  const wallet = await query(`SELECT money FROM ${c}.characters WHERE guid=?`, [j.owner]);
  // No broad mail read, public text or mail bodies leave the reconciliation.
  const subjects = prior ? [AUCTION_MAIL.won, AUCTION_MAIL.sold, AUCTION_MAIL.expired]
    .map(type => auctionMailSubject(d, { entry: j.entry, type, auction: prior.auction, count: j.count })) : [];
  const mails = subjects.length ? await query(`SELECT id,messageType,receiver,subject,body,money,deliver_time
    FROM ${c}.mail WHERE messageType=2 AND subject IN (?,?,?) LIMIT 8`, subjects) : [];
  const attachments = await query(`SELECT mail_id,receiver,item_guid FROM ${c}.mail_items WHERE item_guid=? LIMIT 2`, [j.item]);
  return { now: Number(clock[0]?.now_seconds), auctions: auctions as any, item: (items[0] ?? null) as any,
    inventoryOwners: inventory.map(r => Number(r.guid)), mails: mails as any, attachments: attachments as any,
    sellerWalletCopper: wallet.length === 1 ? Number(wallet[0].money) : null,
    nowMs: clock[0]?.now_ms === undefined ? undefined : Number(clock[0].now_ms) };
}

export function auctionOutcomeEvent(soulId: number, journal: AuctionJournal,
  outcome: ReturnType<typeof reconcileOwnedAuction>, observedMs: number, priorAuctionId?: number) {
  if (!["listing_verified", "sale_mail_verified", "seller_wallet_collected", "expired_return_verified"].includes(outcome.state)) return null;
  if (outcome.state === "expired_return_verified" && (!Number.isSafeInteger(priorAuctionId) || priorAuctionId! < 1))
    throw new Error("auction_return_requires_original_listing");
  // Historical authority receipt projection: never invent a current body epoch.
  return SoulLifeEventSchema.parse({ event_id: crypto.randomUUID(), soul_id: soulId,
    source: { kind: "system", identity: "authority.auction", boot_id: journal.decision_id },
    dedupe_key: `auction:${journal.decision_id}:${outcome.state}`, kind: `auction.${outcome.state}`,
    actor_soul_id: soulId, actor_generation: null,
    occurred_at_ms: outcome.state === "seller_wallet_collected" ? outcome.native_collection.observed_at_ms : observedMs,
    observed_at_ms: observedMs,
    audience: "self", authority: "observed", payload_version: 1,
    payload: { authority_decision_id: journal.decision_id, phase: outcome.state,
      item_id: journal.entry, quantity: journal.count,
      auction_id: outcome.state === "listing_verified" ? outcome.receipt.auction :
        outcome.state === "sale_mail_verified" || outcome.state === "seller_wallet_collected" ? outcome.auction : priorAuctionId,
      ...(outcome.state === "sale_mail_verified" ? { sale_copper: outcome.sale_copper,
        deposit_returned_copper: outcome.deposit_returned_copper, fee_copper: outcome.fee_copper,
        seller_mail_copper: outcome.seller_mail_copper } : {}),
      ...(outcome.state === "seller_wallet_collected" ? { native_collection: outcome.native_collection,
        sale_copper: outcome.sale_copper, deposit_returned_copper: outcome.deposit_returned_copper,
        fee_copper: outcome.fee_copper, seller_collected_copper: outcome.seller_collected_copper } : {}),
      wallet_collection_verified: outcome.state === "seller_wallet_collected", full_economy_lifecycle_certified: false,
      available_adapters: [], fresh_choice_required: true },
  });
}
