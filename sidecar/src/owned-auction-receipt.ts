import { z } from "zod";
import { AuctionCollectionWitnessSchema } from "./soul-runtime/auction-collection.ts";
import { resolveCoreDialect, type CoreDialectConfig } from "./core-dialect.ts";
import { auctionMailSubject, parseAuctionMailBody } from "./soul-runtime/auction-dialect.ts";

const uint = z.number().int().min(0).max(0xffffffff);
const id = uint.refine((n) => n > 0);
export const EarnedAuctionIntent = z.object({
  source: z.literal("native_loot_event"), owner: id, item: id,
  entry: z.literal(2589), count: z.number().int().min(1).max(20),
  bid: id, buyout: id, observed_at: id, attempt_at: id,
}).refine((r) => r.bid <= r.buyout && r.buyout <= 10000 &&
  r.attempt_at >= r.observed_at && r.attempt_at - r.observed_at <= 3600);
export const NativeListingReceipt = z.object({
  source: z.literal("native_listing_snapshot"), auction: id, owner: id,
  item: id, entry: id, count: id, bid: id, buyout: id,
  deposit: uint, observed_at: id,
});
export type ListingReceipt = z.infer<typeof NativeListingReceipt>;
export type AuctionRow = { id: number; itemguid: number; itemowner: number;
  startbid: number; buyoutprice: number; deposit: number };
export type ItemRow = { guid: number; owner_guid: number; itemEntry: number; count: number };
export type MailRow = { id: number; messageType: number; receiver: number;
  subject: string; body: string; money: number; deliver_time: number };
export type AuctionSnapshot = { now: number; auctions: AuctionRow[]; item: ItemRow | null;
  inventoryOwners: number[]; mails: MailRow[]; attachments: { mail_id: number; receiver: number; item_guid: number }[];
  sellerWalletCopper?: number | null; nowMs?: number };

