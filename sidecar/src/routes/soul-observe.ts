// /soul/observe — Eluna pushes player events here (kill, level, death).
// We find soul bodies (stationary creatures or online mapped Playerbots)
// within 40y of the player on the same map
// and write 'observed' memory rows so they remember what the player did.
//
// Cost: zero LLM. Just MySQL writes. Throttling lives on the Lua side
// (per-player 10s cooldown) so we don't flood for fast kills.

import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import type { RowDataPacket } from "mysql2";
import {
  SoulObserveRequestSchema,
  type SoulObserveResponse,
} from "../types.ts";
import { pool } from "../db.ts";
import { recordSoulActivity } from "../activity.ts";
import {
  resolveCoreDialect,
  type CoreDatabaseSchemas,
} from "../core-dialect.ts";

interface SoulIdRow extends RowDataPacket {
  id: number;
}

export const soulObserveRoute = new Hono();

export function buildNearbySoulObserversSql(
  schemas: CoreDatabaseSchemas = resolveCoreDialect().schemas,
): string {
  return `SELECT DISTINCT s.id
       FROM ${schemas.aiMmo}.soul s
       LEFT JOIN ${schemas.world}.creature c ON c.guid = s.creature_guid
       LEFT JOIN ${schemas.aiMmo}.soul_playerbot sp ON sp.soul_id = s.id
       LEFT JOIN ${schemas.characters}.characters ch ON ch.guid = sp.character_guid
       WHERE COALESCE(IF(ch.online = 1, ch.map, NULL), c.map) = ?
         AND ABS(COALESCE(IF(ch.online = 1, ch.position_x, NULL), c.position_x) - ?) < 40
         AND ABS(COALESCE(IF(ch.online = 1, ch.position_y, NULL), c.position_y) - ?) < 40
         AND (c.guid IS NOT NULL OR (ch.guid IS NOT NULL AND ch.online = 1))
       LIMIT 20`;
}

export const NEARBY_SOUL_OBSERVERS_SQL = buildNearbySoulObserversSql(
  resolveCoreDialect({ AI_MMO_CORE_DIALECT: "acore", MYSQL_DATABASE: "ai_mmo" }).schemas,
);

soulObserveRoute.post(
  "/",
  zValidator("json", SoulObserveRequestSchema),
  async (c) => {
    const req = c.req.valid("json");
    const db = pool();

    const [souls] = await db.execute<SoulIdRow[]>(
      buildNearbySoulObserversSql(),
      [req.map, req.x, req.y],
    );

    const content = `(observed:${req.event_kind}) ${req.player_name} ${req.observation}`;
    for (const s of souls) {
      await db.execute(
        `INSERT INTO memory (player_guid, soul_id, speaker, content)
         VALUES (?, ?, 'observed', ?)`,
        [req.player_guid, s.id, content],
      );
      await recordSoulActivity(db, {
        eventType: "world.observed",
        source: "observation",
        soulId: s.id,
        playerPresent: true,
        summary: `A nearby soul observed a player ${req.event_kind}.`,
        detail: { event_kind: req.event_kind, observers_notified: souls.length },
      });
    }

    const response: SoulObserveResponse = { observers_notified: souls.length };
    return c.json(response);
  },
);
