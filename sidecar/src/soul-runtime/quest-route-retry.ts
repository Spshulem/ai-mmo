import type { Pool, RowDataPacket } from "mysql2/promise";
import { z } from "zod";
import type { SoulLifeEvent } from "./continuous-life.ts";

export const QUEST_ROUTE_RETRY_MS = 15 * 60_000;
const locationSchema = z.object({ map: z.number().int().nonnegative(), zone: z.number().int().nonnegative(),
  x: z.number().finite(), y: z.number().finite(), z: z.number().finite(),
  source: z.literal("persisted_character_position") });
const questSchema = z.object({ id: z.number().int().positive(),
  stage: z.enum(["objectives_incomplete", "ready_for_turn_in"]),
  progress: z.array(z.object({ kind: z.enum(["item", "creature_or_object"]),
    slot: z.number().int().positive(), current: z.number().int().nonnegative(), required: z.number().int().positive() })).max(10),
  objective_route_hint: z.unknown().optional(), minimum_reward_poi_distance_yards: z.number().nonnegative().nullable().optional() });
function parsed(value: unknown): unknown {
  try { return typeof value === "string" ? JSON.parse(value) : value; } catch { return null; }
}

/** Negative native capability evidence only; never chooses a task or grants a retry. */
export function unchangedUnavailableRoute(row: Record<string, unknown>, currentQuest: unknown,
  currentLocation: unknown, nowMs: number) {
  const then = Number(row.terminal_at_ms), clear = Number(row.clear_at_ms);
  const issued = Number(row.issued_at_ms), expires = Number(row.expires_at_ms);
  if (row.state !== "failed" || row.reason !== "native_lease_retired" ||
      !["objective_spawn_unavailable", "objective_poi_unavailable", "reward_poi_unavailable"].includes(String(row.retirement)) ||
      !Number.isSafeInteger(then) || then > nowMs || nowMs - then >= QUEST_ROUTE_RETRY_MS ||
      !Number.isSafeInteger(issued) || !Number.isSafeInteger(expires) || issued <= 0 || expires <= issued ||
      !Number.isSafeInteger(clear) || clear < issued || clear >= expires || clear > then) return false;
  const quests = parsed(row.quests);
  const before = questSchema.safeParse(Array.isArray(quests) ? quests.find(q => q?.id === Number(row.target_id)) : null);
  const after = questSchema.safeParse(currentQuest);
  const origin = locationSchema.safeParse(parsed(row.location)), current = locationSchema.safeParse(currentLocation);
  // Old/missing position evidence cannot suppress an option. One new failure
  // will supply the position; a map/zone change or 25 yards of travel reopens it.
  if (!before.success || !after.success || !origin.success || !current.success ||
      before.data.id !== after.data.id || origin.data.map !== current.data.map || origin.data.zone !== current.data.zone ||
      Math.hypot(origin.data.x-current.data.x, origin.data.y-current.data.y, origin.data.z-current.data.z) >= 25) return false;
  const counters = (q: z.infer<typeof questSchema>) => q.progress.map(p => `${p.kind}:${p.slot}:${p.current}:${p.required}`).sort();
  if (before.data.stage !== after.data.stage || JSON.stringify(counters(before.data)) !== JSON.stringify(counters(after.data)) ||
      JSON.stringify(before.data.objective_route_hint) !== JSON.stringify(after.data.objective_route_hint) ||
      before.data.minimum_reward_poi_distance_yards !== after.data.minimum_reward_poi_distance_yards) return false;
  return true;
}

