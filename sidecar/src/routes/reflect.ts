// /reflect — runs the reflection cron over (player, soul) pairs that have
// new memory rows since the last insight update. For each pair, asks the
// LLM to summarize what this soul knows about that player and updates the
// insight row.
//
// Triggers:
//   - manually via POST /reflect (optional filters: player_guid, soul_id)
//   - automatically by sidecar startup (setInterval, every 10 min) — see index.ts
//
// Cost: ~$0.005/pair @ gpt-5.4 (or ~$0.001 with mini). At 100 active pairs/day = ~$0.50/day.

import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import type { RowDataPacket } from "mysql2";
import {
  ReflectRequestSchema,
  ReflectionLLMSchema,
  type ReflectResponse,
} from "../types.ts";
import { completeStructured } from "../llm.ts";
import { env } from "../env.ts";
import { pool } from "../db.ts";
import { resolveCoreDialect } from "../core-dialect.ts";

interface PairRow extends RowDataPacket {
  player_guid: number;
  soul_id: number;
  newest_memory_ts: Date;
  last_insight_ts: Date | null;
}

interface MemoryRow extends RowDataPacket {
  speaker: "player" | "soul" | "overheard" | "observed";
  content: string;
  ts: Date;
}

interface SoulRow extends RowDataPacket {
  name: string;
  persona_json: unknown;
}

interface InsightRow extends RowDataPacket {
  insight_text: string;
  trust_level: number;
}

export async function runReflection(filter: {
  player_guid?: number;
  soul_id?: number;
  max_pairs?: number;
}): Promise<ReflectResponse> {
  const t0 = Date.now();
  const db = pool();

  // Find pairs with memory newer than insight (or no insight at all).
  const filterClauses: string[] = [];
  const params: Array<number> = [];
  if (filter.player_guid != null) {
    filterClauses.push("m.player_guid = ?");
    params.push(filter.player_guid);
  }
  if (filter.soul_id != null) {
    filterClauses.push("m.soul_id = ?");
    params.push(filter.soul_id);
  }
  const whereExtra = filterClauses.length ? "AND " + filterClauses.join(" AND ") : "";
  const max = filter.max_pairs ?? 50;

  const [pairs] = await db.execute<PairRow[]>(
    `SELECT m.player_guid, m.soul_id,
            MAX(m.ts) AS newest_memory_ts,
            i.last_updated AS last_insight_ts
     FROM memory m
     LEFT JOIN insight i ON i.player_guid = m.player_guid AND i.soul_id = m.soul_id
     WHERE (i.last_updated IS NULL OR m.ts > i.last_updated)
       ${whereExtra}
     GROUP BY m.player_guid, m.soul_id
     ORDER BY MAX(m.ts) DESC
     LIMIT ${max}`,
    params,
  );

  let updated = 0;
  let skipped = 0;
  let tokensIn = 0;
  let tokensOut = 0;

  for (const pair of pairs) {
    try {
      // Persona for the soul.
      const [soulRows] = await db.execute<SoulRow[]>(
        "SELECT name, persona_json FROM soul WHERE id = ? LIMIT 1",
        [pair.soul_id],
      );
      const soul = soulRows[0];
      if (!soul) {
        skipped++;
        continue;
      }
      const persona =
        typeof soul.persona_json === "string"
          ? JSON.parse(soul.persona_json)
          : soul.persona_json;

      // All memory rows since the last insight (or all if first reflection).
      const [memRows] = await db.execute<MemoryRow[]>(
        `SELECT speaker, content, ts FROM memory
         WHERE player_guid = ? AND soul_id = ?
           AND (? IS NULL OR ts > ?)
         ORDER BY ts ASC LIMIT 200`,
        [
          pair.player_guid,
          pair.soul_id,
          pair.last_insight_ts,
          pair.last_insight_ts,
        ],
      );
      if (memRows.length === 0) {
        skipped++;
        continue;
      }

      // Existing insight, if any.
      const [insRows] = await db.execute<InsightRow[]>(
        "SELECT insight_text, trust_level FROM insight WHERE player_guid = ? AND soul_id = ? LIMIT 1",
        [pair.player_guid, pair.soul_id],
      );
      const prior = insRows[0];

      // Build prompt and call LLM.
      const memoryLines = memRows.map((m) => {
        if (m.speaker === "player") return `[player] ${m.content}`;
        if (m.speaker === "soul") return `[you replied] ${m.content}`;
        if (m.speaker === "overheard") return `[overheard] ${m.content}`;
        return `[observed] ${m.content}`;
      });

      const system = [
        `You are ${soul.name}, an NPC in ${resolveCoreDialect().gameLabel}. You are reflecting on what you know and feel about a particular player you've interacted with.`,
        `Stay in character. Be specific — reference concrete things they said or did.`,
        `Adjust trust based on the interactions: helpful/honest = up, lies or threats = down, neutral = unchanged.`,
        ``,
        `=== Your persona ===`,
        JSON.stringify(persona, null, 2),
      ].join("\n");

      const user = [
        prior
          ? `=== Your prior impression of this player (trust=${prior.trust_level}/10) ===\n${prior.insight_text}\n`
          : `=== You have no prior recorded impression of this player. ===\n`,
        ``,
        `=== Recent interactions (chronological) ===`,
        ...memoryLines,
        ``,
        `Now write your updated impression: who is this person, what do they want, what specific things have they said or done, and how do you feel about them?`,
      ].join("\n");

      const { parsed, tokensIn: tIn, tokensOut: tOut } = await completeStructured({
        model: env.MODEL_DM,
        system,
        user,
        schema: ReflectionLLMSchema,
        schemaName: "soul_reflection",
        maxTokens: 600,
      });
      tokensIn += tIn ?? 0;
      tokensOut += tOut ?? 0;

      // Upsert insight (last_updated auto-bumps via ON UPDATE CURRENT_TIMESTAMP).
      await db.execute(
        `INSERT INTO insight (player_guid, soul_id, insight_text, trust_level)
         VALUES (?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE insight_text = VALUES(insight_text),
                                  trust_level = VALUES(trust_level)`,
        [pair.player_guid, pair.soul_id, parsed.insight_text, parsed.trust_level],
      );
      updated++;
    } catch (err) {
      console.error("[reflect] pair failed:", pair.player_guid, pair.soul_id, err);
      skipped++;
    }
  }

  return {
    pairs_updated: updated,
    pairs_skipped: skipped,
    total_tokens_in: tokensIn,
    total_tokens_out: tokensOut,
    duration_ms: Date.now() - t0,
  };
}

export const reflectRoute = new Hono();

reflectRoute.post("/", zValidator("json", ReflectRequestSchema), async (c) => {
  const req = c.req.valid("json");
  const result = await runReflection(req);
  return c.json(result);
});
