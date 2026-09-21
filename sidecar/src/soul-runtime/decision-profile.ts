import type { Pool, RowDataPacket } from "mysql2/promise";
import { SyntheticPlayerProfileSchema } from "../living-population.ts";

const DecisionProfileSchema = SyntheticPlayerProfileSchema.pick({
  preferred_content: true, preferred_roles: true, skill_level: true,
  social_openness: true, helpfulness: true, competitiveness: true,
});

/** Saved inclinations are context, never capability, consent or a chosen action. */
export async function readDecisionProfile(db: Pick<Pool, "execute">, soulId: number) {
  const [rows] = await db.execute<RowDataPacket[]>(`SELECT preferred_content_json,preferred_roles_json,
    skill_level,social_openness,helpfulness,competitiveness
    FROM soul_player_profile WHERE soul_id=? LIMIT 1`, [soulId]);
  const row = rows[0];
  if (!row) return null; // Do not regenerate identity when persisted evidence is absent.
  const json = (value: unknown) => typeof value === "string" ? JSON.parse(value) : value;
  try {
    const result = DecisionProfileSchema.safeParse({
      preferred_content: json(row.preferred_content_json), preferred_roles: json(row.preferred_roles_json),
      skill_level: row.skill_level, social_openness: row.social_openness,
      helpfulness: row.helpfulness, competitiveness: row.competitiveness,
    });
    return result.success ? { source: "persisted_player_profile" as const, ...result.data } : null;
  } catch { return null; }
}
