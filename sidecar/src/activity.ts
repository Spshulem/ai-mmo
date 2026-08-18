import { randomUUID } from "node:crypto";
import type { Pool } from "mysql2/promise";

export const SOUL_ACTIVITY_TYPES = [
  "conversation.player_turn",
  "conversation.soul_reply",
  "world.observed",
  "program.compiled",
  "group.intent",
  "group.completed",
  "group.timeout",
  "reflection.updated",
] as const;

export type SoulActivityType = typeof SOUL_ACTIVITY_TYPES[number];

export interface SoulActivityInput {
  eventType: SoulActivityType;
  source: "conversation" | "observation" | "program" | "group" | "reflection";
  soulId?: number;
  playerPresent?: boolean;
  correlationId?: string;
  summary: string;
  detail?: Record<string, string | number | boolean | null>;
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
