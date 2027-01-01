// Model-agnostic Auction House listing-to-settlement attribution ledger.
// Watches real-character auction postings and resolved AH mail receipts (sold,
// expired, cancelled), excluding the built-in seed AuctionHouseBot account
// (2000000001), and emits structured AuctionOutcomeEvent payloads to any
// ExecutiveRouter implementing observeAuction().

import { pool } from "../db.ts";
import type { AuctionOutcomeEvent, ExecutiveRouter, SoulLifeV3 } from "./types.ts";

export const SEED_AHBOT_ACCOUNT_ID = 2000000001;
const MAX_TRACKED_AGE_SEC = 6 * 3600;
const MAIL_PAYOUT_DELAY_SEC = 3600;

export interface ParsedAuctionSubject {
  itemEntry: number;
  actionCode: number;
  auctionId: number;
  qty: number;
}

export interface ParsedAuctionSoldBody {
  bidderGuidLow: number;
  grossCopper: number;
  unitOrBuyout: number;
  depositCopper: number;
  ahCutCopper: number;
  buyerIsAhbot: boolean;
}

export interface TrackedAuctionListing {
  auctionId: number;
  houseId: number;
  sellerGuid: number;
  itemEntry: number;
  totalQty: number;
  remainingQty: number;
  unitPriceCopper: number;
  depositCopper: number;
  startTime: number;
  endTime: number;
  biasPctAtPost: number;
  listingsAtPost: number;
  scarcityAtPost: number;
  sellerLevel: number;
  sellerClassId: number;
}

export interface AuctionSqlExecutor {
  query(sql: string, params?: unknown[]): Promise<[unknown, unknown]>;
}

/** Parse TrinityCore AuctionHouse mail subject: "<itemEntry>:<prop>:<action>:<auctionId>:<qty>:..." */
export function parseAuctionMailSubject(subject: string | null | undefined): ParsedAuctionSubject | null {
  if (!subject || typeof subject !== "string") return null;
  const parts = subject.split(":");
  if (parts.length < 5) return null;
  const itemEntry = Number.parseInt(parts[0]!, 10);
  const actionCode = Number.parseInt(parts[2]!, 10);
  const auctionId = Number.parseInt(parts[3]!, 10);
  const qty = Number.parseInt(parts[4]!, 10);
  if (!Number.isFinite(itemEntry) || !Number.isFinite(actionCode) || !Number.isFinite(auctionId) || !Number.isFinite(qty)) {
    return null;
  }
  return { itemEntry, actionCode, auctionId: Math.max(0, auctionId), qty: Math.max(1, qty) };
}

/** Parse TrinityCore AuctionHouse sold mail body: "Player-70-00000005:<bid>:<buyoutOrUnit>:<deposit>:<cut>:0" */
export function parseAuctionSoldBody(body: string | null | undefined): ParsedAuctionSoldBody | null {
  if (!body || typeof body !== "string") return null;
  const parts = body.split(":");
  if (parts.length < 5) return null;
  const bidderToken = parts[0] ?? "";
  let bidderGuidLow = 0;
  const hexMatch = bidderToken.match(/([0-9A-Fa-f]+)$/);
  if (hexMatch) {
    bidderGuidLow = Number.parseInt(hexMatch[1]!, 16) || 0;
  }
  const grossCopper = Math.max(0, Number.parseInt(parts[1]!, 10) || 0);
  const unitOrBuyout = Math.max(0, Number.parseInt(parts[2]!, 10) || 0);
  const depositCopper = Math.max(0, Number.parseInt(parts[3]!, 10) || 0);
  const ahCutCopper = Math.max(0, Number.parseInt(parts[4]!, 10) || 0);
  // Seed AuctionHouseBot uses built-in low GUIDs 1..12 (account 2000000001).
  const buyerIsAhbot = bidderGuidLow > 0 && bidderGuidLow <= 12;
  return { bidderGuidLow, grossCopper, unitOrBuyout, depositCopper, ahCutCopper, buyerIsAhbot };
}

function safeSchemaName(raw: string | undefined): string {
  const s = (raw ?? "characters").trim();
  return /^[A-Za-z0-9_]+$/.test(s) ? s : "characters";
}

