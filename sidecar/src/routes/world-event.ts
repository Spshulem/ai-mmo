// /world/event — record a notable server-wide event so souls can reference
// it in chat and ambient gossip. Fed by Eluna from notable game events
// (elite kills, milestone levels, named-NPC deaths, etc).
//
// /npc/talk reads the last 24h of world_events and includes any that the
// soul "would care about" (matched against persona faction/values/zone) in
// its prompt context.

import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import type { ResultSetHeader } from "mysql2";
import {
  WorldEventRequestSchema,
  type WorldEventResponse,
} from "../types.ts";
import { pool } from "../db.ts";

export const worldEventRoute = new Hono();

worldEventRoute.post(
  "/",
  zValidator("json", WorldEventRequestSchema),
  async (c) => {
    const req = c.req.valid("json");
    const description = req.actor_player_name
      ? `${req.actor_player_name} ${req.description}`
      : req.description;
    const [res] = await pool().execute<ResultSetHeader>(
      "INSERT INTO world_event (kind, description) VALUES (?, ?)",
      [req.kind, description],
    );
    const response: WorldEventResponse = {
      id: res.insertId,
      ts: new Date().toISOString(),
    };
    return c.json(response);
  },
);
