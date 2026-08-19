// Playerbot bridge routes:
//   POST /playerbot/lookup — { character_guid } → { soul_id | null }
//   POST /playerbot/chat   — persona- (and, for directed chat, memory-)grounded
//                            override of a bot's default chat line.
//
// The Eluna chat hook (lua/scripts/playerbot_bridge.lua) hits these to replace
// a bot's default chat with in-character dialogue.
//
// Memory model:
//   - Directed chat (whisper, or player-initiated /say near one bot) carries a
//     player_guid. When we also have a soul_id, we route through the SHARED
//     conversation pipeline (routes/conversation.ts) — same insight + memory +
//     reflection the stationary souls get. The bot remembers the player.
//   - Ambient broadcast (a bot's own /say, /general, /lfg, /trade with no
//     specific addressee) has no single player_guid to attribute memory to, so
//     it stays persona-only (the thin path below). See spec §5 step 3.

import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import type { RowDataPacket } from "mysql2";
import { complete } from "../llm.ts";
import { env } from "../env.ts";
import { pool } from "../db.ts";
import { buildConversation, type ConversationSoul } from "../conversation.ts";
import { canonicalizePlayerbotLookupName } from "../playerbot-name.ts";
import { recordSoulActivity } from "../activity.ts";

interface MapRow extends RowDataPacket {
  soul_id: number;
  character_name: string;
}

interface StrategyStateRow extends RowDataPacket {
  key: "nc" | "co";
  value: string | null;
}

interface SoulRow extends RowDataPacket, ConversationSoul {
  id: number;
  name: string;
  persona_json: unknown;
}

export const playerbotRoute = new Hono();

const LookupSchema = z.object({
  character_guid: z.number().int().positive(),
});
playerbotRoute.post("/lookup", zValidator("json", LookupSchema), async (c) => {
  const req = c.req.valid("json");
  const [rows] = await pool().execute<MapRow[]>(
    `SELECT sp.soul_id, ch.name AS character_name
     FROM soul_playerbot sp
     JOIN acore_characters.characters ch ON ch.guid = sp.character_guid
     WHERE sp.character_guid = ? LIMIT 1`,
    [req.character_guid],
  );
  const mapped = rows[0];
  return c.json({
    soul_id: mapped?.soul_id ?? null,
    character_name: mapped?.character_name ?? null,
    canonical_name: mapped
      ? canonicalizePlayerbotLookupName(mapped.character_name)
      : null,
  });
});

// PlayerbotRepository persists the actual engine strategy set after each nc/co
// mutation. Lua polls this endpoint and only calls a program "applied" once
// the expected strategies are visible here.
playerbotRoute.post("/strategy-state", zValidator("json", LookupSchema), async (c) => {
  const { character_guid } = c.req.valid("json");
  const [rows] = await pool().execute<StrategyStateRow[]>(
    `SELECT \`key\`, value
     FROM acore_playerbots.playerbots_db_store
     WHERE guid = ? AND \`key\` IN ('nc', 'co')
     ORDER BY id`,
    [character_guid],
  );
  const state = { nc: "", co: "" };
  for (const row of rows) state[row.key] = row.value ?? "";
  return c.json({
    character_guid,
    non_combat_state: state.nc,
    combat_state: state.co,
  });
});

export const PlayerbotGroupEventSchema = z.object({
  character_guid: z.number().int().positive(),
  outcome: z.enum(["completed", "timeout", "rejected"]),
  completion: z.enum(["grouped", "following", "party_filled", "follow_after_group", "ungrouped", "guidance", "status"]),
  command: z.enum(["invite", "lfg 5", "follow", "leave"]).nullable().optional().default(null),
  member_count: z.number().int().min(0).max(40),
  in_lfg: z.boolean(),
  in_dungeon: z.boolean(),
  correlation_id: z.string().uuid(),
});

