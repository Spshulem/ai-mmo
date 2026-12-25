import type { Pool, RowDataPacket } from "mysql2/promise";
import { resolveCoreDialect, type CoreDialectConfig } from "../core-dialect.ts";
import { killRouteHintSql, nearbyQuestHintSql } from "./quest-dialect.ts";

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
  held: Record<string, unknown>[], dialect: CoreDialectConfig = resolveCoreDialect()): Promise<Map<number, number>> {
  const entries = [...new Set(held.slice(0, 20).flatMap(pendingKillEntries))];
  if (!entries.length) return new Map();
  const [rows] = await db.execute<RowDataPacket[]>(killRouteHintSql(dialect, entries.length), [characterGuid, ...entries]);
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
  candidates: Array<{ soul_id: number; character_guid: number }>, dialect: CoreDialectConfig = resolveCoreDialect()) {
  if (!candidates.length) return candidates.map(candidate => ({ ...candidate, quest_hints: [] as number[] }));
  const ids = candidates.slice(0, 20).map(candidate => candidate.soul_id);
  const [rows] = await db.execute<RowDataPacket[]>(nearbyQuestHintSql(dialect, ids.length), ids);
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
