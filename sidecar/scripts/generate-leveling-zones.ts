// Generate ~10 souls per Alliance/EK leveling zone with level-appropriate
// personas. Wraps generate-souls.ts logic but loops through zones with
// anchor coordinates so spawn placement works out of the box.
//
// Usage: bun run scripts/generate-leveling-zones.ts

import { z } from "zod";
import { writeFileSync } from "node:fs";
import { completeStructured } from "../src/llm.ts";
import { env } from "../src/env.ts";
import { pool, closePool } from "../src/db.ts";
import type { ResultSetHeader, RowDataPacket } from "mysql2";

interface ZoneSpec {
  name: string;
  faction: string;
  level_low: number;
  level_high: number;
  flavor: string;          // theme to bias the LLM
  map: number;             // 0 = Eastern Kingdoms
  x: number; y: number; z: number;  // anchor coords
}

const ZONES: ZoneSpec[] = [
  { name: "Westfall (Sentinel Hill)", faction: "alliance", level_low: 10, level_high: 20,
    flavor: "post-Defias farming country, hard-luck humans, missing harvests, sea-coast fishermen",
    map: 0, x: -10796, y: 1305, z: 41 },
  { name: "Loch Modan (Thelsamar)", faction: "alliance", level_low: 10, level_high: 20,
    flavor: "Dwarven mining village by a great lake, troggs encroaching, sturdy hill folk",
    map: 0, x: -5424, y: -2918, z: 322 },
  { name: "Redridge Mountains (Lakeshire)", faction: "alliance", level_low: 15, level_high: 30,
    flavor: "human lakeside town besieged by Blackrock orcs, lumber and fishing, militia barely holding",
    map: 0, x: -9234, y: -2228, z: 65 },
  { name: "Wetlands (Menethil Harbor)", faction: "alliance", level_low: 20, level_high: 30,
    flavor: "Alliance port town, merchants and sailors, raptors in the marshlands",
    map: 0, x: -3823, y: -828, z: 9 },
  { name: "Duskwood (Darkshire)", faction: "alliance", level_low: 20, level_high: 30,
    flavor: "perpetual gloom, worgen and undead in the woods, Night Watch patrols, grim humor",
    map: 0, x: -10557, y: -1152, z: 35 },
  { name: "Hillsbrad Foothills (Southshore)", faction: "alliance", level_low: 20, level_high: 30,
    flavor: "contested town, Forsaken pressing south, paranoia and refugees, fishermen who carry knives",
    map: 0, x: -642, y: -540, z: 56 },
  { name: "Arathi Highlands (Refuge Pointe)", faction: "alliance", level_low: 30, level_high: 40,
    flavor: "ruins of Stromgarde, Alliance camp on the plains, Syndicate raiders, lonely outpost",
    map: 0, x: -1245, y: -2545, z: 21 },
  { name: "Stranglethorn Vale (Booty Bay)", faction: "alliance", level_low: 30, level_high: 45,
    flavor: "neutral pirate port, jungle smugglers, troll relics, Blood Sail Buccaneers prowling the docks",
    map: 0, x: -14454, y: 524, z: 15 },
  { name: "Searing Gorge (Thorium Point)", faction: "alliance", level_low: 45, level_high: 50,
    flavor: "Thorium Brotherhood enclave in volcanic wasteland, blacksmiths, Dark Iron raiders to the south",
    map: 0, x: -7141, y: -1133, z: 252 },
  { name: "Western Plaguelands (Chillwind Camp)", faction: "alliance", level_low: 50, level_high: 55,
    flavor: "frostbitten reclamation camp, Argent Dawn paladins, undead beyond the walls, grim hope",
    map: 0, x: 929, y: -1430, z: 64 },
];

const SoulSchema = z.object({
  name: z.string(),
  age: z.number().int().min(15).max(120),
  occupation: z.string(),
  personality: z.string(),
  voice: z.object({ dialect: z.string(), verbal_tics: z.array(z.string()) }),
  values: z.array(z.string()),
  secrets: z.array(z.string()),
  recent_events: z.array(z.string()),
  arc: z.string(),
});
const BatchSchema = z.object({ souls: z.array(SoulSchema).min(8).max(12) });

const RACE_F_MODELS = [213, 3688, 5444, 8185, 11013, 11014];
const RACE_M_MODELS = [22, 1291, 428, 5407, 11015, 11016];

async function generateZone(zone: ZoneSpec): Promise<z.infer<typeof SoulSchema>[]> {
  const system = [
    "You are a worldbuilder for a WoW: WotLK RP server. Generate 10 inhabitants of a specific zone.",
    "Each inhabitant lives there year-round, has weight in the place. Mundane fantasy beats epic.",
    "Reflect the zone's flavor in their occupations, voices, secrets, recent_events.",
    "Mix ages, genders, personalities. Each name unique within this zone.",
  ].join(" ");
  const user = [
    `Zone: ${zone.name}`,
    `Level range of zone: ${zone.level_low}-${zone.level_high} (so inhabitants are working folk in their adult years)`,
    `Flavor: ${zone.flavor}`,
    "",
    "Generate 10 souls. Each should feel like they belong here — their work, their fears, their gossip is shaped by the zone.",
  ].join("\n");
  const { parsed } = await completeStructured({
    model: env.MODEL_CHATTER,
    system, user,
    schema: BatchSchema, schemaName: "zone_souls",
    maxTokens: 8000,
  });
  return parsed.souls;
}

