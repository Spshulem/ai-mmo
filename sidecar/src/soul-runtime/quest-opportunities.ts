import type { Pool, RowDataPacket } from "mysql2/promise";

// Persisted positions supply hints, never permission. Lua checks the current
// giver and CanTakeQuest/CanAddQuest; the executor repeats native checks.
export async function nearbyQuestHints(db: Pick<Pool, "execute">,
  candidates: Array<{ soul_id: number; character_guid: number }>) {
  if (!candidates.length) return candidates.map(candidate => ({ ...candidate, quest_hints: [] as number[] }));
  const ids = candidates.slice(0, 20).map(candidate => candidate.soul_id);
  const [rows] = await db.execute<RowDataPacket[]>(`SELECT DISTINCT p.soul_id,t.ID quest
    FROM soul_playerbot p
    JOIN acore_characters.characters c ON c.guid=p.character_guid AND c.online=1
    JOIN acore_world.creature npc ON npc.map=c.map
      AND npc.position_x BETWEEN c.position_x-80 AND c.position_x+80
      AND npc.position_y BETWEEN c.position_y-80 AND c.position_y+80
      AND POW(npc.position_x-c.position_x,2)+POW(npc.position_y-c.position_y,2)+POW(npc.position_z-c.position_z,2)<=6400
    JOIN acore_world.creature_queststarter starter ON starter.id=npc.id1
    JOIN acore_world.quest_template t ON t.ID=starter.quest
    LEFT JOIN acore_characters.character_queststatus q ON q.guid=c.guid AND q.quest=t.ID
    LEFT JOIN acore_characters.character_queststatus_rewarded reward ON reward.guid=c.guid AND reward.quest=t.ID
    WHERE p.soul_id IN (${ids.map(() => "?").join(",")})
      AND (q.quest IS NULL OR q.status=0) AND reward.quest IS NULL
    ORDER BY p.soul_id,t.ID LIMIT 400`, ids);
  return candidates.map(candidate => ({ ...candidate, quest_hints: rows
    .filter(row => Number(row.soul_id) === candidate.soul_id).map(row => Number(row.quest))
    .filter(id => Number.isSafeInteger(id) && id > 0).slice(0, 20) }));
}

export function acquisitionTarget(payload: unknown, targetId: number): boolean {
  if (!payload || typeof payload !== "object" || !("eligible_quests" in payload) ||
      !Array.isArray(payload.eligible_quests)) return false;
  return payload.eligible_quests.some(quest => quest && typeof quest === "object" &&
    quest.id === targetId && quest.stage === "available_to_accept" &&
    quest.progress_source === "native_eligibility_observation");
}