// Read-only reconciliation. This never dispatches/retries transactions or treats
// balance changes, a handler return, or listing disappearance as sale evidence.
export function reconcileOwnedAuction(rawIntent: unknown, s: AuctionSnapshot, rawPrior?: unknown, rawCollection?: unknown,
  d: CoreDialectConfig = resolveCoreDialect()) {
  const intent = EarnedAuctionIntent.parse(rawIntent);
  const prior = rawPrior === undefined ? null : NativeListingReceipt.parse(rawPrior);
  const matches = (r: ListingReceipt) => r.owner === intent.owner && r.item === intent.item &&
    r.entry === intent.entry && r.count === intent.count && r.bid === intent.bid && r.buyout === intent.buyout;
  const itemMatches = s.item?.guid === intent.item && s.item.itemEntry === intent.entry && s.item.count === intent.count;
  if (prior && (!matches(prior) || prior.observed_at < intent.attempt_at || prior.observed_at > s.now))
    return { state: "evidence_conflict" as const };
  if (s.now < intent.attempt_at || s.auctions.length > 1 || s.inventoryOwners.length > 1 || s.attachments.length > 1 ||
      (s.inventoryOwners.length > 0 && s.attachments.length > 0))
    return { state: "evidence_conflict" as const };
  if (s.auctions.length === 1) {
    const a = s.auctions[0];
    if (!itemMatches || s.item?.owner_guid !== intent.owner || a.itemguid !== intent.item ||
      a.itemowner !== intent.owner || a.startbid !== intent.bid || a.buyoutprice !== intent.buyout ||
      s.inventoryOwners.length !== 0 || a.deposit < 0 || a.deposit > 1000 ||
      (prior && (a.id !== prior.auction || a.deposit !== prior.deposit)))
      return { state: "evidence_conflict" as const };
    const receipt = NativeListingReceipt.parse({ source: "native_listing_snapshot", auction: a.id,
      owner: intent.owner, item: intent.item, entry: intent.entry, count: intent.count,
      bid: intent.bid, buyout: intent.buyout, deposit: a.deposit, observed_at: s.now });
    return { state: "listing_verified" as const, receipt };
  }
  if (!prior) return { state: "unconfirmed" as const };
  const subject = (response: number) => auctionMailSubject(d, { entry: prior.entry, type: response, auction: prior.auction, count: prior.count });
  const mail = (response: number, receiver?: number) => s.mails.filter((m) =>
    m.messageType === 2 && m.subject === subject(response) && (receiver === undefined || m.receiver === receiver));
  const itemDelivered = (m: MailRow) => itemMatches && s.item?.owner_guid === m.receiver && m.deliver_time <= s.now &&
    (s.attachments.some((a) => a.mail_id === m.id && a.item_guid === prior.item && a.receiver === m.receiver) ||
      s.inventoryOwners.length === 1 && s.inventoryOwners[0] === m.receiver);
  const expired = mail(3, prior.owner);
  const successful = mail(2, prior.owner);
  const won = mail(1);
  if (expired.length > 0 && (successful.length > 0 || won.length > 0))
    return { state: "evidence_conflict" as const };
  if (expired.length === 1 && itemDelivered(expired[0])) return { state: "expired_return_verified" as const };
  if (successful.length !== 1 || won.length !== 1 || expired.length !== 0)
    return { state: "settlement_unconfirmed" as const };
  const seller = successful[0], buyer = won[0];
  // Native body (dialect-specific, see auction-dialect.ts): counterparty GUID,
  // bid, buyout and, for the seller's mail, deposit and auction-house cut.
  const soldBody = parseAuctionMailBody(d, "sold", seller.body, prior.entry),
    wonBody = parseAuctionMailBody(d, "won", buyer.body, prior.entry);
  if (!soldBody || !wonBody || soldBody.deposit === undefined || soldBody.cut === undefined ||
    (soldBody.quantity !== undefined && soldBody.quantity !== prior.count) ||
    (wonBody.quantity !== undefined && wonBody.quantity !== prior.count) || buyer.receiver === prior.owner || soldBody.other !== buyer.receiver ||
    wonBody.other !== prior.owner || soldBody.bid !== wonBody.bid || soldBody.bid < prior.bid ||
    soldBody.bid > prior.buyout || soldBody.buyout !== prior.buyout || wonBody.buyout !== prior.buyout ||
    soldBody.deposit !== prior.deposit || soldBody.cut > soldBody.bid)
    return { state: "evidence_conflict" as const };
  const proceeds = soldBody.bid + prior.deposit - soldBody.cut;
  if (!itemDelivered(buyer) || seller.deliver_time > s.now || proceeds <= 0)
    return { state: "settlement_unconfirmed" as const };
  if (rawCollection !== undefined) {
    const parsed = AuctionCollectionWitnessSchema.safeParse(rawCollection);
    if (!parsed.success) return { state: "evidence_conflict" as const };
    const w = parsed.data;
    const nowMs = s.nowMs ?? s.now * 1000;
    if (w.character_guid !== prior.owner || w.auction_id !== prior.auction || w.mail_id !== seller.id ||
        w.item_id !== prior.entry || w.quantity !== prior.count || w.buyer_character_guid !== buyer.receiver ||
        w.sale_copper !== soldBody.bid || w.buyout_copper !== prior.buyout ||
        w.deposit_returned_copper !== prior.deposit || w.fee_copper !== soldBody.cut ||
        w.collected_copper !== proceeds || w.observed_at_ms < Math.max(prior.observed_at, seller.deliver_time) * 1000 ||
        !Number.isSafeInteger(nowMs) || w.observed_at_ms > nowMs || nowMs - w.observed_at_ms > 300000)
      return { state: "evidence_conflict" as const };
    // A successful in-memory native handler is not necessarily a committed DB
    // transaction. Require the exact mail consumed and the saved wallet value.
    // If later spending obscures it, preserve uncertainty instead of guessing.
    if (seller.money !== 0 || s.sellerWalletCopper !== w.wallet_after_copper)
      return { state: "collection_persistence_unconfirmed" as const };
    return { state: "seller_wallet_collected" as const, auction: prior.auction, sale_copper: soldBody.bid,
      deposit_returned_copper: prior.deposit, fee_copper: soldBody.cut, seller_collected_copper: proceeds,
      native_collection: w, wallet_collection_verified: true as const,
      note: "Native collection and persisted wallet/mail verified; buyer need, funded purchase consent and complete economy lifecycle are not proven." };
  }
  if (seller.money !== proceeds) return { state: "settlement_unconfirmed" as const };
  return { state: "sale_mail_verified" as const, auction: prior.auction, sale_copper: soldBody.bid,
    seller_mail_id: seller.id, buyer_character_guid: buyer.receiver,
    deposit_returned_copper: prior.deposit, fee_copper: soldBody.cut, seller_mail_copper: proceeds,
    note: "Buyer item delivery and available seller proceeds verified; wallet collection and buyer demand are not proven." };
}