export class AuctionLedger {
  private readonly charsDb: string;
  private initialized = false;
  private lastAhId = 0;
  private lastMailId = 0;
  private readonly byAuctionId = new Map<number, TrackedAuctionListing>();
  private readonly bySellerItem = new Map<string, TrackedAuctionListing[]>();
  private liveDepthByItem = new Map<number, number>();
  private inFlight = false;

  public trackedPosts = 0;
  public soldCount = 0;
  public expiredCount = 0;
  public cancelledCount = 0;
  public sentCount = 0;

  constructor(
    private readonly dbProvider: () => AuctionSqlExecutor = () => pool() as unknown as AuctionSqlExecutor,
    charsDb?: string,
  ) {
    this.charsDb = safeSchemaName(charsDb ?? process.env.AI_MMO_CHARACTERS_DB);
  }

  private indexListing(rec: TrackedAuctionListing): void {
    if (this.byAuctionId.has(rec.auctionId)) return;
    this.byAuctionId.set(rec.auctionId, rec);
    const key = `${rec.sellerGuid}:${rec.itemEntry}`;
    const q = this.bySellerItem.get(key) ?? [];
    q.push(rec);
    this.bySellerItem.set(key, q);
    this.trackedPosts += 1;
  }

  private matchListing(sellerGuid: number, itemEntry: number, auctionId: number, qty: number): TrackedAuctionListing | null {
    if (auctionId > 0) {
      const exact = this.byAuctionId.get(auctionId);
      if (exact) {
        this.byAuctionId.delete(auctionId);
        const key = `${exact.sellerGuid}:${exact.itemEntry}`;
        const q = this.bySellerItem.get(key);
        if (q) {
          const rest = q.filter((x) => x.auctionId !== auctionId);
          if (rest.length > 0) this.bySellerItem.set(key, rest);
          else this.bySellerItem.delete(key);
        }
        return exact;
      }
    }
    const key = `${sellerGuid}:${itemEntry}`;
    const q = this.bySellerItem.get(key);
    if (!q || q.length === 0) return null;
    const head = q[0]!;
    head.remainingQty -= Math.max(1, qty);
    if (head.remainingQty <= 0) {
      q.shift();
      this.byAuctionId.delete(head.auctionId);
      if (q.length === 0) this.bySellerItem.delete(key);
    }
    return head;
  }

  private pruneOld(nowSec: number): void {
    const cutoff = nowSec - MAX_TRACKED_AGE_SEC;
    for (const [id, rec] of this.byAuctionId) {
      if (rec.startTime > 0 && rec.startTime < cutoff) {
        this.byAuctionId.delete(id);
      }
    }
    for (const [key, q] of this.bySellerItem) {
      const kept = q.filter((rec) => rec.startTime === 0 || rec.startTime >= cutoff);
      if (kept.length > 0) this.bySellerItem.set(key, kept);
      else this.bySellerItem.delete(key);
    }
  }

  private async refreshDepth(db: AuctionSqlExecutor): Promise<void> {
    const [rows] = await db.query(
      `SELECT ii.itemEntry AS itemEntry, COUNT(*) AS cnt
       FROM \`${this.charsDb}\`.auctionhouse ah
       JOIN \`${this.charsDb}\`.auction_items ai ON ai.auctionId = ah.id
       JOIN \`${this.charsDb}\`.item_instance ii ON ii.guid = ai.itemGuid
       GROUP BY ii.itemEntry`,
    );
    const next = new Map<number, number>();
    for (const r of rows as Array<{ itemEntry: number; cnt: number }>) {
      next.set(Number(r.itemEntry), Number(r.cnt));
    }
    this.liveDepthByItem = next;
  }

