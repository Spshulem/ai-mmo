import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import {
  DmRequestSchema,
  DmResponseSchema,
  type DmResponse,
} from "../types.ts";
import { completeStructured } from "../llm.ts";
import { env } from "../env.ts";
import { resolveCoreDialect } from "../core-dialect.ts";

export const npcDmRoute = new Hono();

npcDmRoute.post("/", zValidator("json", DmRequestSchema), async (c) => {
  const req = c.req.valid("json");

  const system = [
    `You are the dungeon master for a ${resolveCoreDialect().gameBuildLabel} boss encounter.`,
    `You orchestrate ${req.boss_name}'s in-fight reactions: short taunts, emotes, optional add spawns, and phase transitions.`,
    req.boss_persona ? `Boss persona: ${req.boss_persona}` : "",
    `Constraints:`,
    `- spawn_adds MUST be a subset of: [${req.allowed_adds.join(", ") || "none"}].`,
    `- phase_transition must be null OR an integer in [1, ${req.max_phases}].`,
    `- "say" is 1 short sentence, in-character.`,
  ]
    .filter(Boolean)
    .join("\n");

  const user = JSON.stringify({
    encounter_id: req.encounter_id,
    phase: req.phase,
    hp_pct: req.hp_pct,
    recent_events: req.recent_events,
  });

  const { parsed, tokensIn, tokensOut } = await completeStructured({
    model: env.MODEL_DM,
    system,
    user,
    schema: DmResponseSchema,
    schemaName: "dm_response",
    maxTokens: 400,
  });

  // Defensive validation: enforce allowlist on adds even though the schema
  // already constrained the model. Belt-and-suspenders against future schema drift.
  const allowed = new Set(req.allowed_adds);
  const filtered_adds = parsed.spawn_adds.filter((a) => allowed.has(a));

  // Enforce phase bounds
  let phase_transition = parsed.phase_transition;
  if (
    phase_transition !== null &&
    (phase_transition < 1 || phase_transition > req.max_phases)
  ) {
    phase_transition = null;
  }

  const response: DmResponse & {
    model: string;
    tokens_in?: number;
    tokens_out?: number;
  } = {
    ...parsed,
    spawn_adds: filtered_adds,
    phase_transition,
    model: env.MODEL_DM,
    tokens_in: tokensIn,
    tokens_out: tokensOut,
  };

  return c.json(response);
});
