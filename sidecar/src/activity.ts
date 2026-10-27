import { randomUUID } from "node:crypto";
import type { Pool } from "mysql2/promise";

export const SOUL_ACTIVITY_TYPES = [
  "life.appraisal.interrupted",
  "judgment.evaluated",
  "party.departure.dispatch_authorized",
  "duel.pair.claimed",
  "dungeon.run.claimed",
  "dungeon.run.dispatch_committed",
  "dungeon.encounter.claimed",
  "dungeon.encounter.dispatch_committed",
  "dungeon.encounter.owner_consumed",
  "dungeon.encounter.melee_authorized",
  "dungeon.encounter.approach_authorized",
  "dungeon.encounter.cast_authorized",
  "dungeon.loot.claimed",
  "dungeon.loot.dispatch_committed",
  "dungeon.loot.owner_consumed",
  "dungeon.loot.custody_observed",
  "duel.pair.dispatch_authorized",
  "conversation.player_turn",
  "conversation.soul_reply",
  "conversation.delivery",
  "world.observed",
  "program.compiled",
  "group.intent",
  "group.completed",
  "group.timeout",
  "group.rejected",
  "coordination.issued",
  "coordination.completed",
  "coordination.rejected",
  "coordination.timeout",
  "reflection.updated",
  "population.transition",
  "public_chat.posted",
] as const;

export type SoulActivityType = typeof SOUL_ACTIVITY_TYPES[number];

export interface SoulActivityInput {
  eventType: SoulActivityType;
  source: "conversation" | "observation" | "program" | "group" | "coordination" | "reflection" | "population" | "public_chat" | "judgment";
  soulId?: number;
  playerPresent?: boolean;
  correlationId?: string;
  summary: string;
  detail?: Record<string, string | number | boolean | null>;
}

function boundedBatchSize(batchSize: number): number {
  const requested = Number.isFinite(batchSize) ? batchSize : 5_000;
  return Math.max(100, Math.min(50_000, Math.trunc(requested)));
}

export async function purgeSoulActivity(
  db: Pick<Pool, "execute">,
  retentionDays = 30,
  batchSize = 5_000,
): Promise<number> {
  const requestedDays = Number.isFinite(retentionDays) ? retentionDays : 30;
  const days = Math.max(1, Math.min(365, Math.trunc(requestedDays)));
  const limit = boundedBatchSize(batchSize);
  try {
    const [result] = await db.execute(
      `DELETE FROM soul_activity_event
       WHERE occurred_at < TIMESTAMPADD(DAY, ?, NOW())
       ORDER BY occurred_at LIMIT ${limit}`,
      [-days],
    ) as [{ affectedRows?: number }, unknown];
    return Number(result.affectedRows ?? 0);
  } catch (error) {
    console.warn("[activity] purge failed", error instanceof Error ? error.message : "unknown error");
    return 0;
  }
}

export async function drainSoulActivity(
  db: Pick<Pool, "execute">,
  retentionDays = 30,
  batchSize = 5_000,
): Promise<number> {
  const limit = boundedBatchSize(batchSize);
  let total = 0;
  while (true) {
    const removed = await purgeSoulActivity(db, retentionDays, limit);
    total += removed;
    if (removed < limit) return total;
  }
}

function bounded(value: string, max: number): string {
  return value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

export async function recordSoulActivity(
  db: Pick<Pool, "execute">,
  input: SoulActivityInput,
): Promise<string | null> {
  const eventId = randomUUID();
  try {
    await db.execute(
      `INSERT INTO soul_activity_event
         (event_id, event_type, source, soul_id, player_present, correlation_id, summary, detail_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, CAST(? AS JSON))`,
      [
        eventId,
        input.eventType,
        input.source,
        input.soulId ?? null,
        input.playerPresent === true,
        input.correlationId ?? null,
        bounded(input.summary, 500),
        JSON.stringify(input.detail ?? {}),
      ],
    );
    return eventId;
  } catch (error) {
    // Observability must never break the deterministic body or conversation.
    console.warn("[activity] record failed", error instanceof Error ? error.message : "unknown error");
    return null;
  }
}
