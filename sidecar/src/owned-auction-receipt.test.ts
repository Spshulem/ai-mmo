import { expect, test } from "bun:test";
import { reconcileOwnedAuction, type AuctionSnapshot } from "./owned-auction-receipt.ts";

const intent = { source: "native_loot_event", owner: 10, item: 20, entry: 2589, count: 2,
  bid: 40, buyout: 80, observed_at: 1000, attempt_at: 1100 };
const listing = (): AuctionSnapshot => ({ now: 1200,
  auctions: [{ id: 30, itemguid: 20, itemowner: 10, startbid: 40, buyoutprice: 80, deposit: 10 }],
  item: { guid: 20, owner_guid: 10, itemEntry: 2589, count: 2 }, inventoryOwners: [], mails: [], attachments: [] });
const receipt = reconcileOwnedAuction(intent, listing()).receipt!;
const sale = (): AuctionSnapshot => ({ ...listing(), now: 5000, auctions: [],
  item: { guid: 20, owner_guid: 11, itemEntry: 2589, count: 2 },
  mails: [
    { id: 40, messageType: 2, receiver: 11, subject: "2589:0:1:30:2", body: "               a:80:80:0:0:0:0", money: 0, deliver_time: 1300 },
    { id: 41, messageType: 2, receiver: 10, subject: "2589:0:2:30:2", body: "               b:80:80:10:4:0:0", money: 86, deliver_time: 4900 },
  ], attachments: [{ mail_id: 40, receiver: 11, item_guid: 20 }] });

test("native listing requires exact owned earned item and inventory removal", () => {
  expect(reconcileOwnedAuction(intent, listing()).state).toBe("listing_verified");
  for (const mutate of [
    (s: AuctionSnapshot) => { s.inventoryOwners = [10]; },
    (s: AuctionSnapshot) => { s.item!.count = 3; },
    (s: AuctionSnapshot) => { s.auctions[0].itemowner = 11; },
    (s: AuctionSnapshot) => { s.auctions.push(s.auctions[0]); },
  ]) { const s = listing(); mutate(s); expect(reconcileOwnedAuction(intent, s).state).toBe("evidence_conflict"); }
});
test("disappearance and a submission intent are never sale receipts", () => {
  const s = { ...listing(), auctions: [] };
  expect(reconcileOwnedAuction(intent, s).state).toBe("unconfirmed");
  expect(reconcileOwnedAuction(intent, s, receipt).state).toBe("settlement_unconfirmed");
});
test("sale reconciles native buyer item and available seller mail, not wallet collection", () => {
  expect(reconcileOwnedAuction(intent, sale(), receipt)).toMatchObject({ state: "sale_mail_verified",
    sale_copper: 80, deposit_returned_copper: 10, fee_copper: 4, seller_mail_copper: 86 });
  const s = sale(); s.attachments = []; s.inventoryOwners = [11];
  expect(reconcileOwnedAuction(intent, s, receipt).state).toBe("sale_mail_verified");
});
test("delayed, collected, mismatched, duplicate and forged mail fail closed", () => {
  const mutations = [
    (s: AuctionSnapshot) => { s.mails[1].money = 0; },
    (s: AuctionSnapshot) => { s.mails[1].money = 85; },
    (s: AuctionSnapshot) => { s.mails[1].deliver_time = 6000; },
    (s: AuctionSnapshot) => { s.mails[0].messageType = 0; },
    (s: AuctionSnapshot) => { s.mails[0].subject = "2589:0:1:31:2"; },
    (s: AuctionSnapshot) => { s.mails[1].body = "b:80:80:20:4:0:0"; },
    (s: AuctionSnapshot) => { s.item!.owner_guid = 12; },
    (s: AuctionSnapshot) => { s.attachments = []; },
    (s: AuctionSnapshot) => { s.mails.push(s.mails[1]); },
  ];
  for (const mutate of mutations) { const s = sale(); mutate(s);
    expect(reconcileOwnedAuction(intent, s, receipt).state).not.toBe("sale_mail_verified"); }
});
test("expiration is returned inventory, not an earned sale", () => {
  const s = sale(); s.item!.owner_guid = 10;
  s.mails = [{ ...s.mails[0], receiver: 10, subject: "2589:0:3:30:2" }];
  s.attachments[0].receiver = 10;
  expect(reconcileOwnedAuction(intent, s, receipt).state).toBe("expired_return_verified");
});
test("replaying observations is pure and stale evidence is rejected", () => {
  const s = sale(), before = JSON.stringify(s);
  for (let n = 0; n < 100; n++) expect(reconcileOwnedAuction(intent, s, receipt).state).toBe("sale_mail_verified");
  expect(JSON.stringify(s)).toBe(before);
  expect(reconcileOwnedAuction(intent, s, { ...receipt, item: 99 }).state).toBe("evidence_conflict");
  expect(() => reconcileOwnedAuction({ ...intent, source: "generated_dialogue" }, s)).toThrow();
});

test("contradictory item custody and simultaneous expiry/sale cannot certify an outcome", () => {
  for (const mutate of [
    (s: AuctionSnapshot) => { s.inventoryOwners = [11]; },
    (s: AuctionSnapshot) => { s.attachments.push({ ...s.attachments[0] }); },
    (s: AuctionSnapshot) => { s.attachments = []; s.inventoryOwners = [11, 11]; },
    (s: AuctionSnapshot) => {
      s.item!.owner_guid = 10;
      s.attachments = [{ mail_id: 42, receiver: 10, item_guid: 20 }];
      s.mails.push({ ...s.mails[0], id: 42, receiver: 10, subject: "2589:0:3:30:2" });
    },
  ]) {
    const s = sale(); mutate(s);
    expect(reconcileOwnedAuction(intent, s, receipt).state).toBe("evidence_conflict");
  }
});
