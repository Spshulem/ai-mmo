import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { createHash } from "node:crypto";
import { NpcSayRequestSchema, type NpcSayResponse } from "../types.ts";
import { complete } from "../llm.ts";
import { TtlCache } from "../cache.ts";
import { env } from "../env.ts";
import { resolveCoreDialect } from "../core-dialect.ts";

const cache = new TtlCache<NpcSayResponse>(60_000); // 60s

export const npcSayRoute = new Hono();

npcSayRoute.post("/", zValidator("json", NpcSayRequestSchema), async (c) => {
  const req = c.req.valid("json");

  const key = createHash("sha256")
    .update(`${req.npc_id}:${req.player_message.toLowerCase().trim()}`)
    .digest("hex");

  const cached = cache.get(key);
  if (cached) return c.json({ ...cached, cached: true });

  const system = [
    `You are ${req.npc_name}, an NPC in ${resolveCoreDialect().gameName}.`,
    req.npc_persona ? `Persona: ${req.npc_persona}` : "",
    `Stay in character. Reply in 1–2 short sentences, period-appropriate fantasy speech.`,
    `Never break the fourth wall. Never mention "AI", "language model", or modern technology.`,
  ]
    .filter(Boolean)
    .join("\n");

  const ctx = req.context ?? {};
  const ctxLine = [
    ctx.zone && `zone: ${ctx.zone}`,
    ctx.time_of_day && `time: ${ctx.time_of_day}`,
    ctx.recent_events?.length && `recent: ${ctx.recent_events.join("; ")}`,
  ]
    .filter(Boolean)
    .join(" | ");

  const user = [
    ctxLine && `[${ctxLine}]`,
    `${req.player_name} says: "${req.player_message}"`,
  ]
    .filter(Boolean)
    .join("\n");

  const { text, tokensIn, tokensOut } = await complete({
    model: env.MODEL_CHATTER,
    system,
    user,
    maxTokens: 200,
    budgetClass: "interactive",
  });

  const response: NpcSayResponse = {
    say: text,
    model: env.MODEL_CHATTER,
    tokens_in: tokensIn,
    tokens_out: tokensOut,
  };

  cache.set(key, response);
  return c.json(response);
});
