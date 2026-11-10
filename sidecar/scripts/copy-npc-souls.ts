// Copy a zone's stationary souls (with their communities, memberships, and
// relationships to each other) from one ai_mmo database to another, remapping
// ids. Used to give the WoW Forever realm the same townsfolk as the 3.3.5 realm
// without regenerating them. Creature links are not copied; run
// materialize-npc-souls.ts against the target afterwards.
//
// Usage:
//   SOURCE_MYSQL_URL=mysql://user:pass@host:port/ai_mmo \
//     bun run scripts/copy-npc-souls.ts [--zone Goldshire]
// The target is the usual MYSQL_* environment.

import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import mysql, { type RowDataPacket } from "mysql2/promise";
import { closePool, pool } from "../src/db.ts";

dotenv.config({ path: resolve(dirname(fileURLToPath(import.meta.url)), "../../.env") });

type Row = RowDataPacket & Record<string, unknown>;

function insertRow(table: string, row: Record<string, unknown>, skip: string[] = []): [string, unknown[]] {
  const keys = Object.keys(row).filter((k) => !skip.includes(k));
  const values = keys.map((k) => {
    const v = row[k];
    return v !== null && typeof v === "object" && !(v instanceof Date) && !Buffer.isBuffer(v) ? JSON.stringify(v) : v;
  });
  return [`INSERT INTO ${table} (${keys.map((k) => `\`${k}\``).join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`, values];
}

async function main() {
  const sourceUrl = process.env.SOURCE_MYSQL_URL;
  if (!sourceUrl) throw new Error("set SOURCE_MYSQL_URL to the source ai_mmo database");
  const zoneIdx = process.argv.indexOf("--zone");
  const zone = zoneIdx >= 0 ? process.argv[zoneIdx + 1]! : "Goldshire";

  const source = await mysql.createConnection(sourceUrl);
  const target = await pool().getConnection();
  try {
    const [souls] = await source.query<Row[]>(
      `SELECT * FROM soul WHERE is_adventurer = 0 AND is_playerbot = 0 AND spawn_zone = ? ORDER BY id`, [zone]);
    const [existing] = await target.query<Row[]>(
      `SELECT name FROM soul WHERE is_adventurer = 0 AND is_playerbot = 0 AND spawn_zone = ?`, [zone]);
    const already = new Set(existing.map((r) => String(r.name)));
    const fresh = souls.filter((s) => !already.has(String(s.name)));
    console.log(`[copy] ${zone}: ${souls.length} source souls, ${fresh.length} new to the target`);
    if (fresh.length === 0) return;

    const soulIds = new Map<number, number>();
    const communityIds = new Map<number, number>();
    await target.beginTransaction();

    for (const soul of fresh) {
      const [sql, params] = insertRow("soul", { ...soul, creature_guid: null, creature_entry: null }, ["id", "created_at"]);
      const [res] = await target.query<mysql.ResultSetHeader>(sql, params);
      soulIds.set(Number(soul.id), res.insertId);
    }

    const srcIds = [...soulIds.keys()];
    const [memberships] = await source.query<Row[]>(`SELECT * FROM soul_community WHERE soul_id IN (?)`, [srcIds]);
    const communityList = [...new Set(memberships.map((m) => Number(m.community_id)))];
    if (communityList.length > 0) {
      const [communities] = await source.query<Row[]>(`SELECT * FROM community WHERE id IN (?)`, [communityList]);
      for (const community of communities) {
        const [found] = await target.query<Row[]>(`SELECT id FROM community WHERE name = ? AND zone = ? LIMIT 1`, [community.name, community.zone]);
        if (found[0]) {
          communityIds.set(Number(community.id), Number(found[0].id));
          continue;
        }
        const [sql, params] = insertRow("community", community, ["id", "created_at"]);
        const [res] = await target.query<mysql.ResultSetHeader>(sql, params);
        communityIds.set(Number(community.id), res.insertId);
      }
    }
    for (const m of memberships) {
      const [sql, params] = insertRow("soul_community", {
        ...m, soul_id: soulIds.get(Number(m.soul_id)), community_id: communityIds.get(Number(m.community_id)),
      }, ["id", "created_at"]);
      await target.query(sql.replace("INSERT INTO", "INSERT IGNORE INTO"), params);
    }

    const [relationships] = await source.query<Row[]>(
      `SELECT * FROM soul_relationship WHERE src_soul_id IN (?) AND dst_soul_id IN (?)`, [srcIds, srcIds]);
    for (const r of relationships) {
      const [sql, params] = insertRow("soul_relationship", {
        ...r, src_soul_id: soulIds.get(Number(r.src_soul_id)), dst_soul_id: soulIds.get(Number(r.dst_soul_id)),
      }, ["id", "created_at", "updated_at"]);
      await target.query(sql.replace("INSERT INTO", "INSERT IGNORE INTO"), params);
    }

    await target.commit();
    console.log(`[copy] copied ${soulIds.size} souls, ${communityIds.size} communities, ${memberships.length} memberships, ${relationships.length} relationships`);
  } catch (err) {
    await target.rollback().catch(() => undefined);
    throw err;
  } finally {
    target.release();
    await source.end();
    await closePool();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
