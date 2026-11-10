// Which bodies the soul-adapter families watch, derived from the realm's own
// soul-mapped characters (soul_playerbot) instead of character GUID lists copied
// from the 3.3.5 realm. Soul ids are realm-neutral; character guids are not.
//
// - Living-world cohort (LIVING_WORLD_COHORT, native evidence on): native
//   sessions, the 09_native_sessions.lua manifest.
// - Continuous-life cohort (SOUL_JEV_COHORT in hybrid mode at the fixed size):
//   the life hub, party departure (3.3.5 AI_MMO_SOUL_PARTY_DEPARTURE_GUIDS).

import type { RowDataPacket } from "mysql2";
import { pool } from "../db.ts";
import { jevConfig } from "../jev.ts";
import { livingWorldConfig } from "../living-world/config.ts";
import { gatheringObservationCohort } from "../soul-runtime/continuous-life-route.ts";

export interface CohortMember {
  soul_id: number;
  character_guid: number;
}

/** Soul ids of the living-world native cohort ([] when native evidence is off or misconfigured). */
export function livingWorldCohortSouls(source: Record<string, string | undefined> = process.env): number[] {
  try {
    const config = livingWorldConfig(source);
    return config.enabled && config.nativeEvidence ? config.cohort : [];
  } catch {
    return [];
  }
}

/** Soul ids of the continuous-life fixed cohort ([] unless hybrid at the fixed size). */
export function lifeCohortSouls(): number[] {
  try {
    return [...gatheringObservationCohort(jevConfig())];
  } catch {
    return [];
  }
}

interface MemberRow extends RowDataPacket {
  soul_id: number;
  character_guid: number;
}

/** soul_playerbot rows for `souls`, one body per soul, ordered by soul id. */
export async function cohortMembers(souls: readonly number[]): Promise<CohortMember[]> {
  const ids = [...new Set(souls.filter((id) => Number.isSafeInteger(id) && id > 0))];
  if (ids.length === 0) return [];
  const [rows] = await pool().execute<MemberRow[]>(
    `SELECT soul_id, character_guid FROM soul_playerbot WHERE soul_id IN (${ids.map(() => "?").join(",")}) ORDER BY soul_id`,
    ids,
  );
  const seen = new Set<number>();
  const out: CohortMember[] = [];
  for (const row of rows) {
    const member = { soul_id: Number(row.soul_id), character_guid: Number(row.character_guid) };
    if (!Number.isSafeInteger(member.character_guid) || member.character_guid <= 0 || seen.has(member.character_guid)) continue;
    seen.add(member.character_guid);
    out.push(member);
  }
  return out;
}
