import '../test-env.ts';
import { describe, expect, test } from 'bun:test';
import { ACORE_DIALECT, FOREVER_DIALECT, carriedBag0SlotSql } from '../core-dialect.ts';
import { foldForeverObjectives, foreverQuestObjectivesSql, heldQuestSql, killRouteHintSql, nearbyQuestHintSql,
  offeredQuestSql, readHeldQuestRows } from './quest-dialect.ts';
import { pendingKillEntries, nearbyKillRouteHints, nearbyQuestHints } from './quest-opportunities.ts';
import { auctionByIdOrItemSql, auctionByItemSql, auctionMailSubject, carriedUnitsSql, normalizeAuctionRows,
  parseAuctionMailBody, parseMailGuid, persistedItemCountSql } from './auction-dialect.ts';
import { reconcileOwnedAuction, type AuctionSnapshot } from '../owned-auction-receipt.ts';
import { reconcilePurchase, purchaseMailSubject, type PurchaseSnapshot } from './auction-purchase.ts';
import { auctionPickupSchemas, reconcilePickup, pickupMailCurrent, type PickupSnapshot } from './auction-pickup.ts';
import { readAuctionSnapshot } from './auction-reconciliation.ts';
import { currentNativeBodySql } from './current-native-body.ts';
import { questLifecycleSql } from './quest-lifecycle.ts';

const F = FOREVER_DIALECT, A = ACORE_DIALECT;
const recorder = (responses: (sql: string) => unknown[]) => {
  const calls: [string, unknown[]][] = [];
  return { calls, execute: (async (sql: string, args: unknown[] = []) => { calls.push([sql, args]); return [responses(sql), []]; }) as any };
};

describe('forever quest dialect', () => {
  test('held quests read Classic level, Idx1 POI join and no 3.3.5 columns', () => {
    const sql = heldQuestSql(F);
    expect(sql).toContain('JOIN characters.character_queststatus q');
    expect(sql).toContain('JOIN world.quest_template t ON t.ID=q.quest');
    expect(sql).toContain('pnt.Idx1=poi.Idx1');
    expect(sql).toContain('COALESCE(NULLIF(tcl.QuestLevel,0),qcl.QuestLevel,0) quest_level');
    expect(sql).toContain('LEFT JOIN world.quest_template_classic_level tcl ON tcl.ID=t.ID');
    for (const legacy of ['acore_', 'RequiredNpcOrGo', 'RequiredItemCount', 't.QuestLevel', 'poi.id'])
      expect(sql).not.toContain(legacy);
    expect(heldQuestSql(A)).toContain('acore_world.quest_template t');
    expect(heldQuestSql(A)).toContain('pnt.Idx1=poi.id');
  });

  test('objective progress comes from quest_objectives + character_queststatus_objectives', () => {
    const sql = foreverQuestObjectivesSql(F, 2);
    expect(sql).toContain('FROM world.quest_objectives o');
    expect(sql).toContain('characters.character_queststatus_objectives s');
    expect(sql).toContain('s.objective=o.StorageIndex');
    expect(sql).toContain('o.QuestID IN (?,?) AND o.Type IN (0,1,2)');
  });

  test('objectives fold into the 3.3.5 counter layout in objective order', () => {
    const row = foldForeverObjectives({ quest: 33, status: 3 }, [
      { quest: 33, type: 1, storage_index: 4, object_id: 750, amount: 8, progress: 5 },
      { quest: 33, type: 0, storage_index: 0, object_id: 69, amount: 10, progress: 4 },
      { quest: 33, type: 2, storage_index: 1, object_id: 1561, amount: 1, progress: 0 },
      { quest: 99, type: 0, storage_index: 0, object_id: 1, amount: 1, progress: 0 },
    ]);
    expect(row).toMatchObject({ RequiredNpcOrGo1: 69, RequiredNpcOrGoCount1: 10, mobcount1: 4,
      RequiredNpcOrGo2: -1561, RequiredNpcOrGoCount2: 1, mobcount2: 0, RequiredNpcOrGo3: 0,
      RequiredItemCount1: 8, itemcount1: 5, RequiredItemCount2: 0 });
    expect(pendingKillEntries(row)).toEqual([69]);
  });

  test('readHeldQuestRows issues the objective query only on Forever', async () => {
    const db = recorder(sql => sql.includes('quest_objectives o')
      ? [{ quest: 783, type: 0, storage_index: 0, object_id: 6, amount: 2, progress: 1 }]
      : [{ guid: 42, quest: 783, status: 3, title: 'A Threat Within', objectives: 'x', quest_level: 2, reward_distance: 10 }]);
    const rows = await readHeldQuestRows(db, F, 'boot', 7);
    expect(db.calls.map(c => c[1])).toEqual([['boot', 7], [42, 783]]);
    expect(rows[0]).toMatchObject({ quest: 783, RequiredNpcOrGo1: 6, RequiredNpcOrGoCount1: 2, mobcount1: 1 });
    const acore = recorder(() => [{ guid: 42, quest: 783, status: 3 }]);
    await readHeldQuestRows(acore, A, 'boot', 7);
    expect(acore.calls.length).toBe(1);
  });

  test('starter, kill-route and offered SQL use creature.id and restrict to Classic quests', async () => {
    const hints = nearbyQuestHintSql(F, 1);
    expect(hints).toContain('starter.id=npc.id');
    expect(hints).not.toMatch(/\bid1\b|RequiredNpcOrGo|acore_/);
    expect(hints).toContain('world.quest_template_classic_level cl WHERE cl.ID=t.ID');
    expect(hints).toContain('FROM world.quest_objectives');
    expect(killRouteHintSql(F, 2)).toContain('npc.id IN (?,?)');
    expect(killRouteHintSql(A, 2)).toContain('npc.id1 IN (?,?)');
    expect(offeredQuestSql(F, 1)).toContain('LEFT JOIN world.quest_classic_level qcl');
    const db = recorder(sql => sql.includes('creature npc JOIN') ? [{ entry: 69, distance_yards: 40.4 }] : [{ soul_id: 1, quest: 783 }]);
    expect(await nearbyQuestHints(db, [{ soul_id: 1, character_guid: 42 }], F)).toEqual([{ soul_id: 1, character_guid: 42, quest_hints: [783] }]);
    expect([...await nearbyKillRouteHints(db, 42, [{ status: 3, RequiredNpcOrGo1: 69, RequiredNpcOrGoCount1: 2, mobcount1: 0 }], F)])
      .toEqual([[69, 40]]);
    expect(db.calls[1]![0]).toContain('FROM world.creature npc JOIN characters.characters c');
  });

  test('schema-qualified readers follow the dialect', () => {
    expect(currentNativeBodySql(F.schemas)).toContain('JOIN characters.characters c');
    expect(questLifecycleSql(F.schemas)).toContain('characters.character_queststatus_rewarded');
    expect(questLifecycleSql(F.schemas)).not.toContain('acore_');
  });
});