async function main() {
  const db = pool();
  let totalGenerated = 0;
  for (const zone of ZONES) {
    console.log(`\n=== ${zone.name} (lvl ${zone.level_low}-${zone.level_high}) ===`);
    const souls = await generateZone(zone);
    console.log(`  generated ${souls.length} souls`);

    // Get max guid + entry to allocate fresh ranges
    const [maxRows] = await db.execute<RowDataPacket[]>(
      `SELECT
         COALESCE(MAX(creature_guid), 5400000) AS maxguid,
         COALESCE(MAX(creature_entry), 80000) AS maxentry
       FROM ai_mmo.soul WHERE creature_guid IS NOT NULL`,
    );
    let nextGuid = (maxRows[0]!.maxguid as number) + 1;
    let nextEntry = (maxRows[0]!.maxentry as number) + 1;

    // Insert community for this zone
    const [commRes] = await db.execute<ResultSetHeader>(
      `INSERT INTO community (name, kind, zone, description, story_arc)
       VALUES (?, 'neighborhood', ?, ?, ?)`,
      [
        `${zone.name} Folk`,
        zone.name,
        `Inhabitants of ${zone.name}. ${zone.flavor}`,
        `Daily life in a level ${zone.level_low}-${zone.level_high} zone.`,
      ],
    );
    const communityId = commRes.insertId;

    for (const s of souls) {
      const gender: "M" | "F" = Math.random() < 0.5 ? "M" : "F";
      const personaJson = {
        ...s,
        race: "Human",
        gender,
        location: { zone: zone.name, venue: zone.name, stationary: false },
        family: [],
        relationships: [],
        schedule: { morning: "starts the day's work", afternoon: "the work continues", night: "rests for tomorrow" },
        gossip_topics: s.recent_events ?? [],
        faction: { loyalty: "Alliance", hatreds: [] },
      };
      const [soulRes] = await db.execute<ResultSetHeader>(
        `INSERT INTO soul (name, persona_json, primary_goal, faction, spawn_zone, map,
                            home_x, home_y, home_z, work_x, work_y, work_z)
         VALUES (?, CAST(? AS JSON), ?, 'alliance', ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          s.name, JSON.stringify(personaJson), s.arc.slice(0, 250), zone.name,
          zone.map,
          zone.x, zone.y, zone.z,
          zone.x + 5 + Math.random() * 20, zone.y + 5 + Math.random() * 20, zone.z,
        ],
      );
      const soulId = soulRes.insertId;

      // Membership
      await db.execute(
        `INSERT INTO soul_community (soul_id, community_id, role) VALUES (?, ?, 'member')`,
        [soulId, communityId],
      );

      // Create a custom creature_template for this soul, matching zone level range
      const creatureLevel = Math.floor(zone.level_low + Math.random() * (zone.level_high - zone.level_low + 1));
      const occ = (s.occupation || "Citizen").slice(0, 48).replace(/'/g, "''");
      const name = s.name.replace(/'/g, "''");
      const [colRows] = await db.execute<Array<{ COLUMN_NAME: string } & RowDataPacket>>(
        `SELECT COLUMN_NAME FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA='acore_world' AND TABLE_NAME='creature_template'
         ORDER BY ORDINAL_POSITION`,
      );
      const cols = (colRows as Array<{ COLUMN_NAME: string }>).map((r) => r.COLUMN_NAME);
      const insertCols = cols.map((c) => (c.toLowerCase() === "rank" ? "`rank`" : c)).join(", ");
      const selectExprs = cols.map((c) => {
        if (c === "entry") return String(nextEntry);
        if (c === "name") return `'${name}'`;
        if (c === "subname") return `'${occ}'`;
        if (c === "minlevel") return String(creatureLevel);
        if (c === "maxlevel") return String(creatureLevel);
        return c.toLowerCase() === "rank" ? "`rank`" : c;
      }).join(", ");
      await db.execute(
        `INSERT INTO acore_world.creature_template (${insertCols})
         SELECT ${selectExprs} FROM acore_world.creature_template WHERE entry = 1723
         ON DUPLICATE KEY UPDATE name = VALUES(name)`,
      );

      // Display ID
      const model = (gender === "F" ? RACE_F_MODELS : RACE_M_MODELS)[
        Math.floor(Math.random() * RACE_F_MODELS.length)
      ];
      await db.execute(
        `INSERT INTO acore_world.creature_template_model (CreatureID, Idx, CreatureDisplayID, DisplayScale, Probability)
         VALUES (?, 0, ?, 1, 1)
         ON DUPLICATE KEY UPDATE CreatureDisplayID = VALUES(CreatureDisplayID)`,
        [nextEntry, model],
      );

      // Spawn the creature in the world (jittered around anchor)
      const sx = zone.x + (Math.random() - 0.5) * 30;
      const sy = zone.y + (Math.random() - 0.5) * 30;
      const sz = zone.z;
      await db.execute(
        `INSERT INTO acore_world.creature
          (guid, id1, map, zoneId, areaId, spawnMask, phaseMask,
           position_x, position_y, position_z, orientation,
           spawntimesecs, curhealth, MovementType, Comment)
         VALUES (?, ?, ?, 0, 0, 1, 1, ?, ?, ?, 0, 300, 100, 1, ?)`,
        [nextGuid, nextEntry, zone.map, sx, sy, sz, `ai-mmo soul: ${s.name} (${zone.name})`],
      );

      // Update soul row with creature_guid + entry
      await db.execute(
        `UPDATE ai_mmo.soul SET creature_guid = ?, creature_entry = ? WHERE id = ?`,
        [nextGuid, nextEntry, soulId],
      );

      nextGuid++;
      nextEntry++;
      totalGenerated++;
    }
    console.log(`  spawned ${souls.length} in ${zone.name}`);
  }
  console.log();
  console.log(`Total new souls: ${totalGenerated} across ${ZONES.length} zones`);
  await closePool();
}

main().catch((err) => {
  console.error("FAILED:", err);
  process.exit(1);
});