export async function deferUnavailableQuestRoutes(db: Pick<Pool, "execute">, event: SoulLifeEvent,
  characterGuid: number, nowMs = Date.now()): Promise<SoulLifeEvent> {
  const options = Array.isArray(event.payload.eligible_quests) ? event.payload.eligible_quests.slice(0, 20) : [];
  const ids = options.filter(q => q?.stage !== "available_to_accept").map(q => q?.id)
    .filter(id => Number.isSafeInteger(id) && id > 0);
  if (!ids.length || !locationSchema.safeParse(event.payload.character_location).success ||
      event.source.kind !== "native" || event.source.identity !== "worldserver.quest" ||
      event.authority !== "observed" || event.actor_soul_id !== event.soul_id || event.actor_generation === null) return event;
  // Target-keyed, not the last six attempts: rotating through a longer quest
  // log must not erase a still-current native failure. No migration or locks.
  const [rows] = await db.execute<RowDataPacket[]>(`SELECT l.target_id,l.state,
      UNIX_TIMESTAMP(l.issued_at)*1000 issued_at_ms,UNIX_TIMESTAMP(l.expires_at)*1000 expires_at_ms,
      UNIX_TIMESTAMP(e.created_at)*1000 terminal_at_ms,
      JSON_UNQUOTE(JSON_EXTRACT(e.payload_json,'$.reason')) reason,
      JSON_UNQUOTE(JSON_EXTRACT(e.payload_json,'$.native_retirement_reason')) retirement,
      JSON_EXTRACT(e.payload_json,'$.native_objective_clear_observed_at_ms') clear_at_ms,
      JSON_EXTRACT(e.payload_json,'$.eligible_quests') quests,
      JSON_EXTRACT(e.payload_json,'$.character_location') location
    FROM (SELECT original.*,ROW_NUMBER() OVER (PARTITION BY target_id ORDER BY issued_at DESC,lease_id DESC) ordinal
      FROM soul_activity_execution_lease original
      WHERE soul_id=? AND character_guid=? AND boot_id=? AND actor_generation=? AND adapter='quest'
        AND state IN ('failed','completed') AND issued_at>=FROM_UNIXTIME(?/1000)
        AND target_id IN (${ids.map(() => "?").join(",")})) l
    JOIN soul_life_event e ON e.event_id=l.terminal_event_id
      AND e.source_kind='native' AND e.source_identity='worldserver.quest' AND e.authority='observed'
      AND e.actor_soul_id=l.soul_id AND e.source_boot_id=l.boot_id AND e.actor_generation=l.actor_generation
      AND e.event_kind='quest.execution.failed'
      AND JSON_UNQUOTE(JSON_EXTRACT(e.payload_json,'$.execution_lease_id'))=l.lease_id
      AND JSON_UNQUOTE(JSON_EXTRACT(e.payload_json,'$.activity_id'))=l.activity_id
      AND JSON_EXTRACT(e.payload_json,'$.activity_version')=l.activity_version
      AND JSON_EXTRACT(e.payload_json,'$.quest_id')=l.target_id
    WHERE l.ordinal=1 LIMIT 20`, [event.soul_id, characterGuid, event.source.boot_id, event.actor_generation,
      nowMs-QUEST_ROUTE_RETRY_MS-300_000, ...ids]);
  const deferred = rows.filter(row => unchangedUnavailableRoute(row,
    options.find(q => q?.id === Number(row.target_id)), event.payload.character_location, nowMs));
  const blocked = new Set(deferred.map(row => Number(row.target_id)));
  const eligible = Array.isArray(event.payload.eligible_target_ids)
    ? event.payload.eligible_target_ids.filter(id => !blocked.has(id)) : [];
  return { ...event, payload: { ...event.payload, eligible_target_ids: eligible,
    // Retain factual quest progress for terminal evidence and model reflection.
    // Only execution eligibility is withdrawn, never the quest or its memory.
    quest_route_deferrals: deferred.map(row => ({ quest_id: Number(row.target_id), reason: row.retirement,
      reconsider_after_ms: Number(row.terminal_at_ms)+QUEST_ROUTE_RETRY_MS,
      reconsider_on: "changed_position_or_quest_state", source: "attributed_native_route_failure" })),
    available_adapters: Array.isArray(event.payload.available_adapters)
      ? event.payload.available_adapters.filter(a => a !== "quest" || eligible.length > 0) : [] } };
}
