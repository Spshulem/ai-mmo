// Core-dialect auction house + auction mail layer for owned auctions.
//
// acore (AzerothCore 3.3.5): characters.auctionhouse(id,houseid,itemguid,
// itemowner,buyoutprice,time,buyguid,lastbid,startbid,deposit), one item per
// auction. Mail subject "entry:0:response:auctionId:count"; body
// "hexGuid:bid:buyout:deposit:cut:delay:eta" (won and successful alike).
//
// forever (TrinityCore master, Classic 1.60): characters.auctionhouse(id,
// auctionHouseId,owner,bidder,minBid,buyoutOrUnitPrice,deposit,bidAmount,
// startTime,endTime,serverFlags) + auction_items(auctionId,itemGuid) +
// auction_bidders. Stackable items are commodity listings: minBid=0 and
// buyoutOrUnitPrice is a per-unit price. AuctionHouseMgr.cpp:469-489:
//   subject  "{item}:0:{type}:{auctionId}:{count}:{petSpecies}:0:0:0:0:{context}:{nBonus}:{bonus...}"
//            (commodity Won/Sold mails carry auctionId 0)
//   won      "{Player-realm-HEX}:{bid}:{buyout}:0"         commodity: buyout field = quantity
//   sold     "{Player-realm-HEX}:{bid}:{buyout}:{deposit}:{cut}:0"  commodity: buyout field = quantity
//   invoice  "{guid}:{bid}:{buyout}:{deposit}:{cut}:{delay}:{eta}:0"
// Everything downstream consumes the acore row/receipt shape, so readers
// normalize Forever rows into it here.

import type { RowDataPacket } from "mysql2/promise";
import { carriedBag0SlotSql, type CoreDialectConfig } from "../core-dialect.ts";

/** AuctionMailType / AuctionHouseResponse values shared by both cores. */
export const AUCTION_MAIL = { won: 1, sold: 2, expired: 3 } as const;

/** Forever stackable entries the owned-auction trials use (Linen Cloth). */
const FOREVER_COMMODITY_ITEMS = new Set([2589]);
export const isForeverCommodity = (entry: number) => FOREVER_COMMODITY_ITEMS.has(entry);

export function auctionMailSubject(d: CoreDialectConfig,
  m: { entry: number; type: number; auction: number; count: number }): string {
  if (d.dialect !== "forever") return `${m.entry}:0:${m.type}:${m.auction}:${m.count}`;
  const commodityMail = isForeverCommodity(m.entry) && (m.type === AUCTION_MAIL.won || m.type === AUCTION_MAIL.sold);
  return `${m.entry}:0:${m.type}:${commodityMail ? 0 : m.auction}:${m.count}:0:0:0:0:0:0:0:`;
}

export type AuctionMailBody = { other: number; bid: number; buyout: number; deposit?: number; cut?: number; quantity?: number };
const u32 = (n: number) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff;
const guidLow = (raw: number) => Number.isSafeInteger(raw) && raw >= 1 && raw <= 0xffffffff ? raw : null;

/** Parses a Player GUID as written by each core into its low (db) guid. */
export function parseMailGuid(d: CoreDialectConfig, text: string): number | null {
  const t = text.trim();
  if (d.dialect !== "forever") {
    return /^[\da-fA-F]{1,16}$/.test(t) ? guidLow(Number(BigInt(`0x${t}`))) : null;
  }
  // ObjectGuid::ToString for HighGuid::Player, no subtype: "Player-<realm dec>-<low hex, 8+ digits>".
  const m = /^Player-(\d{1,10})-([\dA-Fa-f]{8,16})$/.exec(t);
  return m ? guidLow(Number(BigInt(`0x${m[2]}`))) : null;
}

/**
 * Normalized auction mail body. acore: all 7 fields for won and sold.
 * forever: won carries no deposit/cut; commodity bodies report quantity in
 * the buyout slot, so the normalized buyout is the (always buyout) total.
 */
export function parseAuctionMailBody(d: CoreDialectConfig, kind: "won" | "sold", body: string,
  entry: number, maxDigits?: 10): AuctionMailBody | null {
  const parts = String(body ?? "").split(":");
  if (d.dialect !== "forever") {
    const digits = maxDigits ? /^\d{1,10}$/ : /^\d+$/;
    if (parts.length !== 7 || parts.slice(1).some(p => !digits.test(p))) return null;
    const other = parseMailGuid(d, parts[0]!);
    const v = parts.slice(1).map(Number);
    if (other === null || !v.every(u32)) return null;
    return { other, bid: v[0]!, buyout: v[1]!, deposit: v[2]!, cut: v[3]! };
  }
  const expected = kind === "won" ? 4 : 6;
  if (parts.length !== expected || parts[expected - 1] !== "0" ||
      parts.slice(1, -1).some(p => !/^\d{1,10}$/.test(p))) return null;
  const other = parseMailGuid(d, parts[0]!);
  const v = parts.slice(1, -1).map(Number);
  if (other === null || !v.every(u32)) return null;
  const commodity = isForeverCommodity(entry);
  const base = commodity ? { other, bid: v[0]!, buyout: v[0]!, quantity: v[1]! } : { other, bid: v[0]!, buyout: v[1]! };
  return kind === "won" ? base : { ...base, deposit: v[2]!, cut: v[3]! };
}

