// Seed economy_catalog from acore_world.gameobject_template using a curated
// set of name keywords per category. Aim for ~150 entries with reasonable
// distribution. Pricing is keyword-driven (beds cheap, houses expensive).

import mysql from "mysql2/promise";
import { pool, closePool } from "../src/db.ts";
import type { ResultSetHeader, RowDataPacket } from "mysql2";

interface GobjRow extends RowDataPacket { entry: number; name: string; }

const acoreWorld = mysql.createPool({
  host: process.env.MYSQL_HOST ?? "127.0.0.1",
  port: Number(process.env.MYSQL_PORT ?? 3306),
  user: process.env.MYSQL_USER ?? "root",
  password: process.env.MYSQL_PASSWORD ?? "password",
  database: "acore_world",
  connectionLimit: 4,
});

interface Bucket {
  category: string;
  count: number;
  priceCopper: number;
  // SQL fragment of name conditions, all OR'd together
  nameWhere: string;
  // Optional gameobject_template.type filter
  typeWhere?: string;
}

const BUCKETS: Bucket[] = [
  { category: "bed",     count: 8,  priceCopper: 5000,
    nameWhere: "(name LIKE '%Bed%' AND name NOT LIKE '%bedrock%')" },
  { category: "chair",   count: 15, priceCopper: 2500,
    nameWhere: "(name LIKE '%Chair%' OR name LIKE '%Bench%' OR name LIKE '%Stool%')",
    typeWhere: "type = 7" }, // type 7 = goober/usable... actually 5 = chair
  { category: "table",   count: 15, priceCopper: 3500,
    nameWhere: "(name LIKE 'Table%' OR name LIKE '%Tavern Table%' OR name LIKE '%Desk%' OR name LIKE 'Round Table%')" },
  { category: "banner",  count: 18, priceCopper: 7500,
    nameWhere: "(name LIKE '%Banner%' OR name LIKE '%Standard%' OR name LIKE '%Flag%')" },
  { category: "door",    count: 8,  priceCopper: 8000,
    nameWhere: "(name LIKE '%Door%')",  typeWhere: "type = 0" },
  { category: "candle",  count: 12, priceCopper: 800,
    nameWhere: "(name LIKE 'Candle%' OR name LIKE '%Candelabra%' OR name LIKE '%Torch%' OR name LIKE 'Lantern%')" },
  { category: "bottle",  count: 12, priceCopper: 250,
    nameWhere: "(name LIKE 'Bottle%' OR name LIKE '%Mug%' OR name LIKE 'Goblet%' OR name LIKE 'Tankard%' OR name LIKE 'Wine%')" },
  { category: "crate",   count: 15, priceCopper: 1500,
    nameWhere: "(name LIKE 'Crate%' OR name LIKE 'Barrel%' OR name LIKE 'Chest%' OR name LIKE 'Box%' OR name LIKE 'Sack%')" },
  { category: "house",   count: 12, priceCopper: 250000,  // 25g — buildings are expensive
    nameWhere: "(name LIKE '%House%' OR name LIKE '%Cabin%' OR name LIKE '%Hut%' OR name LIKE '%Cottage%')" },
  { category: "tent",    count: 10, priceCopper: 80000,   // 8g
    nameWhere: "(name LIKE '%Tent%' OR name LIKE '%Pavilion%')" },
  { category: "fence",   count: 8,  priceCopper: 4000,
    nameWhere: "(name LIKE 'Fence%' OR name LIKE '%Gate%' AND name NOT LIKE '%aggate%')" },
  { category: "well",    count: 6,  priceCopper: 12000,
    nameWhere: "(name LIKE '%Well%' AND name NOT LIKE '%well-%' AND name NOT LIKE '%farewell%' AND name NOT LIKE '%dwell%' AND name NOT LIKE '%jewel%')" },
  { category: "forge",   count: 10, priceCopper: 30000,   // functional
    nameWhere: "(name LIKE 'Forge%' OR name = 'Forge' OR name LIKE '%Anvil%')" },
  { category: "cookfire",count: 10, priceCopper: 4000,
    nameWhere: "(name LIKE '%Campfire%' OR name LIKE '%Cookin%' OR name LIKE '%Cookpot%' OR name LIKE '%Brazier%')" },
];

async function pickEntries(b: Bucket): Promise<GobjRow[]> {
  const baseWhere = `displayId > 0 AND name <> '' AND ${b.nameWhere}`;
  const where = b.typeWhere ? `${baseWhere} AND ${b.typeWhere}` : baseWhere;
  // Spread across the entry range so we don't get all clones
  const limit = Math.max(1, Math.min(200, b.count));
  const [rows] = await acoreWorld.query<GobjRow[]>(
    `SELECT MIN(entry) AS entry, name FROM gameobject_template
     WHERE ${where}
     GROUP BY name
     ORDER BY entry
     LIMIT ${limit}`,
  );
  return rows;
}

async function main() {
  const db = pool();
  let total = 0;
  for (const b of BUCKETS) {
    const rows = await pickEntries(b);
    console.log(`  ${b.category}: ${rows.length}/${b.count}`);
    for (const r of rows) {
      try {
        await db.execute<ResultSetHeader>(
          `INSERT INTO economy_catalog (gobj_entry, display_name, category, price_copper)
           VALUES (?, ?, ?, ?)
           ON DUPLICATE KEY UPDATE display_name = VALUES(display_name),
                                    category = VALUES(category),
                                    price_copper = VALUES(price_copper)`,
          [r.entry, r.name, b.category, b.priceCopper],
        );
        total++;
      } catch (err: unknown) {
        console.warn(`    skip ${r.entry} ${r.name}: ${(err as Error).message}`);
      }
    }
  }
  console.log(`\nseeded ${total} catalog entries`);
  await closePool();
  await acoreWorld.end();
}

main().catch((err) => {
  console.error("FAILED:", err);
  process.exit(1);
});
