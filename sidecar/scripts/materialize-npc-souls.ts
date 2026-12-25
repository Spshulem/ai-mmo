// Give stationary souls a body: one custom creature template and one world spawn
// per soul, linked back through soul.creature_guid / creature_entry. Works on
// both cores (AI_MMO_CORE_DIALECT=acore|forever). Idempotent: souls that already
// have a creature are skipped. The world server must restart to load the spawns.
//
// Usage:
//   bun run scripts/materialize-npc-souls.ts [--zone Goldshire] [--dry-run]
//
// Templates are cloned from a stock human villager (male or female to match the
// persona) with vendor/gossip/script flags cleared, so souls look native and only
// the soul adapter drives them. Spawns sit beside existing NPC spawn points so
// their ground height is known-good on both 3.3.5 and Classic.

import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { closePool, pool } from "../src/db.ts";
import { resolveCoreDialect, type CoreDialect } from "../src/core-dialect.ts";

dotenv.config({ path: resolve(dirname(fileURLToPath(import.meta.url)), "../../.env") });

interface ZoneLayout {
  map: number;
  zoneId: number;
  areaId: number;
  // Existing NPC spawn points (identical on 3.3.5 and Classic). Souls stand in a
  // small ring around these so they never sink into terrain or float.
  anchors: ReadonlyArray<readonly [number, number, number]>;
}

const ZONES: Record<string, ZoneLayout> = {
  Goldshire: {
    map: 0,
    zoneId: 12,
    areaId: 87,
    anchors: [
      [-9465.5, 74.0, 56.8], // Marshal Dughan, town square
      [-9496.3, 72.8, 56.6], // Remy "Two Times"
      [-9494.1, 83.9, 56.7], // Tharynn Bouden
      [-9456.7, 87.9, 58.4], // Smith Argus
      [-9466.0, 48.1, 57.0], // Erma, stables
      [-9462.7, 16.2, 57.0], // Innkeeper Farley
      [-9460.0, 8.4, 57.1], // Barkeep Dobbins
      [-9466.4, 0.1, 57.0], // Toddrick
      [-9431.0, 58.3, 56.8], // road east of the inn
    ],
  },
};

// Stock human villager templates present in both worlds.
const BASE_TEMPLATE = { M: 465, F: 2329 } as const; // Barkeep Dobbins, Michelle Belle

const DIALECT_IDS: Record<CoreDialect, { entryBase: number; guidBase: number }> = {
  acore: { entryBase: 80_001, guidBase: 5_400_001 },
  forever: { entryBase: 9_100_001, guidBase: 95_000_001 },
};

const WANDER_DISTANCE = 4;

interface SoulRow extends RowDataPacket {
  id: number;
  name: string;
  gender: string | null;
  occupation: string | null;
}

function args() {
  const argv = process.argv.slice(2);
  const zoneIdx = argv.indexOf("--zone");
  return { zone: zoneIdx >= 0 ? argv[zoneIdx + 1]! : "Goldshire", dryRun: argv.includes("--dry-run") };
}

async function columns(conn: PoolConnection, table: string): Promise<Set<string>> {
  const [rows] = await conn.query<RowDataPacket[]>(`SHOW COLUMNS FROM ${table}`);
  return new Set(rows.map((r) => String(r.Field)));
}

async function tableExists(conn: PoolConnection, schema: string, table: string): Promise<boolean> {
  const [rows] = await conn.query<RowDataPacket[]>(
    `SELECT 1 FROM information_schema.tables WHERE table_schema = ? AND table_name = ?`, [schema, table]);
  return rows.length > 0;
}

/** Copy every row keyed by `key` = base into `key` = entry, overriding some columns. */
async function cloneRows(
  conn: PoolConnection,
  table: string,
  key: string,
  base: number,
  entry: number,
  overrides: Record<string, string | number>,
): Promise<void> {
  const cols = await columns(conn, table);
  await conn.query(`DROP TEMPORARY TABLE IF EXISTS soul_clone`);
  await conn.query(`CREATE TEMPORARY TABLE soul_clone AS SELECT * FROM ${table} WHERE \`${key}\` = ?`, [base]);
  const sets = [`\`${key}\` = ?`];
  const params: Array<string | number> = [entry];
  for (const [col, value] of Object.entries(overrides)) {
    if (!cols.has(col)) continue;
    sets.push(`\`${col}\` = ?`);
    params.push(value);
  }
  await conn.query(`UPDATE soul_clone SET ${sets.join(", ")}`, params);
  await conn.query(`INSERT INTO ${table} SELECT * FROM soul_clone`);
  await conn.query(`DROP TEMPORARY TABLE soul_clone`);
}

async function nextFree(conn: PoolConnection, table: string, col: string, floor: number): Promise<number> {
  const [rows] = await conn.query<RowDataPacket[]>(`SELECT MAX(\`${col}\`) AS m FROM ${table} WHERE \`${col}\` >= ?`, [floor]);
  return Math.max(floor, Number(rows[0]?.m ?? 0) + 1);
}