playerbotRoute.post("/group-event", zValidator("json", PlayerbotGroupEventSchema), async (c) => {
  const event = c.req.valid("json");
  const db = pool();
  const [mappedRows] = await db.execute<MapRow[]>(
    `SELECT sp.soul_id, ch.name AS character_name
     FROM soul_playerbot sp
     JOIN acore_characters.characters ch ON ch.guid = sp.character_guid
     WHERE sp.character_guid = ? LIMIT 1`,
    [event.character_guid],
  );
  const mapped = mappedRows[0];
  if (!mapped) return c.json({ error: "mapped soul not found" }, 404);
  const eventType = event.outcome === "completed"
    ? "group.completed" as const
    : event.outcome === "timeout"
      ? "group.timeout" as const
      : "group.rejected" as const;
  await recordSoulActivity(db, {
    eventType,
    source: "group",
    soulId: mapped.soul_id,
    playerPresent: true,
    correlationId: event.correlation_id,
    summary: `${mapped.character_name} group action ${event.outcome}: ${event.completion}.`,
    detail: {
      outcome: event.outcome,
      completion: event.completion,
      command: event.command,
      member_count: event.member_count,
      in_lfg: event.in_lfg,
      in_dungeon: event.in_dungeon,
    },
  });
  return c.json({ ok: true });
});

const ChatSchema = z.object({
  // Either a real soul mapping, or pass char details for an on-the-fly
  // lightweight persona (random bots without a persona).
  soul_id: z.number().int().positive().optional(),
  character_guid: z.number().int().positive().optional(),
  char_name: z.string().min(1).max(32),
  // For random-bot fallback: their character's race/class/level inform the prompt.
  char_race: z.number().int().min(0).max(11).optional(),
  char_class: z.number().int().min(0).max(11).optional(),
  char_level: z.number().int().min(1).max(80).optional(),
  // Present for DIRECTED chat (whisper / near-bot say). When both this and a
  // soul_id resolve, we go through the memory-aware pipeline.
  player_guid: z.number().int().positive().optional(),
  player_name: z.string().min(1).max(32).optional(),
  original_msg: z.string().max(500).default(""),
  // Out-of-character context for the reply (e.g. classified whisper intent).
  // Flavors the LLM's answer but is NOT stored in memory.
  hint: z.string().max(400).default(""),
  // A mapped soul may initiate contact with a nearby real player. This path
  // reads their shared memory and records only the soul's line; it never
  // fabricates an incoming player message.
  proactive: z.boolean().default(false),
  channel: z.enum(["say", "yell", "general", "lfg", "trade", "party", "whisper"]).default("say"),
  group_intent: z.enum(["invite", "accept", "follow", "role", "queue", "leave", "status"]).optional(),
  group_correlation_id: z.string().uuid().optional(),
}).superRefine((value, ctx) => {
  if (value.proactive &&
      (value.character_guid == null || value.player_guid == null || value.player_name == null)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "proactive chat requires character_guid, player_guid, and player_name",
    });
  }
  if ((value.group_intent == null) !== (value.group_correlation_id == null)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "group intent and correlation id must be provided together",
    });
  }
});
const RACE_NAMES: Record<number, string> = {
  1: "Human", 2: "Orc", 3: "Dwarf", 4: "Night Elf", 5: "Forsaken",
  6: "Tauren", 7: "Gnome", 8: "Troll", 10: "Blood Elf", 11: "Draenei",
};
const CLASS_NAMES: Record<number, string> = {
  1: "Warrior", 2: "Paladin", 3: "Hunter", 4: "Rogue", 5: "Priest",
  6: "Death Knight", 7: "Shaman", 8: "Mage", 9: "Warlock", 11: "Druid",
};

const CHANNEL_GUIDE: Record<string, string> = {
  say: "Speak as you would to someone right next to you. 1 short sentence.",
  whisper: "Reply privately to one person. 1 short sentence, conversational, in-character.",
  yell: "Yell across the area — short, projecting, attention-grabbing.",
  general: "Chat in the zone-wide General channel. Casual, often quippy or asking after work/groups.",
  lfg: "LFG channel — looking for group for a dungeon or quest. Mention level/role if it fits.",
  trade: "Trade channel — buying/selling/looking-for. Brief, transactional.",
  party: "Party chat — banter with your group, in-character.",
};

