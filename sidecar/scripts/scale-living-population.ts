// Deterministically expand the durable simulated population without an LLM.
// Dry-run by default; --apply is required for database writes.

import { config } from "dotenv";
import { resolve } from "node:path";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { generateSyntheticPlayerProfile } from "../src/living-population.ts";
import {
  ACORE_POPULATION_RACES,
  FOREVER_POPULATION_RACES,
  resolveCoreDialect,
  type CoreDialect,
} from "../src/core-dialect.ts";

config({ path: resolve(import.meta.dir, "../../.env") });
const { pool, closePool } = await import("../src/db.ts");

const FIRST_NAMES = [
  "Alden", "Brenna", "Caleb", "Daria", "Elias", "Fiona", "Gavin", "Holly",
  "Isaac", "Jenna", "Kieran", "Lena", "Marek", "Nora", "Owen", "Priya",
  "Quinn", "Raina", "Silas", "Tessa", "Ulric", "Vera", "Wesley", "Xenia",
  "Yara", "Zane", "Amara", "Brody", "Celia", "Derek", "Elena", "Felix",
  "Greta", "Harris", "Imani", "Jonah", "Keira", "Leon", "Mina", "Nolan",
] as const;
const LAST_NAMES = [
  "Ashford", "Bennett", "Carter", "Dalton", "Ellis", "Foster", "Grant", "Hayes",
  "Irwin", "Jordan", "Keller", "Lawson", "Mercer", "Nash", "Osborne", "Parker",
  "Reed", "Sawyer", "Turner", "Underwood", "Vale", "Walker", "Young", "Zimmer",
  "Archer", "Brooks", "Cole", "Dawson", "Emery", "Flynn", "Gray", "Hart",
  "Ingram", "James", "Knox", "Lane", "Morris", "North", "Price", "Rowan",
] as const;
const CLASSES = ["warrior", "paladin", "hunter", "rogue", "priest", "shaman", "mage", "warlock", "druid"] as const;
const ZONES = ["Elwynn Forest", "Westfall", "Dun Morogh", "Darkshore", "Durotar", "Mulgore", "Tirisfal Glades", "The Barrens"] as const;
const POPULATION_SCALE_LOCK = "ai_mmo_population_scale_v1";

interface PopulationCountRow extends RowDataPacket {
  count: number | string;
}

interface AdvisoryLockRow extends RowDataPacket {
  acquired: number | string | null;
}

export function scaledSoulName(index: number): string {
  if (!Number.isInteger(index) || index < 0 || index >= FIRST_NAMES.length * LAST_NAMES.length) {
    throw new Error(`population index must be 0..${FIRST_NAMES.length * LAST_NAMES.length - 1}`);
  }
  return `${FIRST_NAMES[index % FIRST_NAMES.length]} ${LAST_NAMES[Math.floor(index / FIRST_NAMES.length)]}`;
}

export function scaledSoulPersona(
  name: string,
  index: number,
  dialect: CoreDialect = resolveCoreDialect().dialect,
) {
  const races = dialect === "forever" ? FOREVER_POPULATION_RACES : ACORE_POPULATION_RACES;
  const race = races[index % races.length]!;
  const cls = CLASSES[(index * 7) % CLASSES.length]!;
  const zone = ZONES[(index * 11) % ZONES.length]!;
  return {
    name, race, class: cls, gender: index % 2 === 0 ? "F" : "M",
    occupation: "adventurer",
    location: { zone, venue: "on the road", stationary: false },
    personality: "A synthetic MMO player with stable preferences, memory, and an ordinary player voice.",
    generated_without_model: true,
  };
}

function targetArg(): number {
  const flag = Bun.argv.find((item) => item.startsWith("--target="));
  const target = Number(flag?.split("=", 2)[1] ?? process.env.LIVING_POPULATION_TARGET ?? 1000);
  if (!Number.isInteger(target) || target < 1 || target > FIRST_NAMES.length * LAST_NAMES.length) {
    throw new Error(`target must be an integer from 1 to ${FIRST_NAMES.length * LAST_NAMES.length}`);
  }
  return target;
}