  private async ingestListings(
    db: AuctionSqlExecutor,
    lives: Map<number, SoulLifeV3>,
    sinceAhId: number,
    onNewListing?: (listing: TrackedAuctionListing) => void,
  ): Promise<void> {
    const [rows] = await db.query(
      `SELECT ah.id, ah.auctionHouseId, ah.owner, ah.buyoutOrUnitPrice, ah.deposit,
              ah.startTime, ah.endTime, ii.itemEntry, ii.count, c.level, c.class AS classId
       FROM \`${this.charsDb}\`.auctionhouse ah
       JOIN \`${this.charsDb}\`.auction_items ai ON ai.auctionId = ah.id
       JOIN \`${this.charsDb}\`.item_instance ii ON ii.guid = ai.itemGuid
       JOIN \`${this.charsDb}\`.characters c ON c.guid = ah.owner
       WHERE ah.id > ? AND c.account != ?
       ORDER BY ah.id ASC
       LIMIT 500`,
      [sinceAhId, SEED_AHBOT_ACCOUNT_ID],
    );
    for (const r of rows as Array<Record<string, unknown>>) {
      const auctionId = Number(r.id);
      if (auctionId > this.lastAhId) this.lastAhId = auctionId;
      const sellerGuid = Number(r.owner);
      const itemEntry = Number(r.itemEntry);
      const qty = Math.max(1, Number(r.count ?? 1));
      const life = lives.get(sellerGuid);
      const depth = this.liveDepthByItem.get(itemEntry) ?? 1;
      const rec: TrackedAuctionListing = {
        auctionId,
        houseId: Number(r.auctionHouseId ?? 1),
        sellerGuid,
        itemEntry,
        totalQty: qty,
        remainingQty: qty,
        unitPriceCopper: Math.max(0, Number(r.buyoutOrUnitPrice ?? 0)),
        depositCopper: Math.max(0, Number(r.deposit ?? 0)),
        startTime: Number(r.startTime ?? 0),
        endTime: Number(r.endTime ?? 0),
        biasPctAtPost: life?.lastAppliedBiasPct ?? 0,
        listingsAtPost: depth,
        scarcityAtPost: Number((1 / (1 + Math.max(0, depth))).toFixed(4)),
        sellerLevel: life?.lastLevel ?? Number(r.level ?? 1),
        sellerClassId: life?.classId ?? Number(r.classId ?? 1),
      };
      this.indexListing(rec);
      if (onNewListing) onNewListing(rec);
    }
  }