describe('forever auction dialect', () => {
  test('mail subjects follow AuctionHouseMgr::BuildAuctionMailSubject (commodity Won/Sold carry auction 0)', () => {
    expect(auctionMailSubject(A, { entry: 2589, type: 2, auction: 30, count: 2 })).toBe('2589:0:2:30:2');
    expect(auctionMailSubject(F, { entry: 2589, type: 2, auction: 30, count: 2 })).toBe('2589:0:2:0:2:0:0:0:0:0:0:0:');
    expect(auctionMailSubject(F, { entry: 2589, type: 3, auction: 30, count: 2 })).toBe('2589:0:3:30:2:0:0:0:0:0:0:0:');
    expect(auctionMailSubject(F, { entry: 2770, type: 1, auction: 31, count: 1 })).toBe('2770:0:1:31:1:0:0:0:0:0:0:0:');
  });

  test('bodies parse Player-realm-hex guids and commodity quantity slots', () => {
    expect(parseMailGuid(F, 'Player-1-0000000B')).toBe(11);
    expect(parseMailGuid(F, 'b')).toBeNull();
    expect(parseMailGuid(A, '  b')).toBe(11);
    expect(parseAuctionMailBody(F, 'won', 'Player-1-0000000A:80:2:0', 2589)).toEqual({ other: 10, bid: 80, buyout: 80, quantity: 2 });
    expect(parseAuctionMailBody(F, 'sold', 'Player-1-0000000B:80:2:10:4:0', 2589))
      .toEqual({ other: 11, bid: 80, buyout: 80, quantity: 2, deposit: 10, cut: 4 });
    expect(parseAuctionMailBody(F, 'sold', 'Player-1-0000000B:40:80:10:4:0', 2770))
      .toEqual({ other: 11, bid: 40, buyout: 80, deposit: 10, cut: 4 });
    expect(parseAuctionMailBody(F, 'sold', 'b:80:80:10:4:0:0', 2589)).toBeNull();
    expect(parseAuctionMailBody(A, 'sold', 'b:80:80:10:4:0:0', 2589)).toEqual({ other: 11, bid: 80, buyout: 80, deposit: 10, cut: 4 });
  });

  test('auction rows are read through auction_items and normalized to the 3.3.5 shape', () => {
    expect(auctionByItemSql(F)).toContain('FROM characters.auctionhouse a JOIN characters.auction_items ai ON ai.auctionId=a.id');
    expect(auctionByIdOrItemSql(F)).toContain('WHERE a.id=? OR ai.itemGuid=? LIMIT 3');
    expect(auctionByItemSql(A)).toBe('SELECT id,itemguid,itemowner,startbid,buyoutprice,deposit FROM acore_characters.auctionhouse WHERE itemguid=? LIMIT 2');
    expect(normalizeAuctionRows(F, [{ id: 30, itemguid: 20, itemowner: 10, min_bid: 0, buyout_or_unit_price: 40,
      deposit: 10, buyguid: 0, lastbid: 0, time: 9999, item_stacks: 1, item_count: '2' }])).toEqual([{ id: 30, itemguid: 20,
      itemowner: 10, startbid: 80, buyoutprice: 80, deposit: 10, buyguid: 0, lastbid: 0, time: 9999 }]);
    expect(normalizeAuctionRows(F, [{ id: 30, itemguid: 20, min_bid: 0, buyout_or_unit_price: 40, item_stacks: 2, item_count: 4 }])[0])
      .toMatchObject({ itemguid: 0 });
  });

  test('inventory layouts: backpack 35-62 and bags 30-34 on Forever', () => {
    expect(carriedBag0SlotSql(A.inventory, 'ci.slot')).toBe('ci.slot<39 OR (ci.slot>=86 AND ci.slot<150)');
    expect(carriedBag0SlotSql(F.inventory, 'ci.slot')).toBe('ci.slot<63 OR (ci.slot>=84 AND ci.slot<87)');
    expect(carriedUnitsSql(F)).toContain('i.slot>=35 AND i.slot<63');
    expect(carriedUnitsSql(F)).toContain('b.slot>=30 AND b.slot<35');
    expect(persistedItemCountSql(F, 'characters')).toContain('bag.slot>=30 AND bag.slot<35');
  });

  test('owned auction sale reconciles from Forever commodity mails', () => {
    const intent = { source: 'native_loot_event', owner: 10, item: 20, entry: 2589, count: 2,
      bid: 80, buyout: 80, observed_at: 1000, attempt_at: 1100 };
    const listing = (): AuctionSnapshot => ({ now: 1200, auctions: normalizeAuctionRows(F, [{ id: 30, itemguid: 20, itemowner: 10,
      min_bid: 0, buyout_or_unit_price: 40, deposit: 10, buyguid: 0, lastbid: 0, time: 9999, item_stacks: 1, item_count: 2 }]) as any,
      item: { guid: 20, owner_guid: 10, itemEntry: 2589, count: 2 }, inventoryOwners: [], mails: [], attachments: [] });
    const listed = reconcileOwnedAuction(intent, listing(), undefined, undefined, F);
    expect(listed.state).toBe('listing_verified');
    const receipt = (listed as any).receipt;
    const sale = (): AuctionSnapshot => ({ ...listing(), now: 5000, auctions: [], item: { guid: 20, owner_guid: 11, itemEntry: 2589, count: 2 },
      mails: [
        { id: 40, messageType: 2, receiver: 11, subject: '2589:0:1:0:2:0:0:0:0:0:0:0:', body: 'Player-1-0000000A:80:2:0', money: 0, deliver_time: 1300 },
        { id: 41, messageType: 2, receiver: 10, subject: '2589:0:2:0:2:0:0:0:0:0:0:0:', body: 'Player-1-0000000B:80:2:10:4:0', money: 86, deliver_time: 4900 },
      ], attachments: [{ mail_id: 40, receiver: 11, item_guid: 20 }] });
    expect(reconcileOwnedAuction(intent, sale(), receipt, undefined, F)).toMatchObject({ state: 'sale_mail_verified',
      sale_copper: 80, deposit_returned_copper: 10, fee_copper: 4, seller_mail_copper: 86 });
    const partial = sale(); partial.mails[1]!.body = 'Player-1-0000000B:80:1:10:4:0';
    expect(reconcileOwnedAuction(intent, partial, receipt, undefined, F).state).toBe('evidence_conflict');
    // The 3.3.5 parser never accepts Forever mail.
    expect(reconcileOwnedAuction(intent, sale(), receipt, undefined, A).state).not.toBe('sale_mail_verified');
  });

  test('purchase and pickup accept Forever won mail and the Forever backpack', () => {
    const base = { character_guid: 101, seller_character_guid: 102, auction_id: 30, item_guid: 20, item_id: 2589 as const,
      quantity: 2, buyout_copper: 80, observed_at_ms: 100500, wallet_after_copper: 1920 };
    const mail = { id: 40, messageType: 2, receiver: 101, subject: purchaseMailSubject(F, base),
      body: 'Player-1-00000066:80:2:0', money: 0, cod: 0, deliver_time: 100, expire_time: 999 };
    expect(mail.subject).toBe('2589:0:1:0:2:0:0:0:0:0:0:0:');
    const s: PurchaseSnapshot = { nowMs: 101000, auctions: [], items: [{ guid: 20, owner_guid: 101, itemEntry: 2589, count: 2 }],
      wallets: [{ guid: 101, money: 1920 }], inventory: [], mails: [mail], attachments: [{ mail_id: 40, receiver: 101, item_guid: 20 }] };
    expect(reconcilePurchase(base as any, s, F).phase).toBe('buyer_paid_mail_delivered');
    expect(reconcilePurchase(base as any, s, A).phase).toBe('purchase_evidence_conflict');

    const forever = auctionPickupSchemas(F.inventory), acore = auctionPickupSchemas(A.inventory);
    const offer = { source: 'native_auction_item_mail' as const, listing_decision_id: crypto.randomUUID(), boot_id: crypto.randomUUID(),
      character_guid: 101, native_generation: 7, actor_generation: 3, observed_at_ms: 102000, native_snapshot: 'x', mailbox_guid: '900',
      seller_character_guid: 102, mail_id: 40, auction_id: 30, item_guid: 20, item_id: 2589 as const, quantity: 2, buyout_copper: 80,
      wallet_copper: 1920, carried_before: 0, bag_guid: 0, slot: 40 };
    expect(forever.offer.safeParse(offer).success).toBe(true);
    expect(acore.offer.safeParse(offer).success).toBe(false);
    expect(forever.offer.safeParse({ ...offer, slot: 23 }).success).toBe(false);
    expect(forever.offer.safeParse({ ...offer, slot: 62 }).success).toBe(true);
    const pick: PickupSnapshot = { nowMs: 103000, items: [{ guid: 20, owner_guid: 101, itemEntry: 2589, count: 2 }], inventory: [],
      mails: [mail], attachments: [{ mail_id: 40, receiver: 101, item_guid: 20 }], wallets: [{ guid: 101, money: 1920 }], carriedCount: 0 };
    expect(pickupMailCurrent(offer as any, pick, F)).toBe(true);
    const w = { ...offer, format: 'native-auction-pickup-v1', pickup_decision_id: crypto.randomUUID(), observed_at_ms: 102500,
      carried_after: 2, durability_verified: false, bag_guid: 555, slot: 3 };
    const after: PickupSnapshot = { ...pick, attachments: [], carriedCount: 2,
      inventory: [{ guid: 101, item: 20, bag: 555, slot: 3, bag_owner: 101, parent_bag: 0, bag_slot: 31 }] };
    expect(reconcilePickup(w as any, after, F).phase).toBe('buyer_usable_inventory');
    expect(reconcilePickup(w as any, after, A).phase).toBe('pickup_custody_unconfirmed');
  });

  test('readAuctionSnapshot queries Forever tables and Forever subjects', async () => {
    const db = recorder(sql => sql.startsWith('SELECT UNIX_TIMESTAMP') ? [{ now_seconds: 5000, now_ms: 5000000 }]
      : sql.includes('auction_items ai') ? [{ id: 30, itemguid: 20, itemowner: 10, min_bid: 0, buyout_or_unit_price: 40,
        deposit: 10, buyguid: 0, lastbid: 0, time: 9999, item_stacks: 1, item_count: '2' }] : sql.includes('money FROM') ? [{ money: 5 }] : []);
    const journal = { item: 20, owner: 10, entry: 2589, count: 2 } as any;
    const s = await readAuctionSnapshot(db as any, journal, { auction: 30 }, F);
    expect(s.auctions[0]).toMatchObject({ startbid: 80, buyoutprice: 80 });
    const mail = db.calls.find(c => c[0].includes('.mail WHERE'))!;
    expect(mail[0]).toContain('FROM characters.mail');
    expect(mail[1]).toEqual(['2589:0:1:0:2:0:0:0:0:0:0:0:', '2589:0:2:0:2:0:0:0:0:0:0:0:', '2589:0:3:30:2:0:0:0:0:0:0:0:']);
    expect(db.calls.every(c => !c[0].includes('acore_'))).toBe(true);
  });
});
