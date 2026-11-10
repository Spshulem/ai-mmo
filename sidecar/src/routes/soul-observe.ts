// Native event-time witnesses only: saved positions cannot establish audience.
// Exception: the WoW Forever core (AI_MMO_CORE_DIALECT=forever) has no native
// witness capture yet; its unified adapter posts observations without
// witnesses, and only there the route falls back to a live-position radius.
import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import type { RowDataPacket } from "mysql2";
import { SoulObserveRequestSchema } from "../types.ts";
import { pool } from "../db.ts";
import { recordSoulActivity } from "../activity.ts";
import {
  resolveCoreDialect,
  type CoreDatabaseSchemas,
  type CoreDialectConfig,
} from "../core-dialect.ts";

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

export function createSoulObserveRoute(
  getDb: typeof pool = pool,
  clock = Date.now,
  dialect: () => CoreDialectConfig = () => resolveCoreDialect(),
) {
  const route = new Hono();
  route.post("/", zValidator("json", SoulObserveRequestSchema), async c => {
    const req = c.req.valid("json"), witness = req.witnesses;
    let souls: Array<RowDataPacket & { id: number }>, db: ReturnType<typeof pool>;
    const core = !witness ? dialect() : null;
    if (core?.dialect === "forever") {
      db = getDb();
      [souls] = await db.execute<Array<RowDataPacket & { id: number }>>(
        buildNearbySoulObserversSql(core.schemas), [req.map, req.x, req.y]);
    } else {
      const age = witness ? clock() - witness.captured_at_ms : Infinity;
      if (!witness || age > 30_000 || age < -5_000) return c.json({ observers_notified: 0, reason: "missing_or_stale_witnesses" });
      const characters = [...new Set(witness.character_guids)], creatures = [...new Set(witness.creature_guids)];
      if (!characters.length && !creatures.length) return c.json({ observers_notified: 0 });
      db = getDb();
      const clauses: string[] = [], args: number[] = [];
      if (characters.length) {
        clauses.push(`sp.character_guid IN (${characters.map(() => "?").join(",")})`);
        args.push(...characters);
      }
      if (creatures.length) {
        clauses.push(`s.creature_guid IN (${creatures.map(() => "?").join(",")})`);
        args.push(...creatures);
      }
      [souls] = await db.execute<Array<RowDataPacket & { id: number }>>(
        `SELECT DISTINCT s.id FROM soul s LEFT JOIN soul_playerbot sp ON sp.soul_id=s.id WHERE ${clauses.join(" OR ")} LIMIT 20`, args);
    }
    for (const soul of souls) {
      await db.execute("INSERT INTO memory (player_guid, soul_id, speaker, content) VALUES (?, ?, 'observed', ?)",
        [req.player_guid, soul.id, `(observed:${req.event_kind}) ${req.player_name} ${req.observation}`]);
      await recordSoulActivity(db, { eventType: "world.observed", source: "observation", soulId: soul.id,
        playerPresent: req.actor_kind === 'human', summary: `A native witness observed a ${req.actor_kind === 'human' ? 'human' : req.actor_kind === 'playerbot' ? 'Playerbot' : 'character'} ${req.event_kind}.`,
        detail: { event_kind: req.event_kind, actor_kind: req.actor_kind, observers_notified: souls.length } });
    }
    return c.json({ observers_notified: souls.length });
  });
  return route;
}
export const soulObserveRoute = createSoulObserveRoute();
