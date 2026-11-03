import type { Pool, RowDataPacket } from "mysql2/promise";

export function pendingKillEntries(row: Record<string, unknown>): number[] {
  if (Number(row.status) !== 3) return [];
  return Array.from({ length: 4 }, (_, i) => i + 1).flatMap(slot => {
    const entry = Number(row[`RequiredNpcOrGo${slot}`]);
    return Number.isSafeInteger(entry) && entry > 0 && entry <= 0xffffffff &&
      Number(row[`mobcount${slot}`] ?? 0) < Number(row[`RequiredNpcOrGoCount${slot}`]) ? [entry] : [];
  });
}

// Bounded persisted hints, never a path/readiness assertion or permission.
// This radius mirrors the native owned-kill spawn selector, not a new gate.
export async function nearbyKillRouteHints(db: Pick<Pool, "execute">, characterGuid: number,
  held: Record<string, unknown>[]): Promise<Map<number, number>> {
  const entries = [...new Set(held.slice(0, 20).flatMap(pendingKillEntries))];
  if (!entries.length) return new Map();
  const [rows] = await db.execute<RowDataPacket[]>(`SELECT npc.id1 entry,
    MIN(SQRT(POW(npc.position_x-c.position_x,2)+POW(npc.position_y-c.position_y,2)+
      POW(npc.position_z-c.position_z,2))) distance_yards
    FROM acore_world.creature npc JOIN acore_characters.characters c ON c.guid=? AND c.online=1
    WHERE npc.id1 IN (${entries.map(() => "?").join(",")}) AND npc.map=c.map
      AND npc.position_x BETWEEN c.position_x-1500 AND c.position_x+1500
      AND npc.position_y BETWEEN c.position_y-1500 AND c.position_y+1500
      AND POW(npc.position_x-c.position_x,2)+POW(npc.position_y-c.position_y,2)+
        POW(npc.position_z-c.position_z,2)<=2250000
    GROUP BY npc.id1 LIMIT 80`, [characterGuid, ...entries]);
  return new Map(rows.flatMap(row => {
    const entry = Number(row.entry), distance = Number(row.distance_yards);
    return entries.includes(entry) && row.distance_yards != null && Number.isFinite(distance) &&
      distance >= 0 && distance <= 1500 ? [[entry, Math.round(distance)] as const] : [];
  }));
}

export function killRouteHint(row: Record<string, unknown>, hints: Map<number, number>) {
  const pending = pendingKillEntries(row);
  if (!pending.length) return null;
  const known = pending.flatMap(entry => hints.has(entry) ? [hints.get(entry)!] : []);
  return { kind: "unfinished_creature_objective", native_selection_radius_yards: 1500,
    nearest_known_spawn_yards: known.length ? Math.min(...known) : null,
    source: "persisted_same_map_spawn_hint", native_path_verified: false };
}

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
      AND (EXISTS(SELECT 1 FROM acore_world.creature_questender ce JOIN acore_world.creature ec ON ec.id1=ce.id
          WHERE ce.quest=t.ID AND ec.map=c.map AND ec.position_x BETWEEN c.position_x-1500 AND c.position_x+1500
            AND ec.position_y BETWEEN c.position_y-1500 AND c.position_y+1500
            AND POW(ec.position_x-c.position_x,2)+POW(ec.position_y-c.position_y,2)+POW(ec.position_z-c.position_z,2)<=2250000)
        OR EXISTS(SELECT 1 FROM acore_world.gameobject_questender ge JOIN acore_world.gameobject eg ON eg.id=ge.id
          WHERE ge.quest=t.ID AND eg.map=c.map AND eg.position_x BETWEEN c.position_x-1500 AND c.position_x+1500
            AND eg.position_y BETWEEN c.position_y-1500 AND c.position_y+1500
            AND POW(eg.position_x-c.position_x,2)+POW(eg.position_y-c.position_y,2)+POW(eg.position_z-c.position_z,2)<=2250000))
      AND (t.RequiredNpcOrGo1<=0 OR EXISTS(SELECT 1 FROM acore_world.creature kc WHERE kc.id1=t.RequiredNpcOrGo1 AND kc.map=c.map
          AND kc.position_x BETWEEN c.position_x-1500 AND c.position_x+1500 AND kc.position_y BETWEEN c.position_y-1500 AND c.position_y+1500
          AND POW(kc.position_x-c.position_x,2)+POW(kc.position_y-c.position_y,2)+POW(kc.position_z-c.position_z,2)<=2250000))
      AND (t.RequiredNpcOrGo2<=0 OR EXISTS(SELECT 1 FROM acore_world.creature kc WHERE kc.id1=t.RequiredNpcOrGo2 AND kc.map=c.map
          AND kc.position_x BETWEEN c.position_x-1500 AND c.position_x+1500 AND kc.position_y BETWEEN c.position_y-1500 AND c.position_y+1500
          AND POW(kc.position_x-c.position_x,2)+POW(kc.position_y-c.position_y,2)+POW(kc.position_z-c.position_z,2)<=2250000))
      AND (t.RequiredNpcOrGo3<=0 OR EXISTS(SELECT 1 FROM acore_world.creature kc WHERE kc.id1=t.RequiredNpcOrGo3 AND kc.map=c.map
          AND kc.position_x BETWEEN c.position_x-1500 AND c.position_x+1500 AND kc.position_y BETWEEN c.position_y-1500 AND c.position_y+1500
          AND POW(kc.position_x-c.position_x,2)+POW(kc.position_y-c.position_y,2)+POW(kc.position_z-c.position_z,2)<=2250000))
      AND (t.RequiredNpcOrGo4<=0 OR EXISTS(SELECT 1 FROM acore_world.creature kc WHERE kc.id1=t.RequiredNpcOrGo4 AND kc.map=c.map
          AND kc.position_x BETWEEN c.position_x-1500 AND c.position_x+1500 AND kc.position_y BETWEEN c.position_y-1500 AND c.position_y+1500
          AND POW(kc.position_x-c.position_x,2)+POW(kc.position_y-c.position_y,2)+POW(kc.position_z-c.position_z,2)<=2250000))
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
