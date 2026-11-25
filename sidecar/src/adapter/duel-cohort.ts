// The exact fixed duel cohort (3.3.5 AI_MMO_SOUL_AUTONOMOUS_DUEL_GUIDS) rebuilt from the realm's own soul mapping:
// the soul_playerbot bodies of the continuous-life cohort, exactly AI_MMO_FIXED_COHORT_SIZE of them, else none
// (AiMmoContinuousDuel::Cohort is exact or empty). Shared by adapter.config (soul_duel) and the duel controller.

import { cohortMembers, lifeCohortSouls, type CohortMember } from "./cohort.ts";
import { fixedCohortSize } from "../jev.ts";

/** AI_MMO_SOUL_AUTONOMOUS_DUEL_ENABLED: the 3.3.5 native switch (AiMmoContinuousDuel::Enabled). */
export function autonomousDuelEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.AI_MMO_SOUL_AUTONOMOUS_DUEL_ENABLED === "1";
}

function exactSize(): number | null {
  try {
    return fixedCohortSize();
  } catch {
    return null;
  }
}

async function mappedBodies(): Promise<CohortMember[]> {
  const size = exactSize();
  const souls = lifeCohortSouls();
  if (size === null || souls.length !== size) return [];
  const members = await cohortMembers(souls);
  return members.length === size ? members : [];
}

/** Injectable in tests (the adapter tests run without a database). */
export const duelCohort: { bodies: () => Promise<CohortMember[]> } = { bodies: mappedBodies };

/** adapter.config soul_duel for Forever: the native switch and the exact cohort's bodies. */
export async function soulDuelConfig(): Promise<{ enabled: boolean; guids: number[] }> {
  if (!autonomousDuelEnabled()) return { enabled: false, guids: [] };
  const guids = (await duelCohort.bodies()).map((m) => m.character_guid);
  return { enabled: guids.length > 0, guids };
}
