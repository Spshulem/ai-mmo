import type { Pool, RowDataPacket } from "mysql2/promise";
import { readExecutionExperience } from "./execution-experience.ts";

function parsed(value: unknown) {
  return typeof value === "string" ? JSON.parse(value) : value ?? null;
}

/** The same self-state for dialogue and activity choices, independent of model routing. */
export async function readDecisionLifeContext(db: Pick<Pool, "execute">, soulId: number) {
  const [rows] = await db.execute<RowDataPacket[]>(`SELECT m.state_json motivation,
    a.activity_id,a.purpose_text current_purpose,a.scope_json current_scope,a.state activity_state,
    UNIX_TIMESTAMP(a.expires_at)*1000 expires_at_ms
    FROM soul_life_state s
    LEFT JOIN soul_motivation_revision m ON m.soul_id=s.soul_id AND m.version=s.motivation_version
    LEFT JOIN soul_activity_plan a ON a.activity_id=s.active_activity_id
      AND a.state IN ('approved','active') AND a.expires_at>NOW(3)
    WHERE s.soul_id=?`, [soulId]);
  const row = rows[0];
  return {
    persistent_motivation: parsed(row?.motivation),
    current_activity: row?.activity_id ? {
      purpose: row.current_purpose, scope: parsed(row.current_scope), state: row.activity_state,
      expires_at_ms: Number(row.expires_at_ms),
    } : null,
    execution_experience: row ? await readExecutionExperience(db, soulId) : null,
  };
}
