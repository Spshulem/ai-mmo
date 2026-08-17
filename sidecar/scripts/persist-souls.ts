// Read a generated souls JSON file and persist it into the ai_mmo schema.
//
// Usage:
//   bun run scripts/persist-souls.ts /tmp/souls-goldshire.json
//
// On success: prints inserted counts. Wraps everything in a transaction so a
// partial run rolls back rather than leaving the schema half-populated.

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import type { ResultSetHeader } from "mysql2";
import { pool, closePool } from "../src/db.ts";

dotenv.config({ path: resolve(dirname(fileURLToPath(import.meta.url)), "../../.env") });

interface InputCommunity {
  name: string;
  kind: string;
  description: string;
  story_arc: string;
  target_member_count: number;
}

interface InputSoul {
  batch_id: number;
  community_name: string;
  name: string;
  race: string;
  gender: string;
  age: number;
  occupation: string;
  location: { zone: string; venue: string; stationary: boolean };
  family: Array<{ name: string; relation: string; alive: string; notes: string }>;
  relationships: Array<{ name: string; stance: string }>;
  schedule: { morning: string; afternoon: string; night: string };
  personality: string;
  voice: { dialect: string; verbal_tics: string[] };
  values: string[];
  secrets: string[];
  gossip_topics: string[];
  recent_events: string[];
  faction: { loyalty: string; hatreds: string[] };
  arc: string;
  family_resolved: Array<{
    name: string;
    relation: string;
    alive: string;
    notes: string;
    batch_id: number | null;
  }>;
  relationships_resolved: Array<{
    name: string;
    stance: string;
    batch_id: number | null;
  }>;
}

interface InputFile {
  meta: {
    zone: string;
    faction: string;
    tokens_in?: number;
    tokens_out?: number;
  };
  communities: InputCommunity[];
  souls: InputSoul[];
}

function factionOf(fileFaction: string): "alliance" | "horde" | "neutral" {
  const f = (fileFaction ?? "").toLowerCase();
  if (f === "alliance" || f === "horde" || f === "neutral") return f;
  return "neutral";
}

async function main() {
  const path = process.argv[2];
  if (!path) {
    console.error("usage: bun run scripts/persist-souls.ts <souls-json-file>");
    process.exit(1);
  }

  const file: InputFile = JSON.parse(readFileSync(path, "utf-8"));
  console.log(
    `Loading ${file.souls.length} souls + ${file.communities.length} communities from ${path}`,
  );
  console.log(`Zone=${file.meta.zone}, Faction=${file.meta.faction}`);
  console.log();

  const conn = await pool().getConnection();
  try {
    await conn.beginTransaction();

    // 1. Communities: insert and capture id by name.
    const communityIdByName = new Map<string, number>();
    for (const c of file.communities) {
      const [res] = await conn.execute<ResultSetHeader>(
        `INSERT INTO community (name, kind, zone, description, story_arc) VALUES (?, ?, ?, ?, ?)`,
        [c.name, c.kind, file.meta.zone, c.description, c.story_arc],
      );
      communityIdByName.set(c.name, res.insertId);
    }
    console.log(`  ${communityIdByName.size} communities inserted`);

    // 2. Souls: insert with NULL creature_guid/entry for now. Capture mapping
    //    from batch_id (in-file synthetic ID) → soul.id (real DB ID).
    const soulIdByBatchId = new Map<number, number>();
    const fileFaction = factionOf(file.meta.faction);
    for (const s of file.souls) {
      const personaJson = {
        name: s.name,
        race: s.race,
        gender: s.gender,
        age: s.age,
        occupation: s.occupation,
        location: s.location,
        family: s.family,
        relationships: s.relationships,
        schedule: s.schedule,
        personality: s.personality,
        voice: s.voice,
        values: s.values,
        secrets: s.secrets,
        gossip_topics: s.gossip_topics,
        recent_events: s.recent_events,
        faction: s.faction,
        arc: s.arc,
      };
      const [res] = await conn.execute<ResultSetHeader>(
        `INSERT INTO soul (creature_guid, creature_entry, name, persona_json, primary_goal, faction, spawn_zone, is_adventurer)
         VALUES (NULL, NULL, ?, CAST(? AS JSON), ?, ?, ?, ?)`,
        [
          s.name,
          JSON.stringify(personaJson),
          s.arc.length > 250 ? s.arc.slice(0, 250) : s.arc,
          fileFaction,
          s.location?.zone ?? file.meta.zone,
          s.location?.stationary ? 0 : 1,
        ],
      );
      soulIdByBatchId.set(s.batch_id, res.insertId);
    }
    console.log(`  ${soulIdByBatchId.size} souls inserted`);

    // 3. soul_community memberships.
    let membershipCount = 0;
    for (const s of file.souls) {
      const soulId = soulIdByBatchId.get(s.batch_id);
      const communityId = communityIdByName.get(s.community_name);
      if (!soulId || !communityId) continue;
      await conn.execute(
        `INSERT IGNORE INTO soul_community (soul_id, community_id, role) VALUES (?, ?, ?)`,
        [soulId, communityId, "member"],
      );
      membershipCount++;
    }
    console.log(`  ${membershipCount} community memberships inserted`);

    // 4. soul_relationship: only resolved (in-batch) refs.
    let relCount = 0;
    let dangling = 0;
    for (const s of file.souls) {
      const srcId = soulIdByBatchId.get(s.batch_id);
      if (!srcId) continue;

      for (const f of s.family_resolved) {
        if (f.batch_id == null) {
          dangling++;
          continue;
        }
        const dstId = soulIdByBatchId.get(f.batch_id);
        if (!dstId || dstId === srcId) continue;
        await conn.execute(
          `INSERT IGNORE INTO soul_relationship (src_soul_id, dst_soul_id, kind, notes)
           VALUES (?, ?, ?, ?)`,
          [srcId, dstId, f.relation, f.notes ?? ""],
        );
        relCount++;
      }

      for (const r of s.relationships_resolved) {
        if (r.batch_id == null) {
          dangling++;
          continue;
        }
        const dstId = soulIdByBatchId.get(r.batch_id);
        if (!dstId || dstId === srcId) continue;
        await conn.execute(
          `INSERT IGNORE INTO soul_relationship (src_soul_id, dst_soul_id, kind, notes)
           VALUES (?, ?, ?, ?)`,
          [srcId, dstId, "knows", r.stance ?? ""],
        );
        relCount++;
      }
    }
    console.log(`  ${relCount} relationship edges inserted (${dangling} dangling refs skipped)`);

    // 5. Generation-run audit row.
    await conn.execute(
      `INSERT INTO generation_run (zone, community_count, soul_count, started_at, finished_at, notes)
       VALUES (?, ?, ?, NOW(), NOW(), ?)`,
      [
        file.meta.zone,
        file.communities.length,
        file.souls.length,
        `persist from ${path} | dangling=${dangling} | tokens_in=${file.meta.tokens_in ?? 0} tokens_out=${file.meta.tokens_out ?? 0}`,
      ],
    );

    await conn.commit();
    console.log();
    console.log("Committed.");
  } catch (err) {
    await conn.rollback();
    console.error("ROLLED BACK:", err);
    process.exitCode = 1;
  } finally {
    conn.release();
    await closePool();
  }
}

if (import.meta.main) {
  main().catch((err) => {
    console.error("FAILED:", err);
    process.exit(1);
  });
}
