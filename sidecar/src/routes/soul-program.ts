// /soul/program — the Phase 3 LLM-as-compiler.
//
// Given a soul's persona + current goal + live state, the LLM emits ONE
// validated SoulBehaviorProgram (data, not code). We persist it and return a
// deterministic translation into mod-playerbots strategy toggles. No LLM runs
// at game-tick time — the engine executes the program for free until a
// recompile trigger fires and Eluna calls this route again.
//
// Loose leash: the program records the objective and sets verified strategy +
// combat policy; mod-playerbots improvises the moment-to-moment execution.

import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import {
  SoulProgramRequestSchema,
  SoulBehaviorProgramSchema,
  SoulBehaviorProgramLLMSchema,
  type SoulProgramResponse,
} from "../types.ts";
import { completeStructured } from "../llm.ts";
import { env } from "../env.ts";
import { pool } from "../db.ts";
import { continuousSoulExecutionEnabled, translateProgram } from "../playerbot-strategy.ts";
import { translateProgramForV2 } from "../playerbot-v2-strategy.ts";
import { resolveCoreDialect } from "../core-dialect.ts";
import { recordSoulActivity } from "../activity.ts";
import { modelUsageDetail } from "../model-usage.ts";

interface SoulRow extends RowDataPacket {
  id: number;
  name: string;
  persona_json: unknown;
  spawn_zone: string;
  primary_goal: string | null;
}
interface GoalRow extends RowDataPacket {
  goal_text: string;
}
interface StoredProgramRow extends RowDataPacket {
  program_json: unknown;
  compiled_at: Date | string;
  trigger: string | null;
  model: string | null;
}

export const soulProgramRoute = new Hono();

async function resolveSoul(req: {
  soul_id?: number;
  creature_guid?: number;
  character_guid?: number;
}): Promise<SoulRow | undefined> {
  const db = pool();
  if (req.soul_id != null) {
    const [rows] = await db.execute<SoulRow[]>(
      `SELECT id, name, persona_json, spawn_zone, primary_goal FROM soul WHERE id = ? LIMIT 1`,
      [req.soul_id],
    );
    return rows[0];
  }
  if (req.creature_guid != null) {
    const [rows] = await db.execute<SoulRow[]>(
      `SELECT id, name, persona_json, spawn_zone, primary_goal FROM soul WHERE creature_guid = ? LIMIT 1`,
      [req.creature_guid],
    );
    return rows[0];
  }
  if (req.character_guid != null) {
    const [rows] = await db.execute<SoulRow[]>(
      `SELECT s.id, s.name, s.persona_json, s.spawn_zone, s.primary_goal
       FROM soul s JOIN soul_playerbot sp ON sp.soul_id = s.id
       WHERE sp.character_guid = ? LIMIT 1`,
      [req.character_guid],
    );
    return rows[0];
  }
  return undefined;
}

// Runtime lookup used on bot login/reinitialization. It never invokes an LLM;
// Lua only compiles when this explicitly reports that no stored program exists.
soulProgramRoute.post("/current", zValidator("json", SoulProgramRequestSchema), async (c) => {
  const req = c.req.valid("json");
  const soul = await resolveSoul(req);
  if (!soul) return c.json({ error: "soul not found" }, 404);

  const [rows] = await pool().execute<StoredProgramRow[]>(
    `SELECT program_json, compiled_at, \`trigger\`, model FROM soul_program WHERE soul_id = ? LIMIT 1`,
    [soul.id],
  );
  const stored = rows[0];
  if (!stored) {
    return c.json({ status: "missing", soul_id: soul.id, soul_name: soul.name });
  }

  const raw = typeof stored.program_json === "string"
    ? JSON.parse(stored.program_json)
    : stored.program_json;
  const program = SoulBehaviorProgramSchema.parse(raw);
  const dialectCfg = resolveCoreDialect();
  const v2 = dialectCfg.dialect === "forever" ? translateProgramForV2(program) : undefined;
  return c.json({
    status: "ready",
    soul_id: soul.id,
    soul_name: soul.name,
    program,
    objective_kind: program.objective.kind,
    strategy_plan: v2 ? v2.strategy_plan : translateProgram(program, continuousSoulExecutionEnabled()),
    ...(v2
      ? {
          v2_plan: {
            personality: v2.personality,
            stance_order: v2.stance_order,
            expected_non_combat_state: v2.expected_non_combat_state,
            expected_combat_state: v2.expected_combat_state,
          },
        }
      : {}),
    compiled_at: stored.compiled_at,
    trigger: stored.trigger,
    model: stored.model,
  });
});

