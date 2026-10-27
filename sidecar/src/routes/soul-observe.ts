// Native event-time witnesses only: saved positions cannot establish audience.
import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import type { RowDataPacket } from "mysql2";
import { SoulObserveRequestSchema } from "../types.ts";
import { pool } from "../db.ts";
import { recordSoulActivity } from "../activity.ts";

export function createSoulObserveRoute(getDb: typeof pool = pool, clock = Date.now) {
  const route = new Hono();
  route.post("/", zValidator("json", SoulObserveRequestSchema), async c => {
    const req = c.req.valid("json"), witness = req.witnesses;
    const age = witness ? clock() - witness.captured_at_ms : Infinity;
    if (!witness || age > 30_000 || age < -5_000) return c.json({ observers_notified: 0, reason: "missing_or_stale_witnesses" });
    const characters = [...new Set(witness.character_guids)], creatures = [...new Set(witness.creature_guids)];
    if (!characters.length && !creatures.length) return c.json({ observers_notified: 0 });
    const db = getDb();
    const clauses: string[] = [], args: number[] = [];
    if (characters.length) {
      clauses.push(`sp.character_guid IN (${characters.map(() => "?").join(",")})`);
      args.push(...characters);
    }
    if (creatures.length) {
      clauses.push(`s.creature_guid IN (${creatures.map(() => "?").join(",")})`);
      args.push(...creatures);
    }
    const [souls] = await db.execute<Array<RowDataPacket & { id: number }>>(
      `SELECT DISTINCT s.id FROM soul s LEFT JOIN soul_playerbot sp ON sp.soul_id=s.id WHERE ${clauses.join(" OR ")} LIMIT 20`, args);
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
