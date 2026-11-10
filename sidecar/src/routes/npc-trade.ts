// /npc/trade — structured negotiation. Player proposes a buy/sell with an
// item description and a copper amount. LLM evaluates against persona +
// current goal + soul's gold/inventory + insight (trust). Returns
// decision + counter + line + mood delta. If accepted, sidecar transfers
// gold and inventory in a single transaction.

import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import type { RowDataPacket } from "mysql2";
import {
  NpcTradeRequestSchema,
  NpcTradeLLMSchema,
  type NpcTradeResponse,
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

interface InvRow extends RowDataPacket {
  item_name: string;
  quantity: number;
}

interface InsightRow extends RowDataPacket {
  insight_text: string;
  trust_level: number;
}

interface GoldRow extends RowDataPacket {
  copper: number;
}

export const npcTradeRoute = new Hono();

npcTradeRoute.post(
  "/",
  zValidator("json", NpcTradeRequestSchema),
  async (c) => {
    const req = c.req.valid("json");
    const db = pool();

    // 1. Resolve soul.
    const [souls] = await db.execute<SoulRow[]>(
      "SELECT id, name, persona_json FROM soul WHERE creature_guid = ? LIMIT 1",
      [req.creature_guid],
    );
    const soul = souls[0];
    if (!soul) return c.json({ error: "soul not found" }, 404);
    const persona =
      typeof soul.persona_json === "string"
        ? JSON.parse(soul.persona_json)
        : (soul.persona_json as Record<string, unknown>);

    // 2. Inventory + gold + insight.
    const [inv] = await db.execute<InvRow[]>(
      "SELECT item_name, quantity FROM soul_inventory WHERE soul_id = ?",
      [soul.id],
    );
    const [goldRows] = await db.execute<GoldRow[]>(
      "SELECT copper FROM soul_gold WHERE soul_id = ?",
      [soul.id],
    );
    const goldCopper = goldRows[0]?.copper ?? 0;
    const [insRows] = await db.execute<InsightRow[]>(
      "SELECT insight_text, trust_level FROM insight WHERE player_guid = ? AND soul_id = ? LIMIT 1",
      [req.player_guid, soul.id],
    );
    const insight = insRows[0];

    // 3. Build LLM prompt.
    const systemLines = [
      `You are ${soul.name}, an NPC in ${resolveCoreDialect().gameLabel}. A player is trying to ${
        req.direction === "buy_from_soul"
          ? "BUY an item from you"
          : "SELL an item to you"
      }.`,
      `Decide whether to accept, refuse, or counter, AND name the matched inventory item.`,
      ``,
      `=== Trust + persona drive the decision ===`,
      `- "fairness" and "greed" values from your persona shape your fair price.`,
      `- Your current goal influences willingness — if you need money for the goal you'll sell more readily.`,
      `- Trust drops 1-3 below mid-line → bias against trade. Trust 8+ → friend price (slightly cheaper).`,
      `- Refusing because you don't have/want the item is fine. Be in-character.`,
      ``,
      `=== Your persona ===`,
      JSON.stringify(persona, null, 2),
      ``,
      `=== Your gold ===`,
      `${goldCopper} copper (${Math.floor(goldCopper / 10000)}g ${Math.floor((goldCopper % 10000) / 100)}s ${goldCopper % 100}c)`,
      ``,
      `=== Your inventory ===`,
      inv.length > 0
        ? inv.map((i) => `  - ${i.item_name} × ${i.quantity}`).join("\n")
        : "  (nothing for sale right now)",
      ``,
      insight
        ? `=== Your impression of ${req.player_name} (trust ${insight.trust_level}/10) ===\n${insight.insight_text}`
        : `=== You have no prior impression of ${req.player_name}. ===`,
    ];

    const userLines = [
      `${req.player_name} ${
        req.direction === "buy_from_soul" ? "wants to buy" : "wants to sell"
      }: "${req.item_description}"`,
      `Offering: ${req.gold_offered_copper} copper.`,
      ``,
      `Decide: accept / counter / refuse. Name the matched item from your inventory (or "none").`,
      `Provide your fair_price_copper for one unit so the math is auditable.`,
      `If countering, give counter_gold_copper. Mood delta: how this affects your view of them.`,
    ];

    const { parsed, tokensIn, tokensOut } = await completeStructured({
      model: env.MODEL_CHATTER,
      system: systemLines.join("\n"),
      user: userLines.join("\n"),
      schema: NpcTradeLLMSchema,
      schemaName: "npc_trade",
      maxTokens: 400,
    });

    // 4. If accepted AND we can validate inventory/gold, apply the transfer.
    let applied = false;
    if (parsed.decision === "accept" && parsed.matched_item !== "none") {
      const conn = await db.getConnection();
      try {
        await conn.beginTransaction();
        if (req.direction === "buy_from_soul") {
          // Soul gives 1 item to player; soul gains gold_offered_copper.
          const [check] = await conn.execute<InvRow[]>(
            "SELECT quantity FROM soul_inventory WHERE soul_id = ? AND item_name = ? LIMIT 1",
            [soul.id, parsed.matched_item],
          );
          if (check[0] && check[0].quantity > 0) {
            await conn.execute(
              "UPDATE soul_inventory SET quantity = quantity - 1 WHERE soul_id = ? AND item_name = ?",
              [soul.id, parsed.matched_item],
            );
            await conn.execute(
              "INSERT INTO soul_gold (soul_id, copper) VALUES (?, ?) ON DUPLICATE KEY UPDATE copper = copper + VALUES(copper)",
              [soul.id, req.gold_offered_copper],
            );
            applied = true;
          }
        } else {
          // Soul receives 1 item from player; soul pays gold_offered_copper.
          if (goldCopper >= req.gold_offered_copper) {
            await conn.execute(
              `INSERT INTO soul_inventory (soul_id, item_name, quantity)
               VALUES (?, ?, 1)
               ON DUPLICATE KEY UPDATE quantity = quantity + 1`,
              [soul.id, parsed.matched_item],
            );
            await conn.execute(
              "UPDATE soul_gold SET copper = copper - ? WHERE soul_id = ?",
              [req.gold_offered_copper, soul.id],
            );
            applied = true;
          }
        }
        if (parsed.mood_delta !== 0) {
          // Bump insight.trust_level by mood_delta if we have one.
          await conn.execute(
            `UPDATE insight SET trust_level = LEAST(10, GREATEST(1, trust_level + ?))
             WHERE player_guid = ? AND soul_id = ?`,
            [parsed.mood_delta, req.player_guid, soul.id],
          );
        }
        // Always log to memory so the next conversation knows about this trade.
        const memContent = `(trade) ${req.player_name} ${
          req.direction === "buy_from_soul"
            ? `bought "${parsed.matched_item}" for ${req.gold_offered_copper}c`
            : `sold "${parsed.matched_item}" for ${req.gold_offered_copper}c`
        } — ${parsed.decision}`;
        await conn.execute(
          `INSERT INTO memory (player_guid, soul_id, speaker, content)
           VALUES (?, ?, 'observed', ?)`,
          [req.player_guid, soul.id, memContent],
        );
        await conn.commit();
      } catch (err) {
        await conn.rollback();
        throw err;
      } finally {
        conn.release();
      }
    }

    const response: NpcTradeResponse = {
      decision: parsed.decision,
      say: parsed.say,
      matched_item: parsed.matched_item,
      fair_price_copper: parsed.fair_price_copper,
      counter_gold_copper: parsed.counter_gold_copper,
      mood_delta: parsed.mood_delta,
      applied,
      soul_id: soul.id,
      soul_name: soul.name,
      model: env.MODEL_CHATTER,
      tokens_in: tokensIn,
      tokens_out: tokensOut,
    };
    return c.json(response);
  },
);
