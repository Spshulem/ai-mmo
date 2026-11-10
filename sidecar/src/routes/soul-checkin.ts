// /soul/checkin — interrupt-driven goal/intent reassessment.
//
// Called by Eluna whenever an interrupt fires for a soul (attacked,
// whispered, bag full, quest done, low HP, etc). The LLM, given the
// soul's current goal + the interrupt context + state snapshot, returns
// a new intent. Soul resumes deterministic autopilot under the new
// intent until the next interrupt.
//
// This is the BDI / interrupt-driven model. Cheap (one LLM call per
// interrupt, not per tick) and stable (deterministic between
// interrupts).

import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import {
  SoulCheckinRequestSchema,
  SoulCheckinLLMSchema,
  type SoulCheckinResponse,
} from "../types.ts";
import { completeStructured } from "../llm.ts";
import { env } from "../env.ts";
import { pool } from "../db.ts";
import { resolveCoreDialect } from "../core-dialect.ts";

interface SoulRow extends RowDataPacket {
  id: number;
  name: string;
  persona_json: unknown;
}

interface GoalRow extends RowDataPacket {
  goal_text: string;
  intent_text: string | null;
  intent_kind: string | null;
}

export const soulCheckinRoute = new Hono();

soulCheckinRoute.post(
  "/",
  zValidator("json", SoulCheckinRequestSchema),
  async (c) => {
    const req = c.req.valid("json");
    const db = pool();

    // Resolve soul.
    let soul: SoulRow | undefined;
    if (req.soul_id != null) {
      const [rows] = await db.execute<SoulRow[]>(
        "SELECT id, name, persona_json FROM soul WHERE id = ? LIMIT 1",
        [req.soul_id],
      );
      soul = rows[0];
    } else if (req.creature_guid != null) {
      const [rows] = await db.execute<SoulRow[]>(
        "SELECT id, name, persona_json FROM soul WHERE creature_guid = ? LIMIT 1",
        [req.creature_guid],
      );
      soul = rows[0];
    }
    if (!soul) return c.json({ error: "soul not found" }, 404);

    const persona =
      typeof soul.persona_json === "string"
        ? JSON.parse(soul.persona_json)
        : (soul.persona_json as Record<string, unknown>);

    // Load current goal (may be empty for first checkin).
    const [goalRows] = await db.execute<GoalRow[]>(
      "SELECT goal_text, intent_text, intent_kind FROM soul_goal WHERE soul_id = ? LIMIT 1",
      [soul.id],
    );
    const priorGoal = goalRows[0]?.goal_text ?? "";
    const priorIntent = goalRows[0]?.intent_text ?? "";

    const system = [
      `You are ${soul.name}, an inhabitant of ${resolveCoreDialect().gameLabel}. You run on autopilot most of the time;`,
      `right now an interrupt has fired and you need to decide what to do next.`,
      ``,
      `Your decision should be SHORT and IN-CHARACTER. The soul's persona, current goal, and the`,
      `nature of the interrupt all inform the choice. Most of the time, the right answer is`,
      `"continue" (resume what you were doing). React strongly only when the interrupt warrants it.`,
      ``,
      `Examples:`,
      `  goal=level to 25 in Westfall, intent=walking to Westfall, interrupt=attacked by murloc`,
      `    → intent_kind=fight_back, new_intent=engage the murloc, kill it, then resume walking`,
      `  goal=run errands for matron, intent=fetching eggs, interrupt=whispered by player`,
      `    → intent_kind=continue, new_intent=greet briefly and keep moving`,
      `  goal=earn 50g, intent=mining iron in Stranglethorn, interrupt=bag_full`,
      `    → intent_kind=auction_house, new_intent=fly to Booty Bay AH and list ore`,
      `  goal=find Hester, intent=walking the harbor, interrupt=quest_done (Hester found)`,
      `    → goal_change=watch over the family. intent_kind=head_home, new_intent=return home with Hester`,
      ``,
      `=== Persona ===`,
      JSON.stringify(persona, null, 2),
    ].join("\n");

    const stateLines: string[] = [];
    if (req.level != null) stateLines.push(`level: ${req.level}`);
    if (req.hp_pct != null) stateLines.push(`HP: ${req.hp_pct.toFixed(0)}%`);
    if (req.mana_pct != null) stateLines.push(`mana: ${req.mana_pct.toFixed(0)}%`);
    if (req.zone) stateLines.push(`zone: ${req.zone}`);

    const user = [
      `Current goal: ${priorGoal || "(none yet — pick a sensible default given persona)"}`,
      `Currently doing: ${priorIntent || "(idling)"}`,
      `State: ${stateLines.join(", ") || "—"}`,
      ``,
      `INTERRUPT: ${req.interrupt}`,
      req.interrupt_context ? `Context: ${req.interrupt_context}` : "",
      ``,
      `What do you do next?`,
    ].filter(Boolean).join("\n");

    const { parsed, tokensIn, tokensOut } = await completeStructured({
      model: env.MODEL_CHATTER,
      system,
      user,
      schema: SoulCheckinLLMSchema,
      schemaName: "soul_checkin",
      maxTokens: 400,
    });

    const newGoal = parsed.goal_change && parsed.goal_change.trim().length > 0 ? parsed.goal_change.trim() : null;
    const finalGoal = newGoal ?? priorGoal;

    // Upsert goal/intent state.
    await db.execute(
      `INSERT INTO soul_goal (soul_id, goal_text, intent_text, intent_kind, intent_args,
                              intent_started_at, last_checkin_at, last_interrupt)
       VALUES (?, ?, ?, ?, ?, NOW(), NOW(), ?)
       ON DUPLICATE KEY UPDATE
         goal_text = VALUES(goal_text),
         intent_text = VALUES(intent_text),
         intent_kind = VALUES(intent_kind),
         intent_args = VALUES(intent_args),
         intent_started_at = NOW(),
         last_checkin_at = NOW(),
         last_interrupt = VALUES(last_interrupt)`,
      [
        soul.id,
        finalGoal || `(default for ${soul.name})`,
        parsed.new_intent,
        parsed.intent_kind,
        JSON.stringify({ args: parsed.intent_args }),
        req.interrupt,
      ],
    );

    // Audit log
    await db.execute(
      `INSERT INTO soul_checkin_log (soul_id, interrupt_kind, interrupt_ctx, prior_intent, new_intent, reasoning)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [soul.id, req.interrupt, req.interrupt_context, priorIntent, parsed.new_intent, parsed.reasoning],
    );

    const response: SoulCheckinResponse = {
      soul_id: soul.id,
      prior_goal: priorGoal,
      new_goal: newGoal,
      new_intent: parsed.new_intent,
      intent_kind: parsed.intent_kind,
      intent_args: parsed.intent_args,
      reasoning: parsed.reasoning,
      model: env.MODEL_CHATTER,
      tokens_in: tokensIn,
      tokens_out: tokensOut,
    };
    return c.json(response);
  },
);