const foreverAuctionSelect = (c: string) => `SELECT a.id,ai.itemGuid itemguid,a.owner itemowner,a.minBid min_bid,
    a.buyoutOrUnitPrice buyout_or_unit_price,a.deposit,a.bidder buyguid,a.bidAmount lastbid,a.endTime time,
    (SELECT COUNT(*) FROM ${c}.auction_items n WHERE n.auctionId=a.id) item_stacks,
    (SELECT COALESCE(SUM(ii.count),0) FROM ${c}.auction_items n JOIN ${c}.item_instance ii ON ii.guid=n.itemGuid
      WHERE n.auctionId=a.id) item_count
    FROM ${c}.auctionhouse a JOIN ${c}.auction_items ai ON ai.auctionId=a.id`;

/** Listing reader by item guid (reconciliation). */
export function auctionByItemSql(d: CoreDialectConfig): string {
  const c = d.schemas.characters;
  return d.dialect === "forever" ? `${foreverAuctionSelect(c)} WHERE ai.itemGuid=? LIMIT 2`
    : `SELECT id,itemguid,itemowner,startbid,buyoutprice,deposit FROM ${c}.auctionhouse WHERE itemguid=? LIMIT 2`;
}

/** Listing reader by auction id or item guid (purchase). */
export function auctionByIdOrItemSql(d: CoreDialectConfig): string {
  const c = d.schemas.characters;
  return d.dialect === "forever" ? `${foreverAuctionSelect(c)} WHERE a.id=? OR ai.itemGuid=? LIMIT 3`
    : `SELECT id,itemguid,itemowner,buyoutprice,buyguid,lastbid,time FROM ${c}.auctionhouse WHERE id=? OR itemguid=? LIMIT 3`;
}

/**
 * Forever row -> acore row shape. Commodity listings (minBid 0) become a
 * buyout-only listing priced unit*count. A multi-stack posting has no single
 * item identity, so its itemguid is reported as 0 and never matches.
 */
export function normalizeAuctionRows(d: CoreDialectConfig, rows: RowDataPacket[] | Record<string, any>[]) {
  if (d.dialect !== "forever") return rows;
  return rows.map(r => {
    const minBid = Number(r.min_bid), unit = Number(r.buyout_or_unit_price), count = Number(r.item_count);
    const commodity = minBid === 0;
    const price = commodity ? unit * count : unit;
    return { id: Number(r.id), itemguid: Number(r.item_stacks) === 1 ? Number(r.itemguid) : 0,
      itemowner: Number(r.itemowner), startbid: commodity ? price : minBid, buyoutprice: price,
      deposit: Number(r.deposit), buyguid: Number(r.buyguid), lastbid: Number(r.lastbid), time: Number(r.time) };
  });
}

/** Units of `entry` in the backpack and equipped bags (not equipment/bank). */
export function carriedUnitsSql(d: CoreDialectConfig): string {
  const c = d.schemas.characters, l = d.inventory;
  return `SELECT COALESCE(SUM(t.count),0) carried_count FROM ${c}.character_inventory i
    JOIN ${c}.item_instance t ON t.guid=i.item AND t.owner_guid=i.guid AND t.itemEntry=2589
    LEFT JOIN ${c}.character_inventory b ON b.item=i.bag AND b.guid=i.guid
    WHERE i.guid=? AND ((i.bag=0 AND i.slot>=${l.backpackStart} AND i.slot<${l.backpackEnd}) OR
      (i.bag<>0 AND b.bag=0 AND b.slot>=${l.bagSlotStart} AND b.slot<${l.bagSlotEnd}))`;
}

/** Item custody counted like Player::GetItemCount(item,false) (material trade). */
export function persistedItemCountSql(d: CoreDialectConfig, schema: string): string {
  const l = d.inventory;
  return `SELECT ii.guid,ii.count,ii.owner_guid
    FROM \`${schema}\`.character_inventory ci JOIN \`${schema}\`.item_instance ii ON ii.guid=ci.item
    LEFT JOIN \`${schema}\`.character_inventory bag ON bag.guid=ci.guid AND bag.item=ci.bag AND bag.bag=0
    WHERE ci.guid=? AND ii.itemEntry=? AND (
      (ci.bag=0 AND (${carriedBag0SlotSql(l, "ci.slot")}))
      OR (ci.bag<>0 AND bag.slot>=${l.bagSlotStart} AND bag.slot<${l.bagSlotEnd})) FOR SHARE`;
}
