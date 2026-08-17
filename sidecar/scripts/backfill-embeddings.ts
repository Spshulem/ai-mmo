// Backfill embedding column on existing memory + insight rows. Cheap —
// text-embedding-3-small at $0.02/M tokens, ~5k tokens for 100 rows.

import "../src/env.ts";
import type { RowDataPacket } from "mysql2";
import { embed } from "../src/llm.ts";
import { pool, closePool } from "../src/db.ts";

interface Row extends RowDataPacket {
  id: number;
  content: string;
}

async function backfillTable(table: string, contentCol: string): Promise<number> {
  const db = pool();
  const [rows] = await db.execute<Row[]>(
    `SELECT id, ${contentCol} AS content FROM ${table}
     WHERE embedding IS NULL ORDER BY id`,
  );
  console.log(`${table}: ${rows.length} rows to embed`);
  let done = 0;
  for (const r of rows) {
    if (!r.content) continue;
    try {
      const emb = await embed(r.content);
      await db.execute(
        `UPDATE ${table} SET embedding = ? WHERE id = ?`,
        [JSON.stringify(emb), r.id],
      );
      done++;
      if (done % 25 === 0) console.log(`  ${done}/${rows.length}...`);
    } catch (err) {
      console.error(`  [${r.id}] failed:`, err);
    }
  }
  return done;
}

const memDone = await backfillTable("memory", "content");

// insight has a compound (player_guid, soul_id) PK — handle separately.
const db = pool();
interface InsightRow extends RowDataPacket {
  player_guid: number;
  soul_id: number;
  insight_text: string;
}
const [insightRows] = await db.execute<InsightRow[]>(
  `SELECT player_guid, soul_id, insight_text FROM insight WHERE embedding IS NULL`,
);
console.log(`insight: ${insightRows.length} rows to embed`);
let insDone = 0;
for (const r of insightRows) {
  try {
    const emb = await embed(r.insight_text);
    await db.execute(
      `UPDATE insight SET embedding = ? WHERE player_guid = ? AND soul_id = ?`,
      [JSON.stringify(emb), r.player_guid, r.soul_id],
    );
    insDone++;
  } catch (err) {
    console.error(`  [${r.player_guid}/${r.soul_id}] failed:`, err);
  }
}

console.log();
console.log(`memory backfilled: ${memDone}, insight backfilled: ${insDone}`);
await closePool();
