// Read-only native receipt probe. Redirect output to a private evidence file;
// never publish per-character receipts. No model calls or game transactions.
import "dotenv/config";
import type { RowDataPacket } from "mysql2/promise";
import { pool, closePool } from "../src/db.ts";
import { EarnedAuctionIntent, NativeListingReceipt, reconcileOwnedAuction,
  type AuctionRow, type ItemRow, type MailRow, type AuctionSnapshot } from "../src/owned-auction-receipt.ts";

async function run() {
  const args = process.argv.slice(2);
  if (args.length !== 2 && args.length !== 4 || args[0] !== "--intent" || args.length === 4 && args[2] !== "--receipt")
    throw new Error("usage: --intent private-intent.json [--receipt prior-probe.json]");
  const intent = EarnedAuctionIntent.parse(await Bun.file(args[1]).json());
  const prior = args[3] ? NativeListingReceipt.parse((await Bun.file(args[3]).json()).result.receipt) : undefined;
  const db = await pool().getConnection();
  try {
    await db.query("SET SESSION MAX_EXECUTION_TIME=8000");
    await db.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
    await db.query("SET TRANSACTION READ ONLY");
    await db.query("START TRANSACTION WITH CONSISTENT SNAPSHOT");
    const query = async <T>(sql: string, values: (number | string)[]) =>
      (await db.execute<(T & RowDataPacket)[]>(sql, values))[0] as T[];
    const [clock] = await query<{ now: number }>("SELECT UNIX_TIMESTAMP() AS now", []);
    const auctions = await query<AuctionRow>(`SELECT id,itemguid,itemowner,startbid,buyoutprice,deposit
      FROM acore_characters.auctionhouse WHERE itemguid=? LIMIT 2`, [intent.item]);
    const [item] = await query<ItemRow>(`SELECT guid,owner_guid,itemEntry,count
      FROM acore_characters.item_instance WHERE guid=? LIMIT 1`, [intent.item]);
    const inventory = await query<{ guid: number }>(`SELECT guid FROM acore_characters.character_inventory
      WHERE item=? LIMIT 2`, [intent.item]);
    let mails: MailRow[] = [], attachments: AuctionSnapshot["attachments"] = [];
    if (prior) {
      const subjects = [1, 2, 3].map((response) => `${prior.entry}:0:${response}:${prior.auction}:${prior.count}`);
      // Only machine-generated auction mail; never load arbitrary human mail.
      mails = await query<MailRow>(`SELECT id,messageType,receiver,subject,body,money,deliver_time
        FROM acore_characters.mail WHERE messageType=2 AND subject IN (?,?,?) LIMIT 8`, subjects);
      attachments = await query<AuctionSnapshot["attachments"][number]>(`SELECT mail_id,receiver,item_guid
        FROM acore_characters.mail_items WHERE item_guid=? LIMIT 2`, [intent.item]);
    }
    const snapshot: AuctionSnapshot = { now: clock.now, auctions, item: item ?? null,
      inventoryOwners: inventory.map((i) => i.guid), mails, attachments };
    const result = reconcileOwnedAuction(intent, snapshot, prior);
    await db.commit();
    console.log(JSON.stringify({ captured_at: new Date(clock.now * 1000).toISOString(), result,
      scope: "Read-only native evidence; no action replay, wallet collection or buyer-demand claim." }));
  } catch (error) { await db.rollback(); throw error; }
  finally { db.release(); }
}
try { await run(); }
catch (error) {
  // Do not print connection strings, file contents, arbitrary SQL or credentials.
  console.error("Auction reconciliation failed; no native state was changed.");
  process.exitCode = 1;
} finally { await closePool(); }