soulProgramRoute.post("/", zValidator("json", SoulProgramRequestSchema), async (c) => {
  const req = c.req.valid("json");
  const db = pool();
  const soul = await resolveSoul(req);
  if (!soul) return c.json({ error: "soul not found" }, 404);
  const dialectCfg = resolveCoreDialect();

  const persona = (typeof soul.persona_json === "string"
    ? JSON.parse(soul.persona_json)
    : soul.persona_json) as Record<string, unknown>;

  // Current goal: prefer the live soul_goal row, fall back to soul.primary_goal.
  const [goalRows] = await db.execute<GoalRow[]>(
    `SELECT goal_text FROM soul_goal WHERE soul_id = ? LIMIT 1`,
    [soul.id],
  );
  const currentGoal = goalRows[0]?.goal_text ?? soul.primary_goal ?? "live your own life and pursue what your persona wants";

  const system = [
    `You are the planning mind for ${soul.name}, an adventurer in ${dialectCfg.gameLabel} who plays the game`,
    `like a real person. You do NOT control them moment-to-moment — instead you compile a BEHAVIOR`,
    `PROGRAM that a deterministic engine (${dialectCfg.botEngineLabel}) will execute on its own until something`,
    `meaningful changes.`,
    ``,
    `Produce a program that fits THIS character's persona and goal. Loose leash: record the objective,`,
    `choose which verified strategies to enable/disable, set persona-true aggression and bravery,`,
    `and choose only the supported attacked/low-health reactions. Let the`,
    `engine improvise the rest. Pick strategies and reactions ONLY from the allowed vocabulary.`,
    `The \"new rpg\" scheduler is runtime-owned, not a personality preference. When the operator`,
    `enables continuous soul execution, it stays disabled between bounded soul-issued activity leases;`,
    `otherwise normal Playerbot autonomy is preserved. The model cannot enable or disable it:`,
    `never include it in either pb_strategies.enable or pb_strategies.disable.`,
    ``,
    `Make dispositions reflect the persona honestly — a timid scholar has low aggression/bravery;`,
    `a reckless mercenary has high. These weights drive how the character reacts when attacked or`,
    `greeted, so they matter.`,
    ``,
    `=== Persona ===`,
    JSON.stringify(persona, null, 2),
  ].join("\n");

  const userLines = [
    `Current goal: ${currentGoal}`,
    `Home zone: ${soul.spawn_zone}`,
    req.level != null ? `Current level: ${req.level}` : `Current level: unknown`,
    req.gold_copper != null ? `Gold (copper): ${req.gold_copper}` : `Gold: unknown`,
    req.zone ? `Currently in: ${req.zone}` : ``,
    req.trigger ? `This recompile was triggered by: ${req.trigger}` : ``,
  ];
  if (req.recent_events.length > 0) {
    userLines.push(``, `Recent events affecting you:`);
    for (const e of req.recent_events) userLines.push(`  - ${e}`);
  }
  userLines.push(``, `Compile this character's behavior program now.`);

  const { parsed, tokensIn, tokensOut } = await completeStructured({
    model: env.MODEL_CHATTER,
    system,
    user: userLines.filter(Boolean).join("\n"),
    schema: SoulBehaviorProgramLLMSchema,
    schemaName: "soul_behavior_program",
    maxTokens: 600,
  });

  // Persist the program (upsert) and reflect the objective back into soul_goal
  // as an llm_plan goal so /soul/checkin and other systems see the same target.
  await db.execute<ResultSetHeader>(
    `INSERT INTO soul_program (soul_id, program_json, \`trigger\`, model)
     VALUES (?, CAST(? AS JSON), ?, ?)
     ON DUPLICATE KEY UPDATE program_json=VALUES(program_json),
                              \`trigger\`=VALUES(\`trigger\`),
                              model=VALUES(model),
                              compiled_at=NOW()`,
    [soul.id, JSON.stringify(parsed), req.trigger ?? null, env.MODEL_CHATTER],
  );
  await db.execute<ResultSetHeader>(
    `INSERT INTO soul_goal (soul_id, goal_text, goal_source)
     VALUES (?, ?, 'llm_plan')
     ON DUPLICATE KEY UPDATE goal_text=VALUES(goal_text),
                              goal_source='llm_plan'`,
    [soul.id, parsed.objective.target_text],
  );
  await recordSoulActivity(db, {
    eventType: "program.compiled",
    source: "program",
    soulId: soul.id,
    summary: `${soul.name} compiled a ${parsed.objective.kind} behavior program.`,
    detail: {
      ...modelUsageDetail(env.MODEL_CHATTER, tokensIn, tokensOut),
      objective_kind: parsed.objective.kind,
      trigger: req.trigger ?? null,
    },
  });

  const v2 = dialectCfg.dialect === "forever" ? translateProgramForV2(parsed) : undefined;
  const response: SoulProgramResponse = {
    soul_id: soul.id,
    soul_name: soul.name,
    program: parsed,
    objective_kind: parsed.objective.kind,
    strategy_plan: v2 ? v2.strategy_plan : translateProgram(parsed, continuousSoulExecutionEnabled()),
    ...(v2
      ? {
          v2_plan: {
            personality: v2.personality,
            stance_order: v2.stance_order,
            expected_non_combat_state: v2.expected_non_combat_state,
            expected_combat_state: v2.expected_combat_state,
          },
        }
      : {}),
    model: env.MODEL_CHATTER,
    tokens_in: tokensIn,
    tokens_out: tokensOut,
  };
  return c.json(response);
});