  async poll(
    lives: Map<number, SoulLifeV3>,
    router: ExecutiveRouter,
    onNewListing?: (listing: TrackedAuctionListing) => void,
  ): Promise<number> {
    if (this.inFlight) return 0;
    this.inFlight = true;
    try {
      const db = this.dbProvider();
      await this.refreshDepth(db);

      if (!this.initialized) {
        const [mRows] = await db.query(`SELECT COALESCE(MAX(id), 0) AS maxId FROM \`${this.charsDb}\`.mail`);
        const maxMail = Number(((mRows as Array<{ maxId: number }>)[0]?.maxId) ?? 0);
        this.lastMailId = maxMail;
        // Snapshot active real-bot listings currently on the AH so subsequent sales/expiries match cleanly
        await this.ingestListings(db, lives, 0);
        const [aRows] = await db.query(`SELECT COALESCE(MAX(id), 0) AS maxId FROM \`${this.charsDb}\`.auctionhouse`);
        const maxAh = Number(((aRows as Array<{ maxId: number }>)[0]?.maxId) ?? 0);
        if (maxAh > this.lastAhId) this.lastAhId = maxAh;
        this.initialized = true;
        return 0;
      }

      await this.ingestListings(db, lives, this.lastAhId, onNewListing);

      const [mailRows] = await db.query(
        `SELECT m.id, m.receiver, m.subject, m.body, m.money, m.deliver_time,
                c.level, c.class AS classId, UNIX_TIMESTAMP() AS now_ts
         FROM \`${this.charsDb}\`.mail m
         JOIN \`${this.charsDb}\`.characters c ON c.guid = m.receiver
         WHERE m.id > ? AND m.messageType = 2 AND c.account != ?
         ORDER BY m.id ASC
         LIMIT 500`,
        [this.lastMailId, SEED_AHBOT_ACCOUNT_ID],
      );

      let emitted = 0;
      let latestNowSec = Math.floor(Date.now() / 1000);
      for (const row of mailRows as Array<Record<string, unknown>>) {
        const mailId = Number(row.id);
        if (mailId > this.lastMailId) this.lastMailId = mailId;
        const nowSec = Number(row.now_ts ?? latestNowSec);
        latestNowSec = nowSec;

        const parsed = parseAuctionMailSubject(String(row.subject ?? ""));
        if (!parsed) continue;
        let outcome: "sold" | "expired" | "cancelled" | null = null;
        if (parsed.actionCode === 2) outcome = "sold";
        else if (parsed.actionCode === 3) outcome = "expired";
        else if (parsed.actionCode === 5) outcome = "cancelled";
        else continue;

        const sellerGuid = Number(row.receiver);
        const listing = this.matchListing(sellerGuid, parsed.itemEntry, parsed.auctionId, parsed.qty);
        const life = lives.get(sellerGuid);
        const soldBody = outcome === "sold" ? parseAuctionSoldBody(String(row.body ?? "")) : null;

        let grossCopper = 0;
        let netCopper = 0;
        let depositCopper = listing?.depositCopper ?? 0;
        let unitPriceCopper = listing?.unitPriceCopper ?? 0;
        let buyerIsAhbot = false;
        if (outcome === "sold") {
          const mailMoney = Math.max(0, Number(row.money ?? 0));
          grossCopper = soldBody && soldBody.grossCopper > 0 ? soldBody.grossCopper : mailMoney;
          const ahCut = soldBody ? soldBody.ahCutCopper : Math.floor(grossCopper * 0.05);
          netCopper = Math.max(0, grossCopper - ahCut);
          if (soldBody && soldBody.depositCopper > 0) depositCopper = soldBody.depositCopper;
          if (unitPriceCopper <= 0) {
            unitPriceCopper = soldBody && soldBody.unitOrBuyout > 0
              ? soldBody.unitOrBuyout
              : Math.floor(grossCopper / Math.max(1, parsed.qty));
          }
          buyerIsAhbot = soldBody?.buyerIsAhbot ?? false;
          this.soldCount += 1;
        } else if (outcome === "expired") {
          this.expiredCount += 1;
        } else {
          this.cancelledCount += 1;
        }

        const deliverTime = Number(row.deliver_time ?? nowSec);
        let timeToClearSec = 3600;
        if (listing && listing.startTime > 0) {
          if (outcome === "sold") {
            const saleTs = deliverTime > nowSec + 60 ? deliverTime - MAIL_PAYOUT_DELAY_SEC : nowSec;
            timeToClearSec = Math.max(1, Math.min(86400, saleTs - listing.startTime));
          } else if (outcome === "expired") {
            timeToClearSec = Math.max(1, Math.min(86400, (listing.endTime || nowSec) - listing.startTime));
          } else {
            timeToClearSec = Math.max(1, Math.min(86400, nowSec - listing.startTime));
          }
        } else if (outcome === "expired") {
          timeToClearSec = 7200;
        }

        const depth = listing?.listingsAtPost ?? (this.liveDepthByItem.get(parsed.itemEntry) ?? 1);
        const event: AuctionOutcomeEvent = {
          event_kind: "auction_outcome",
          outcome,
          mail_id: mailId,
          auction_id: parsed.auctionId > 0 ? parsed.auctionId : (listing?.auctionId ?? 0),
          seller_guid: sellerGuid,
          item_entry: parsed.itemEntry,
          qty: parsed.qty,
          gross_copper: grossCopper,
          net_copper: netCopper,
          unit_price_copper: unitPriceCopper,
          deposit_copper: depositCopper,
          bias_pct_at_post: listing ? listing.biasPctAtPost : (life?.lastAppliedBiasPct ?? 0),
          scarcity_at_post: listing ? listing.scarcityAtPost : Number((1 / (1 + Math.max(0, depth))).toFixed(4)),
          listings_at_post: depth,
          house_id: listing?.houseId ?? 1,
          time_to_clear_sec: timeToClearSec,
          buyer_is_ahbot: buyerIsAhbot,
          matched_listing: listing !== null,
          seller_level: listing?.sellerLevel ?? life?.lastLevel ?? Number(row.level ?? 1),
          seller_class_id: listing?.sellerClassId ?? life?.classId ?? Number(row.classId ?? 1),
        };

        if (router.observeAuction) {
          const ok = await router.observeAuction(event);
          if (ok) this.sentCount += 1;
        }
        emitted += 1;
      }

      this.pruneOld(latestNowSec);
      return emitted;
    } catch {
      return 0;
    } finally {
      this.inFlight = false;
    }
  }
}
