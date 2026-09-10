import type { Pool, PoolConnection, RowDataPacket } from "mysql2/promise";
import { generateSyntheticPlayerProfile, SyntheticPlayerProfileSchema } from "../living-population.ts";
export async function readPlayerProfile(db: Pool | PoolConnection, soulId: number, lock = false) {
  const [rows] = await db.execute<RowDataPacket[]>("SELECT * FROM soul_player_profile WHERE soul_id=? LIMIT 1" + (lock ? " FOR SHARE" : ""), [soulId]);
  const row = rows[0];
  if (!row) return generateSyntheticPlayerProfile(soulId, process.env.LIVING_POPULATION_SEED ?? "ai-mmo-public-v1");
  const json = (value: unknown) => typeof value === "string" ? JSON.parse(value) : value;
  return SyntheticPlayerProfileSchema.parse({ ...row, play_schedule: json(row.play_schedule_json),
    preferred_content: json(row.preferred_content_json), preferred_roles: json(row.preferred_roles_json),
    rp_intensity: Number(row.rp_intensity), helpfulness: Number(row.helpfulness),
    social_openness: Number(row.social_openness), competitiveness: Number(row.competitiveness) });
}
