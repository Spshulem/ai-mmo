import { config } from "dotenv";
import { resolve } from "node:path";
import type { RowDataPacket } from "mysql2/promise";
import { generateSyntheticPlayerProfile } from "../src/living-population.ts";
import { parsePopulationSeed } from "./cli.ts";

config({ path: resolve(import.meta.dir, "../../.env") });
const { pool, closePool } = await import("../src/db.ts");

interface SoulIdRow extends RowDataPacket { id: number }
const apply = process.argv.includes("--apply");
const populationSeed = parsePopulationSeed(process.argv.slice(2), process.env.LIVING_POPULATION_SEED ?? "ai-mmo-public-v1");

const db = pool();
try {
  const [souls] = await db.execute<SoulIdRow[]>(`SELECT id FROM soul ORDER BY id`);
  const profiles = souls.map((soul) => ({ soulId: soul.id, profile: generateSyntheticPlayerProfile(soul.id, populationSeed) }));
  const mix = profiles.reduce<Record<string, number>>((counts, item) => {
    counts[item.profile.profile_mode] = (counts[item.profile.profile_mode] ?? 0) + 1;
    return counts;
  }, {});
  console.log(JSON.stringify({ mode: apply ? "apply" : "dry_run", souls: profiles.length, mix, generator: "living-player-v1" }, null, 2));
  if (!apply) {
    console.log("Dry run only. Re-run with --apply after reviewing the distribution.");
  } else {
    for (const { soulId, profile: p } of profiles) {
      await db.execute(
        `INSERT INTO soul_player_profile
          (soul_id, profile_mode, fictional_region, timezone_name, age_band, fictional_occupation,
           life_context, play_schedule_json, preferred_content_json, preferred_roles_json, skill_level,
           chat_style, chat_cadence, rp_intensity, social_openness, helpfulness, competitiveness,
           disclosure_label, generator_version, generation_seed)
         VALUES (?, ?, ?, ?, ?, ?, ?, CAST(? AS JSON), CAST(? AS JSON), CAST(? AS JSON), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE profile_mode=VALUES(profile_mode), fictional_region=VALUES(fictional_region),
           timezone_name=VALUES(timezone_name), age_band=VALUES(age_band), fictional_occupation=VALUES(fictional_occupation),
           life_context=VALUES(life_context), play_schedule_json=VALUES(play_schedule_json),
           preferred_content_json=VALUES(preferred_content_json), preferred_roles_json=VALUES(preferred_roles_json),
           skill_level=VALUES(skill_level), chat_style=VALUES(chat_style), chat_cadence=VALUES(chat_cadence),
           rp_intensity=VALUES(rp_intensity), social_openness=VALUES(social_openness),
           helpfulness=VALUES(helpfulness), competitiveness=VALUES(competitiveness),
           disclosure_label=VALUES(disclosure_label), generator_version=VALUES(generator_version),
           generation_seed=VALUES(generation_seed)`,
        [soulId, p.profile_mode, p.fictional_region, p.timezone_name, p.age_band, p.fictional_occupation,
          p.life_context, JSON.stringify(p.play_schedule), JSON.stringify(p.preferred_content),
          JSON.stringify(p.preferred_roles), p.skill_level, p.chat_style, p.chat_cadence, p.rp_intensity,
          p.social_openness, p.helpfulness, p.competitiveness, p.disclosure_label, p.generator_version, p.generation_seed]);
      await db.execute(`INSERT IGNORE INTO soul_population_state (soul_id) VALUES (?)`, [soulId]);
    }
    console.log(`Applied ${profiles.length} stable synthetic-player profiles.`);
  }
} finally {
  await closePool();
}
