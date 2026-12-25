// Deterministically expand the durable simulated population without an LLM.
// Dry-run by default; --apply is required for database writes.

import { config } from "dotenv";
import { resolve } from "node:path";
import type { Pool, PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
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
  "Abbott", "Bishop", "Cross", "Drake", "Everett", "Fields", "Gibson", "Holland",
  "Iverson", "Jennings", "King", "Lowell", "Mitchell", "Noble", "Oakley", "Pierce",
  "Quincy", "Rhodes", "Sutton", "Thatcher", "Ulrich", "Vaughn", "West", "York",
  "Adler", "Blake", "Cannon", "Dunlap", "Farley", "Goodwin", "Holt", "Kendall",
  "Lloyd", "Madden", "Norris", "Pope", "Riggs", "Stone", "Tyler", "Wells",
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

interface PopulationPlan {
  existing: number;
  reusable: number;
  needed: number;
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

function targetArg(): { target: number; mode: "total_souls" | "embodied_capacity" } {
  const totalFlag = Bun.argv.find((item) => item.startsWith("--target="));
  const embodiedFlag = Bun.argv.find((item) => item.startsWith("--target-embodied="));
  if (totalFlag && embodiedFlag) throw new Error("use either --target or --target-embodied, not both");
  const mode = embodiedFlag
    ? "embodied_capacity" as const
    : totalFlag
      ? "total_souls" as const
      : process.env.LIVING_EMBODIED_TARGET
        ? "embodied_capacity" as const
        : "total_souls" as const;
  const target = Number(
    embodiedFlag?.split("=", 2)[1]
      ?? totalFlag?.split("=", 2)[1]
      ?? (mode === "embodied_capacity" ? process.env.LIVING_EMBODIED_TARGET : process.env.LIVING_POPULATION_TARGET)
      ?? 1000,
  );
  if (!Number.isInteger(target) || target < 1 || target > FIRST_NAMES.length * LAST_NAMES.length) {
    throw new Error(`target must be an integer from 1 to ${FIRST_NAMES.length * LAST_NAMES.length}`);
  }
  return { target, mode };
}

async function populationPlan(
  connection: Pool | PoolConnection,
  target: number,
  mode: "total_souls" | "embodied_capacity",
): Promise<PopulationPlan> {
  if (mode === "total_souls") {
    const [countRows] = await connection.execute<PopulationCountRow[]>(`SELECT COUNT(*) count FROM soul`);
    const existing = Number(countRows[0]?.count ?? 0);
    return { existing, reusable: 0, needed: Math.max(0, target - existing) };
  }

  const [mappedRows] = await connection.execute<PopulationCountRow[]>(
    `SELECT COUNT(*) count FROM soul_playerbot`,
  );
  const [reusableRows] = await connection.execute<PopulationCountRow[]>(
    `SELECT COUNT(*) count
       FROM soul s
       JOIN soul_player_profile pp ON pp.soul_id = s.id
       LEFT JOIN soul_playerbot p ON p.soul_id = s.id
      WHERE p.soul_id IS NULL
        AND s.creature_guid IS NULL
        AND s.is_adventurer = FALSE
        AND JSON_EXTRACT(s.persona_json, '$.generated_without_model') = TRUE
        AND NOT EXISTS (SELECT 1 FROM memory m WHERE m.soul_id = s.id)
        AND NOT EXISTS (SELECT 1 FROM soul_program sp WHERE sp.soul_id = s.id)`,
  );
  const existing = Number(mappedRows[0]?.count ?? 0);
  const reusable = Number(reusableRows[0]?.count ?? 0);
  return { existing, reusable, needed: Math.max(0, target - existing - reusable) };
}

async function main(): Promise<void> {
  const apply = Bun.argv.includes("--apply");
  const { target, mode: targetMode } = targetArg();
  const populationSeed = process.env.LIVING_POPULATION_SEED ?? "ai-mmo-public-v1";
  const db = pool();
  if (!apply) {
    const plan = await populationPlan(db, target, targetMode);
    console.log(JSON.stringify({ mode: "dry_run", target_mode: targetMode, target, ...plan, to_create: plan.needed, model_cost_usd: 0 }, null, 2));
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
    const plan = await populationPlan(connection, target, targetMode);
    const { existing: existingCount, needed } = plan;
    console.log(JSON.stringify({ mode: "apply", target_mode: targetMode, target, ...plan, to_create: needed, model_cost_usd: 0 }, null, 2));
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
    const capacity = existingCount + plan.reusable + made;
    console.log(`Applied ${made} zero-LLM simulated souls; ${targetMode === "embodied_capacity" ? "embodied capacity" : "durable population"} is now ${capacity}.`);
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
