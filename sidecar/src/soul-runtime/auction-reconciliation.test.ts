import "../test-env.ts";
import { expect, test } from "bun:test";
import { AuctionJournalSchema, auctionJournalMatches, auctionOutcomeEvent, readAuctionSnapshot } from "./auction-reconciliation.ts";
import { reconcileOwnedAuction, type AuctionSnapshot } from "../owned-auction-receipt.ts";

const j = AuctionJournalSchema.parse(JSON.stringify({ decision_id: crypto.randomUUID(), source: "native_loot_event",
  owner: 10, item: 20, entry: 2589, count: 2, bid: 40, buyout: 80, observed_at: 1000, attempt_at: 1100, money_before: 2000 }));
const row = () => ({ decision_id: j.decision_id, character_guid: 10, player_guid: 10, state: "observed", created_seconds: 1090,
  request_json: { character_guid: 10, player_guid: 10, channel: "activity", snapshot: "10|20|2|255|23|1000|40|80|2000|90|scope",
    economic_observation: { source: "native_loot_and_inventory", item_id: 2589, stack_count: 2, wallet_copper: 2000, retained_count: 40 } },
  result_json: { choice: "accept", action: "list_auction", dispatch_outcome: "issued" } });
const listing = (): AuctionSnapshot => ({ now: 1200, auctions: [{ id: 30, itemguid: 20, itemowner: 10,
  startbid: 40, buyoutprice: 80, deposit: 10 }], item: { guid: 20, owner_guid: 10, itemEntry: 2589, count: 2 },
  inventoryOwners: [], mails: [], attachments: [] });

test("durable native journal is bounded and exact independently admitted stock is required", () => {
  expect(auctionJournalMatches(j, row())).toBe(true);
  for (const mutate of [
    (r: ReturnType<typeof row>) => { r.result_json.choice = "decline"; },
    (r: ReturnType<typeof row>) => { r.result_json.dispatch_outcome = "rejected"; },
    (r: ReturnType<typeof row>) => { r.result_json.action = "queue_warsong"; },
    (r: ReturnType<typeof row>) => { r.character_guid = 11; },
    (r: ReturnType<typeof row>) => { r.player_guid = 11; },
    (r: ReturnType<typeof row>) => { r.request_json.channel = "whisper"; },
    (r: ReturnType<typeof row>) => { r.request_json.economic_observation.retained_count = 39; },
    (r: ReturnType<typeof row>) => { r.request_json.snapshot = r.request_json.snapshot.replace("|80|", "|81|"); },
    (r: ReturnType<typeof row>) => { r.created_seconds = 1101; },
    (r: ReturnType<typeof row>) => { r.created_seconds = 754; },
  ]) { const r = row(); mutate(r); expect(auctionJournalMatches(j, r)).toBe(false); }
  for (const invalid of ["x".repeat(2049), "{}", JSON.stringify({ ...j, source: "chat" }),
    JSON.stringify({ ...j, count: 21 }), JSON.stringify({ ...j, buyout: 10001 })])
    expect(AuctionJournalSchema.safeParse(invalid).success).toBe(false);
});

test("only native reconciliation produces historical own facts, never new authority or wallet success", () => {
  const verified = reconcileOwnedAuction(j, listing());
  const event = auctionOutcomeEvent(7, j, verified, 1200000)!;
  expect(event.source).toEqual({ kind: "system", identity: "authority.auction", boot_id: j.decision_id });
  expect(event.actor_generation).toBeNull();
  expect(event.payload).toMatchObject({ auction_id: 30, available_adapters: [],
    wallet_collection_verified: false, full_economy_lifecycle_certified: false, fresh_choice_required: true });
  for (const state of ["unconfirmed", "evidence_conflict", "settlement_unconfirmed"] as const)
    expect(auctionOutcomeEvent(7, j, { state }, 1200000)).toBeNull();
  expect(() => auctionOutcomeEvent(7, j, { state: "expired_return_verified" }, 1200000)).toThrow();
  expect(auctionOutcomeEvent(7, j, { state: "expired_return_verified" }, 1200000, 30)!.payload.auction_id).toBe(30);
});

test("native DB reader is exact-item bounded and reads mail only for a persisted original listing", async () => {
  const calls: { sql: string; args: unknown[] }[] = [];
  const db = { execute: async (sql: string, args: unknown[]) => {
    calls.push({ sql, args }); return [sql.includes("now_seconds") ? [{ now_seconds: 1200 }] : [], []];
  } } as never;
  await readAuctionSnapshot(db, j);
  expect(calls.some(c => c.sql.includes("acore_characters.mail WHERE"))).toBe(false);
  calls.length = 0;
  await readAuctionSnapshot(db, j, { auction: 30 });
  expect(calls.find(c => c.sql.includes("acore_characters.mail WHERE"))?.args).toEqual([
    "2589:0:1:30:2", "2589:0:2:30:2", "2589:0:3:30:2"]);
  expect(calls.find(c => c.sql.includes("acore_characters.characters WHERE"))?.args).toEqual([10]);
  expect(calls.filter(c => (c.sql.includes("WHERE item") || c.sql.includes("WHERE guid")) && !c.sql.includes("characters WHERE"))
    .every(c => c.args[0] === 20)).toBe(true);
});