async function main(): Promise<void> {
  const apply = Bun.argv.includes("--apply");
  const target = targetArg();
  const populationSeed = process.env.LIVING_POPULATION_SEED ?? "ai-mmo-public-v1";
  const db = pool();
  if (!apply) {
    const [countRows] = await db.execute<PopulationCountRow[]>(`SELECT COUNT(*) count FROM soul`);
    const existingCount = Number(countRows[0]?.count ?? 0);
    const needed = Math.max(0, target - existingCount);
    console.log(JSON.stringify({ mode: "dry_run", target, existing: existingCount, to_create: needed, model_cost_usd: 0 }, null, 2));
    return;
  }

  const connection = await db.getConnection();
  let transactionOpen = false;
  let lockHeld = false;
  try {
    const [lockRows] = await connection.execute<AdvisoryLockRow[]>(
      `SELECT GET_LOCK(?, 10) AS acquired`,
      [POPULATION_SCALE_LOCK],
    );
    if (Number(lockRows[0]?.acquired) !== 1) {
      throw new Error("another population scale operation is already running");
    }
    lockHeld = true;
    await connection.beginTransaction();
    transactionOpen = true;
    const [countRows] = await connection.execute<PopulationCountRow[]>(`SELECT COUNT(*) count FROM soul`);
    const existingCount = Number(countRows[0]?.count ?? 0);
    const needed = Math.max(0, target - existingCount);
    console.log(JSON.stringify({ mode: "apply", target, existing: existingCount, to_create: needed, model_cost_usd: 0 }, null, 2));
    if (needed === 0) {
      await connection.commit();
      transactionOpen = false;
      return;
    }

    const [nameRows] = await connection.execute<Array<RowDataPacket & { name: string }>>(`SELECT name FROM soul`);
    const existingNames = new Set(nameRows.map((row) => row.name.toLowerCase()));
    let made = 0;
    for (let index = 0; index < FIRST_NAMES.length * LAST_NAMES.length && made < needed; index++) {
      const name = scaledSoulName(index);
      if (existingNames.has(name.toLowerCase())) continue;
      const persona = scaledSoulPersona(name, index);
      const faction = ["Orc", "Troll", "Tauren", "Undead", "BloodElf"].includes(persona.race) ? "horde" : "alliance";
      const [created] = await connection.execute<ResultSetHeader>(
        `INSERT INTO soul
          (creature_guid, creature_entry, name, persona_json, primary_goal, faction,
           is_playerbot, is_adventurer, spawn_zone)
         VALUES (NULL, NULL, ?, CAST(? AS JSON), ?, ?, 0, 0, ?)`,
        [name, JSON.stringify(persona), "Make steady progress and be useful to groups.", faction, persona.location.zone],
      );
      const p = generateSyntheticPlayerProfile(created.insertId, populationSeed);
      await connection.execute(
        `INSERT INTO soul_player_profile
          (soul_id, profile_mode, fictional_region, timezone_name, age_band, fictional_occupation,
           life_context, play_schedule_json, preferred_content_json, preferred_roles_json, skill_level,
           chat_style, chat_cadence, rp_intensity, social_openness, helpfulness, competitiveness,
           disclosure_label, generator_version, generation_seed)
         VALUES (?, ?, ?, ?, ?, ?, ?, CAST(? AS JSON), CAST(? AS JSON), CAST(? AS JSON), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [created.insertId, p.profile_mode, p.fictional_region, p.timezone_name, p.age_band,
          p.fictional_occupation, p.life_context, JSON.stringify(p.play_schedule),
          JSON.stringify(p.preferred_content), JSON.stringify(p.preferred_roles), p.skill_level,
          p.chat_style, p.chat_cadence, p.rp_intensity, p.social_openness, p.helpfulness,
          p.competitiveness, p.disclosure_label, p.generator_version, p.generation_seed],
      );
      await connection.execute(`INSERT INTO soul_population_state (soul_id) VALUES (?)`, [created.insertId]);
      existingNames.add(name.toLowerCase());
      made++;
    }
    if (made !== needed) throw new Error(`name pool exhausted after creating ${made} of ${needed}`);
    await connection.commit();
    transactionOpen = false;
    console.log(`Applied ${made} zero-LLM simulated souls; durable population is now ${existingCount + made}.`);
  } catch (error) {
    if (transactionOpen) await connection.rollback();
    throw error;
  } finally {
    if (lockHeld) {
      await connection.execute(`SELECT RELEASE_LOCK(?)`, [POPULATION_SCALE_LOCK]);
    }
    connection.release();
  }
}

if (import.meta.main) main().catch((error) => {
  console.error("FAILED:", error instanceof Error ? error.message : error);
  process.exitCode = 1;
}).finally(closePool);