playerbotRoute.post("/chat", zValidator("json", ChatSchema), async (c) => {
  const req = c.req.valid("json");
  const db = pool();

  let mappedSoulId: number | undefined;
  let canonicalReceiver = canonicalizePlayerbotLookupName(req.char_name);
  if (req.character_guid != null) {
    const [mappedRows] = await db.execute<MapRow[]>(
      `SELECT sp.soul_id, ch.name AS character_name
       FROM soul_playerbot sp
       JOIN acore_characters.characters ch ON ch.guid = sp.character_guid
       WHERE sp.character_guid = ? LIMIT 1`,
      [req.character_guid],
    );
    const mapped = mappedRows[0];
    if (mapped) {
      mappedSoulId = mapped.soul_id;
      canonicalReceiver = canonicalizePlayerbotLookupName(mapped.character_name);
    }
  }
  const authoritativeSoulId = mappedSoulId ?? req.soul_id;

  // === Memory-aware path: directed chat with a mapped soul ===
  // Requires both a soul_id and the addressing player's guid. This is the gap
  // the spec calls out — bots now remember players they talk to.
  if (authoritativeSoulId != null && req.player_guid != null && (req.original_msg || req.proactive)) {
    const [souls] = await db.execute<SoulRow[]>(
      `SELECT id, name, persona_json, spawn_zone FROM soul WHERE id = ? LIMIT 1`,
      [authoritativeSoulId],
    );
    const soul = souls[0];
    if (soul) {
      const result = await buildConversation(db, {
        soul,
        player_guid: req.player_guid,
        player_name: req.player_name ?? "a stranger",
        player_message: req.original_msg,
        proactive: req.proactive,
        promptHint: req.hint || undefined,
        actionMode: "none", // playerbots are driven by mod-playerbots, not creature actions
        speakerDescriptor: `a real player-character in WoW: WotLK speaking in the ${req.channel} channel.`,
        channelGuide: CHANNEL_GUIDE[req.channel] ?? CHANNEL_GUIDE.say,
        correlationId: req.group_correlation_id,
      });
      if (req.group_intent) {
        await recordSoulActivity(db, {
          eventType: "group.intent",
          source: "group",
          soulId: soul.id,
          playerPresent: true,
          correlationId: result.correlationId,
          summary: `${soul.name} interpreted a natural-language ${req.group_intent} request.`,
          detail: { intent: req.group_intent },
        });
      }
      return c.json({
        say: result.say,
        soul_name: result.soul_name,
        soul_id: result.soul_id,
        receiver_name: canonicalReceiver,
        channel: req.channel,
        memory: true,
        model: env.MODEL_CHATTER,
        tokens_in: result.tokensIn,
        tokens_out: result.tokensOut,
        correlation_id: result.correlationId,
      });
    }
    // fall through to persona-only if the soul row vanished
  }

  // === Persona-only path: ambient broadcast OR random bot ===
  let personaText = "";
  let speakerName = req.char_name;

  if (authoritativeSoulId != null) {
    const [souls] = await db.execute<SoulRow[]>(
      `SELECT id, name, persona_json FROM soul WHERE id = ? LIMIT 1`,
      [authoritativeSoulId],
    );
    const soul = souls[0];
    if (soul) {
      speakerName = soul.name;
      const persona =
        typeof soul.persona_json === "string"
          ? JSON.parse(soul.persona_json)
          : soul.persona_json;
      personaText = JSON.stringify(persona, null, 2);
    }
  }

  if (!personaText) {
    const race = RACE_NAMES[req.char_race ?? 1] ?? "Human";
    const cls = CLASS_NAMES[req.char_class ?? 1] ?? "Warrior";
    const lvl = req.char_level ?? 1;
    personaText = JSON.stringify({
      name: req.char_name,
      race,
      class: cls,
      level: lvl,
      vibe: lvl >= 70 ? "veteran adventurer, jaded but steady"
            : lvl >= 30 ? "mid-level grinder, busy with the grind"
            : "fresh-faced, learning the ropes",
    });
  }

  const system = [
    `You are ${speakerName}, a real player-character in WoW: WotLK speaking in the ${req.channel} channel.`,
    `Stay strictly in character. Period-appropriate fantasy speech, no modern tech, no AI references.`,
    `Respond to what was said to you. Don't open with "Hello" or "Greetings" unless the prior message demands it.`,
    CHANNEL_GUIDE[req.channel] ?? CHANNEL_GUIDE.say,
    ``,
    `=== Persona ===`,
    personaText,
  ].join("\n");

  const user = req.original_msg
    ? `Someone just said to you: "${req.original_msg}"\nReply in character.`
    : `Speak briefly in the ${req.channel} channel.`;

  const { text, tokensIn, tokensOut } = await complete({
    model: env.MODEL_CHATTER,
    system,
    user,
    maxTokens: 120,
  });
  const reply = text.trim().replace(/^["']|["']$/g, "");
  return c.json({
    say: reply,
    soul_name: speakerName,
    receiver_name: canonicalReceiver,
    channel: req.channel,
    memory: false,
    model: env.MODEL_CHATTER,
    tokens_in: tokensIn,
    tokens_out: tokensOut,
  });
});
