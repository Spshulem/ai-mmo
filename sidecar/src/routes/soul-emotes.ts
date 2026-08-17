// /soul/emotes — return the per-soul LLM-generated emote pool from
// persona_json.job_emotes (populated by scripts/generate-emotes.ts).
// Eluna's soul_jobs caches this per-creature so we don't hit MySQL every
// tick.

import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import type { RowDataPacket } from "mysql2";
import {
  SoulEmotesRequestSchema,
  type SoulEmotesResponse,
} from "../types.ts";
import { pool } from "../db.ts";

interface SoulRow extends RowDataPacket {
  id: number;
  name: string;
  persona_json: unknown;
}

export const soulEmotesRoute = new Hono();

soulEmotesRoute.post(
  "/",
  zValidator("json", SoulEmotesRequestSchema),
  async (c) => {
    const req = c.req.valid("json");
    const [rows] = await pool().execute<SoulRow[]>(
      `SELECT id, name, persona_json FROM soul WHERE creature_guid = ? LIMIT 1`,
      [req.creature_guid],
    );
    const soul = rows[0];
    if (!soul) return c.json({ error: "soul not found" }, 404);

    const persona =
      typeof soul.persona_json === "string"
        ? JSON.parse(soul.persona_json)
        : (soul.persona_json as Record<string, unknown>);
    const emotes = Array.isArray((persona as any).job_emotes)
      ? ((persona as any).job_emotes as string[])
      : [];

    const response: SoulEmotesResponse = {
      emotes,
      soul_id: soul.id,
      soul_name: soul.name,
    };
    return c.json(response);
  },
);
