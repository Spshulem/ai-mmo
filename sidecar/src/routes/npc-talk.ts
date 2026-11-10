// /npc/talk — DB-backed conversational route for stationary creature souls.
//
// Resolves the soul (by soul_id or creature_guid), then hands off to the
// shared conversation pipeline (insight + memory + world events + LLM +
// write-back + eavesdrop + reflection). See routes/conversation.ts.

import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import type { RowDataPacket } from "mysql2";
import {
  NpcTalkRequestSchema,
  type NpcTalkResponse,
} from "../types.ts";
import { env } from "../env.ts";
import { pool } from "../db.ts";
import { buildConversation, type ConversationSoul } from "./conversation.ts";
import { resolveCoreDialect } from "../core-dialect.ts";

interface SoulRow extends RowDataPacket, ConversationSoul {
  id: number;
  name: string;
  persona_json: unknown;
  spawn_zone: string;
}

export const npcTalkRoute = new Hono();

npcTalkRoute.post("/", zValidator("json", NpcTalkRequestSchema), async (c) => {
  const req = c.req.valid("json");
  const db = pool();

  // Resolve soul by soul_id or creature_guid.
  let soul: SoulRow | undefined;
  if (req.soul_id != null) {
    const [rows] = await db.execute<SoulRow[]>(
      `SELECT id, name, persona_json, spawn_zone FROM soul WHERE id = ? LIMIT 1`,
      [req.soul_id],
    );
    soul = rows[0];
  } else if (req.creature_guid != null) {
    const [rows] = await db.execute<SoulRow[]>(
      `SELECT id, name, persona_json, spawn_zone FROM soul WHERE creature_guid = ? LIMIT 1`,
      [req.creature_guid],
    );
    soul = rows[0];
  }
  if (!soul) {
    return c.json({ error: "soul not found" }, 404);
  }

  const result = await buildConversation(db, {
    soul,
    player_guid: req.player_guid,
    player_name: req.player_name,
    player_message: req.player_message,
    actionMode: "soul",
    speakerDescriptor: `an NPC in ${resolveCoreDialect().gameName}.`,
  });

  const response: NpcTalkResponse = {
    say: result.say,
    action: result.action,
    soul_id: result.soul_id,
    soul_name: result.soul_name,
    model: env.MODEL_CHATTER,
    tokens_in: result.tokensIn,
    tokens_out: result.tokensOut,
  };
  return c.json(response);
});