export function ringPosition(anchor: readonly [number, number, number], slot: number): { x: number; y: number; z: number; o: number } {
  const angle = (slot * 137.5 * Math.PI) / 180;
  const radius = 3 + (slot % 3);
  return {
    x: anchor[0] + Math.cos(angle) * radius,
    y: anchor[1] + Math.sin(angle) * radius,
    z: anchor[2],
    o: (angle + Math.PI) % (2 * Math.PI),
  };
}

async function main() {
  const { zone, dryRun } = args();
  const layout = ZONES[zone];
  if (!layout) throw new Error(`no layout for zone ${zone}; known: ${Object.keys(ZONES).join(", ")}`);
  const dialect = resolveCoreDialect();
  const world = dialect.schemas.world;
  const ids = DIALECT_IDS[dialect.dialect];

  const conn = await pool().getConnection();
  try {
    const [souls] = await conn.query<SoulRow[]>(
      `SELECT id, name,
              JSON_UNQUOTE(JSON_EXTRACT(persona_json, '$.gender')) AS gender,
              JSON_UNQUOTE(JSON_EXTRACT(persona_json, '$.occupation')) AS occupation
       FROM ${dialect.schemas.aiMmo}.soul
       WHERE is_adventurer = 0 AND is_playerbot = 0 AND creature_guid IS NULL AND spawn_zone = ?
       ORDER BY id`,
      [zone],
    );
    console.log(`[materialize] ${dialect.dialect}: ${souls.length} ${zone} souls need bodies`);
    if (souls.length === 0 || dryRun) return;

    const diffTable = `${world}.creature_template_difficulty`;
    const hasDifficulty = await tableExists(conn, world, "creature_template_difficulty");
    let entry = await nextFree(conn, `${world}.creature_template`, "entry", ids.entryBase);
    let guid = await nextFree(conn, `${world}.creature`, "guid", ids.guidBase);
    const creatureCols = await columns(conn, `${world}.creature`);

    await conn.beginTransaction();
    for (const [i, soul] of souls.entries()) {
      const base = soul.gender === "F" ? BASE_TEMPLATE.F : BASE_TEMPLATE.M;
      const subname = (soul.occupation ?? "").split(/[,;]| and /)[0]!.trim().slice(0, 40);
      await cloneRows(conn, `${world}.creature_template`, "entry", base, entry, {
        name: soul.name.slice(0, 64),
        subname,
        npcflag: 0,
        gossip_menu_id: 0,
        ScriptName: "",
        AIName: "",
        MovementType: 1,
      });
      await cloneRows(conn, `${world}.creature_template_model`, "CreatureID", base, entry, {});
      if (hasDifficulty) await cloneRows(conn, diffTable, "Entry", base, entry, {});

      const anchor = layout.anchors[i % layout.anchors.length]!;
      const pos = ringPosition(anchor, Math.floor(i / layout.anchors.length) + i);
      const spawn: Record<string, string | number> = {
        guid,
        [creatureCols.has("id1") ? "id1" : "id"]: entry,
        map: layout.map,
        zoneId: layout.zoneId,
        areaId: layout.areaId,
        position_x: pos.x,
        position_y: pos.y,
        position_z: pos.z,
        orientation: pos.o,
        spawntimesecs: 300,
        wander_distance: WANDER_DISTANCE,
        MovementType: 1,
      };
      if (creatureCols.has("spawnMask")) spawn.spawnMask = 1;
      if (creatureCols.has("phaseMask")) spawn.phaseMask = 1;
      if (creatureCols.has("spawnDifficulties")) spawn.spawnDifficulties = "0";
      if (creatureCols.has("terrainSwapMap")) spawn.terrainSwapMap = -1;
      if (creatureCols.has("Comment")) spawn.Comment = `ai-mmo soul ${soul.id}`;
      const keys = Object.keys(spawn);
      await conn.query(
        `INSERT INTO ${world}.creature (${keys.map((k) => `\`${k}\``).join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`,
        keys.map((k) => spawn[k]),
      );
      await conn.query(
        `UPDATE ${dialect.schemas.aiMmo}.soul
         SET creature_guid = ?, creature_entry = ?, map = ?, home_x = ?, home_y = ?, home_z = ?
         WHERE id = ?`,
        [guid, entry, layout.map, pos.x, pos.y, pos.z, soul.id],
      );
      console.log(`  ${soul.name}: entry ${entry}, spawn ${guid} at ${pos.x.toFixed(1)}, ${pos.y.toFixed(1)}`);
      entry += 1;
      guid += 1;
    }
    await conn.commit();
    console.log(`[materialize] done; restart the world server to load ${souls.length} soul creatures`);
  } catch (err) {
    await conn.rollback().catch(() => undefined);
    throw err;
  } finally {
    conn.release();
    await closePool();
  }
}

if (import.meta.main) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
