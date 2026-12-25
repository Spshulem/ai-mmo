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
import { randomUUID } from "node:crypto";
import { publicChatPrompt } from "../playerbot-public-context.ts";
import { commitmentMemory } from "../living-world/commitment-memory.ts";
import { meetingDecisionMemory } from "../living-world/meeting-decision-memory.ts";
import { meetingOutcomeMemory } from "../living-world/meeting-outcome-memory.ts";
import { professionMemory } from "../living-world/profession-memory.ts";
import { purchaseMemory } from "../living-world/purchase-memory.ts";
import { economicMemory } from "../living-world/economic-memory.ts";
import { demandMemory } from '../living-world/demand-memory.ts';
import { complete } from "../llm.ts";
import { env } from "../env.ts";
import { pool } from "../db.ts";
import { buildConversation, type ConversationSoul } from "../conversation.ts";
import { canonicalizePlayerbotLookupName } from "../playerbot-name.ts";
import { recordSoulActivity } from "../activity.ts";
import { modelUsageDetail } from "../model-usage.ts";
import { PLAYER_CHAT_STYLE } from "../player-chat-style.ts";
import { PlayerbotCoordinationEventSchema } from "../playerbot-coordination.ts";
import { publicChatCancellationRoute } from '../public-chat-cancellation.ts';
import {createDuelRoute} from '../soul-runtime/duel.ts';
import { resolveCoreDialect } from "../core-dialect.ts";
import {
  encodeV2CombatState,
  encodeV2NonCombatState,
} from "../playerbot-v2-strategy.ts";
import {
  PlayerbotGroupContextSchema,
  buildForeverPlayerbotGroupAction,
  classifyPlayerbotGroupIntent,
  playerbotGroupPromptHint,
} from "../playerbot-group.ts";
import {
  SyntheticPlayerProfileSchema,
  generateSyntheticPlayerProfile,
  messageHash,
  normalizeClientText,
  profilePrompt,
  publicChatEligibility,
  type SyntheticPlayerProfile,
} from "../living-population.ts";

interface MapRow extends RowDataPacket {
  soul_id: number;
  character_name: string;
}

interface StrategyStateRow extends RowDataPacket {
  key: "nc" | "co";
  value: string | null;
}

interface V2PersonalityRow extends RowDataPacket {
  skill_tier: number;
  verbosity: number;
  aggression: number;
  risk_tolerance: number;
  politeness: number;
  loyalty: number;
  activity_pref: number;
}

interface SoulRow extends RowDataPacket, ConversationSoul {
  id: number;
  name: string;
  persona_json: unknown;
}
interface ProfileRow extends RowDataPacket {
  profile_mode: string; fictional_region: string; timezone_name: string; age_band: string;
  fictional_occupation: string; life_context: string; play_schedule_json: unknown;
  preferred_content_json: unknown; preferred_roles_json: unknown; skill_level: string;
  chat_style: string; chat_cadence: string; rp_intensity: number; social_openness: number;
  helpfulness: number; competitiveness: number; disclosure_label: string;
  generator_version: string; generation_seed: string;
}
interface ChatStateRow extends RowDataPacket { last_public_at: Date | string | null; last_message_hash: string | null }
interface PendingDeliveryRow extends RowDataPacket {
  delivery_id: string; soul_id: number; channel_name: string; zone_id: number | null;
  speaker_name: string; humans_online: number; message_hash: string | null;
  tokens_in: number | null; tokens_out: number | null;
}

function parsedJson(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try { return JSON.parse(value); } catch { return []; }
}

async function loadPlayerProfile(db: ReturnType<typeof pool>, soulId: number): Promise<SyntheticPlayerProfile> {
  const [rows] = await db.execute<ProfileRow[]>(
    `SELECT profile_mode, fictional_region, timezone_name, age_band, fictional_occupation,
            life_context, play_schedule_json, preferred_content_json, preferred_roles_json,
            skill_level, chat_style, chat_cadence, rp_intensity, social_openness,
            helpfulness, competitiveness, disclosure_label, generator_version, generation_seed
     FROM soul_player_profile WHERE soul_id = ? LIMIT 1`, [soulId]);
  const row = rows[0];
  if (!row) return generateSyntheticPlayerProfile(soulId, process.env.LIVING_POPULATION_SEED ?? "ai-mmo-public-v1");
  return SyntheticPlayerProfileSchema.parse({
    profile_mode: row.profile_mode, fictional_region: row.fictional_region,
    timezone_name: row.timezone_name, age_band: row.age_band,
    fictional_occupation: row.fictional_occupation, life_context: row.life_context,
    play_schedule: parsedJson(row.play_schedule_json), preferred_content: parsedJson(row.preferred_content_json),
    preferred_roles: parsedJson(row.preferred_roles_json), skill_level: row.skill_level,
    chat_style: row.chat_style, chat_cadence: row.chat_cadence, rp_intensity: Number(row.rp_intensity),
    social_openness: Number(row.social_openness), helpfulness: Number(row.helpfulness),
    competitiveness: Number(row.competitiveness), disclosure_label: row.disclosure_label,
    generator_version: row.generator_version, generation_seed: row.generation_seed,
  });
}

export const playerbotRoute = new Hono();
playerbotRoute.route('/duel',createDuelRoute());
playerbotRoute.route('/', publicChatCancellationRoute(pool));

playerbotRoute.post('/whisper-delivery', zValidator('json', z.object({
  character_guid: z.number().int().positive(), correlation_id: z.string().uuid(),
  outcome: z.enum(['native_accepted','fallback_accepted','native_rejected','actor_unavailable']),
})), async c => {
  const input=c.req.valid('json');
  const [rows]=await pool().execute<MapRow[]>('SELECT soul_id FROM soul_playerbot WHERE character_guid=? LIMIT 1',[input.character_guid]);
  if (!rows[0]) return c.json({error:'unmapped_speaker'},404);
  await recordSoulActivity(pool(),{eventType:'conversation.delivery',source:'conversation',soulId:rows[0].soul_id,
    playerPresent:true,correlationId:input.correlation_id,summary:`Whisper delivery: ${input.outcome}.`,
    detail:{outcome:input.outcome,client_receipt_verified:false}});
  return c.json({ok:true});
});

const LookupSchema = z.object({
  character_guid: z.number().int().positive(),
});
playerbotRoute.post("/lookup", zValidator("json", LookupSchema), async (c) => {
  const req = c.req.valid("json");
  const { schemas } = resolveCoreDialect();
  const [rows] = await pool().execute<MapRow[]>(
    `SELECT sp.soul_id, ch.name AS character_name
     FROM soul_playerbot sp
     JOIN ${schemas.characters}.characters ch ON ch.guid = sp.character_guid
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
// the expected strategies are visible here. In WoW Forever mode, we read the
// persisted PlayerbotV2 personality row from characters.playerbot_v2_personality.
playerbotRoute.post("/strategy-state", zValidator("json", LookupSchema), async (c) => {
  const { character_guid } = c.req.valid("json");
  const dialectCfg = resolveCoreDialect();
  if (dialectCfg.dialect === "forever") {
    const [rows] = await pool().execute<V2PersonalityRow[]>(
      `SELECT skill_tier, verbosity, aggression, risk_tolerance, politeness, loyalty, activity_pref
       FROM ${dialectCfg.schemas.characters}.playerbot_v2_personality
       WHERE character_guid_low = ? LIMIT 1`,
      [character_guid],
    );
    const row = rows[0];
    if (!row) {
      return c.json({
        character_guid,
        non_combat_state: "",
        combat_state: "",
      });
    }
    return c.json({
      character_guid,
      non_combat_state: encodeV2NonCombatState({
        verbosity: Number(row.verbosity) as 0 | 1 | 2 | 3 | 4,
        politeness: Number(row.politeness) as 0 | 1 | 2,
        loyalty: Number(row.loyalty) as 0 | 1 | 2,
        activity_pref: Number(row.activity_pref),
      }),
      combat_state: encodeV2CombatState({
        aggression: Number(row.aggression) as 0 | 1 | 2 | 3,
        risk_tolerance: Number(row.risk_tolerance) as 0 | 1 | 2 | 3,
        skill_tier: Number(row.skill_tier) as 0 | 1 | 2 | 3,
      }),
    });
  }
  const [rows] = await pool().execute<StrategyStateRow[]>(
    `SELECT \`key\`, value
     FROM ${dialectCfg.schemas.playerbots}.playerbots_db_store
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
  command: z
    .enum([
      "invite",
      "lfg 5",
      "follow",
      "leave",
      "accept",
      "lfg_fill",
      "setrole tank",
      "setrole healer",
      "setrole dps",
      "setrole clear",
    ])
    .nullable()
    .optional()
    .default(null),
  member_count: z.number().int().min(0).max(40),
  in_lfg: z.boolean(),
  in_dungeon: z.boolean(),
  correlation_id: z.string().uuid(),
});

playerbotRoute.post("/group-event", zValidator("json", PlayerbotGroupEventSchema), async (c) => {
  const event = c.req.valid("json");
  const db = pool();
  const { schemas } = resolveCoreDialect();
  const [mappedRows] = await db.execute<MapRow[]>(
    `SELECT sp.soul_id, ch.name AS character_name
     FROM soul_playerbot sp
     JOIN ${schemas.characters}.characters ch ON ch.guid = sp.character_guid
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

playerbotRoute.post("/coordination-event", zValidator("json", PlayerbotCoordinationEventSchema), async (c) => {
  const event = c.req.valid("json");
  const db = pool();
  const { schemas } = resolveCoreDialect();
  const [rows] = await db.execute<MapRow[]>(
    `SELECT sp.soul_id, ch.name AS character_name
     FROM soul_playerbot sp
     JOIN ${schemas.characters}.characters ch ON ch.guid = sp.character_guid
     WHERE sp.character_guid = ? LIMIT 1`, [event.character_guid]);
  const mapped = rows[0];
  if (!mapped) return c.json({ error: "mapped soul not found" }, 404);
  await recordSoulActivity(db, {
    eventType: `coordination.${event.outcome}`,
    source: "coordination",
    soulId: mapped.soul_id,
    playerPresent: !event.speaker_is_playerbot,
    correlationId: event.correlation_id,
    summary: `${mapped.character_name} ${event.outcome} ${event.intent} from ${event.channel} chat.`,
    detail: {
      channel: event.channel, intent: event.intent, command: event.command,
      objective: event.objective ?? null,
      speaker_kind: event.speaker_is_playerbot ? "playerbot" : "human",
      reader_count: event.reader_count, actor_count: event.actor_count,
      map_id: event.map_id, instance_id: event.instance_id,
      moved: event.moved, in_combat: event.in_combat,
      target_guid: event.target_guid ?? null,
    },
  });
  return c.json({ ok: true });
});

const CHAT_MAX_RACE_ID = resolveCoreDialect().maxRaceId;
const ChatSchema = z.object({
  // Either a real soul mapping, or pass char details for an on-the-fly
  // lightweight persona (random bots without a persona).
  soul_id: z.number().int().positive().optional(),
  character_guid: z.number().int().positive().optional(),
  char_name: z.string().min(1).max(32),
  // For random-bot fallback: their character's race/class/level inform the prompt.
  // 3.3.5 race ids stop at 11; WoW Forever adds custom race ids.
  char_race: z.number().int().min(0).max(CHAT_MAX_RACE_ID).optional(),
  char_class: z.number().int().min(0).max(11).optional(),
  char_level: z.number().int().min(1).max(80).optional(),
  // Present for DIRECTED chat (whisper / near-bot say). When both this and a
  // soul_id resolve, we go through the memory-aware pipeline.
  player_guid: z.number().int().positive().optional(),
  player_name: z.string().min(1).max(32).optional(),
  original_msg: z.string().max(500).default(""),
  context_lines: z.array(z.object({speaker:z.string().min(1).max(32),text:z.string().max(500)})).max(8).default([]),
  conversation_id: z.string().uuid().optional(),
  offer_group: z.boolean().default(false),
  activity_context: z.string().max(800).optional(),
  // Out-of-character context for the reply (e.g. classified whisper intent).
  // Flavors the LLM's answer but is NOT stored in memory.
  hint: z.string().max(400).default(""),
  // A mapped soul may initiate contact with a nearby real player. This path
  // reads their shared memory and records only the soul's line; it never
  // fabricates an incoming player message.
  proactive: z.boolean().default(false),
  channel: z.enum(["say", "yell", "general", "lfg", "trade", "party", "raid", "battleground", "whisper"]).default("say"),
  group_intent: z.enum(["invite", "accept", "follow", "role", "queue", "leave", "status"]).optional(),
  group_correlation_id: z.string().uuid().optional(),
  group_context: PlayerbotGroupContextSchema.optional(),
  zone_id: z.number().int().nonnegative().optional(),
  humans_online: z.number().int().nonnegative().max(10000).default(1),
  overnight_simulation: z.boolean().default(false),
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
  raid: "Raid chat — concise coordination grounded in the current encounter and group state.",
  battleground: "Battleground chat — terse tactical updates, questions, and proposals. Suggestions are not completed actions.",
};

playerbotRoute.post("/chat", zValidator("json", ChatSchema), async (c) => {
  const req = c.req.valid("json");
  const db = pool();
  const dialectCfg = resolveCoreDialect();

  let mappedSoulId: number | undefined;
  let canonicalReceiver = canonicalizePlayerbotLookupName(req.char_name);
  if (req.character_guid != null) {
    const [mappedRows] = await db.execute<MapRow[]>(
      `SELECT sp.soul_id, ch.name AS character_name
       FROM soul_playerbot sp
       JOIN ${dialectCfg.schemas.characters}.characters ch ON ch.guid = sp.character_guid
       WHERE sp.character_guid = ? LIMIT 1`,
      [req.character_guid],
    );
    const mapped = mappedRows[0];
    if (mapped) {
      mappedSoulId = mapped.soul_id;
      canonicalReceiver = canonicalizePlayerbotLookupName(mapped.character_name);
    }
  }
  // When a body GUID is supplied, only the durable mapping may establish its
  // Soul identity; never let a caller pair an unmapped body with an arbitrary id.
  const authoritativeSoulId = req.character_guid != null ? mappedSoulId : req.soul_id;
  const isPublic = req.channel === "general" || req.channel === "lfg" || req.channel === "trade";
  if (isPublic && authoritativeSoulId == null) {
    return c.json({ error: "unmapped_public_speaker" }, 404);
  }
  const playerProfile = authoritativeSoulId != null
    ? await loadPlayerProfile(db, authoritativeSoulId)
    : null;

  // === Memory-aware path: directed chat with a mapped soul ===
  // Requires both a soul_id and the addressing player's guid. This is the gap
  // the spec calls out — bots now remember players they talk to.
  // Pair memory may contain whispers. Never reuse it for say/party/public
  // output; those paths receive only explicit public native audience context.
  if (req.channel === 'whisper' && authoritativeSoulId != null && req.player_guid != null && (req.original_msg || req.proactive)) {
    const [souls] = await db.execute<SoulRow[]>(
      `SELECT id, name, persona_json, spawn_zone FROM soul WHERE id = ? LIMIT 1`,
      [authoritativeSoulId],
    );
    const soul = souls[0];
    if (soul) {
      // Accepted shared agreements and the soul's own verified refusals are
      // separate projections. Never expose either in public channels or fall
      // back to somebody else's private decision evidence.
      const commitmentContext = (await Promise.all([
        commitmentMemory(db, soul.id, req.player_guid),professionMemory(db,soul.id),demandMemory(db,soul.id),
        purchaseMemory(db,soul.id),economicMemory(db,soul.id),meetingDecisionMemory(db,soul.id,req.player_guid),
        meetingOutcomeMemory(db,soul.id,req.player_guid),
      ])).filter(Boolean).join('\n\n');
      // WoW Forever has no Lua party bridge: the unified adapter forwards the
      // native group snapshot and the sidecar plans the PlayerbotV2 action here.
      // On 3.3.5 party control stays with playerbot_bridge.lua, so acore ignores it.
      const classifiedGroupIntent =
        dialectCfg.dialect === "forever" && !req.proactive && req.group_context && req.original_msg
          ? classifyPlayerbotGroupIntent(req.original_msg)
          : null;
      const autoGroupAction =
        classifiedGroupIntent && req.group_context
          ? buildForeverPlayerbotGroupAction(classifiedGroupIntent, req.group_context)
          : null;
      const mergedHint = [
        req.hint,
        autoGroupAction ? playerbotGroupPromptHint(autoGroupAction) : "",
      ]
        .filter(Boolean)
        .join(" ")
        .trim();
      const effectiveGroupIntent = req.group_intent ?? classifiedGroupIntent?.kind;
      const effectiveCorrelationId =
        req.group_correlation_id ?? (autoGroupAction ? randomUUID() : undefined);
      const result = await buildConversation(db, {
        soul,
        player_guid: req.player_guid,
        player_name: req.player_name ?? "a stranger",
        player_message: req.original_msg,
        proactive: req.proactive,
        promptHint: mergedHint || undefined,
        nativeActivity: req.activity_context,
        systemProfile: playerProfile ? profilePrompt(playerProfile) : undefined,
        contextLines: req.context_lines,
        commitmentContext,
        actionMode: "none", // playerbots are driven by mod-playerbots / PlayerbotV2, not creature actions
        speakerDescriptor: `a real player-character in ${dialectCfg.gameLabel} speaking in the ${req.channel} channel.`,
        channelGuide: CHANNEL_GUIDE[req.channel] ?? CHANNEL_GUIDE.say,
        correlationId: req.conversation_id ?? effectiveCorrelationId,
      });
      if (effectiveGroupIntent) {
        await recordSoulActivity(db, {
          eventType: "group.intent",
          source: "group",
          soulId: soul.id,
          playerPresent: true,
          correlationId: result.correlationId,
          summary: `${soul.name} interpreted a natural-language ${effectiveGroupIntent} request.`,
          detail: { intent: effectiveGroupIntent },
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
        ...(autoGroupAction ? { group_action: autoGroupAction } : {}),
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
    const race = dialectCfg.raceNames[req.char_race ?? 1] ?? RACE_NAMES[req.char_race ?? 1] ?? "Human";
    const cls = dialectCfg.classNames[req.char_class ?? 1] ?? CLASS_NAMES[req.char_class ?? 1] ?? "Warrior";
    const lvl = req.char_level ?? 1;
    const veteranLevel = dialectCfg.dialect === "forever" ? 55 : 70;
    personaText = JSON.stringify({
      name: req.char_name,
      race,
      class: cls,
      level: lvl,
      vibe: lvl >= veteranLevel ? "veteran adventurer, jaded but steady"
            : lvl >= 30 ? "mid-level grinder, busy with the grind"
            : "fresh-faced, learning the ropes",
    });
  }

  let deliveryId: string | undefined;
  if (isPublic && authoritativeSoulId != null) {
    await db.execute(`DELETE FROM soul_public_chat_delivery WHERE expires_at <= NOW(3)`);
    const [pending] = await db.execute<ChatStateRow[]>(
      `SELECT MAX(created_at) last_public_at, NULL last_message_hash FROM soul_public_chat_delivery`);
    const [soulState] = await db.execute<ChatStateRow[]>(
      `SELECT last_public_at, last_message_hash FROM soul_public_chat_state WHERE soul_id = ? LIMIT 1`,
      [authoritativeSoulId]);
    const zoneState = req.zone_id == null ? [] : (await db.execute<ChatStateRow[]>(
      `SELECT MAX(last_public_at) last_public_at, NULL last_message_hash
       FROM soul_public_chat_state WHERE last_zone_id = ?`, [req.zone_id]))[0];
    const [globalState] = await db.execute<ChatStateRow[]>(
      `SELECT MAX(last_public_at) last_public_at, NULL last_message_hash FROM soul_public_chat_state`);
    const toMs = (value: Date | string | null | undefined) => value ? new Date(value).getTime() : undefined;
    const gate = publicChatEligibility({
      nowMs: Date.now(), humansOnline: req.humans_online,
      // Internal native caller supplies only audience-eligible public context.
      isReply: req.original_msg.trim().length > 0 && req.context_lines.length > 0,
      overnightSimulation: req.overnight_simulation,
      lastSoulPublicMs: toMs(soulState[0]?.last_public_at),
      lastZonePublicMs: toMs(zoneState[0]?.last_public_at),
      lastGlobalPublicMs: toMs(globalState[0]?.last_public_at),
    });
    if (!gate.allowed) return c.json({ error: "public_chat_suppressed", reason: gate.reason }, 429);
    if (pending[0]?.last_public_at) return c.json({ error: "public_chat_suppressed", reason: "delivery_pending" }, 429);
    deliveryId = randomUUID();
    try {
      await db.execute(
        `INSERT INTO soul_public_chat_delivery
          (delivery_id, reservation_slot, soul_id, channel_name, zone_id, speaker_name, humans_online, expires_at)
         VALUES (?, 1, ?, ?, ?, ?, ?, TIMESTAMPADD(MINUTE, 2, NOW(3)))`,
        [deliveryId, authoritativeSoulId, req.channel, req.zone_id ?? null, speakerName, req.humans_online]);
    } catch (error) {
      if ((error as { code?: string }).code === "ER_DUP_ENTRY") {
        return c.json({ error: "public_chat_suppressed", reason: "delivery_pending" }, 429);
      }
      throw error;
    }
  }

  const system = [
    `You are ${speakerName}, a real player-character in ${dialectCfg.gameLabel} speaking in the ${req.channel} channel.`,
    playerProfile ? profilePrompt(playerProfile) : `Use concise, ordinary MMO player chat. Do not pretend to be an identifiable real person.`,
    PLAYER_CHAT_STYLE,
    `Respond to what was said to you. Don't open with "Hello" or "Greetings" unless the prior message demands it.`,
    CHANNEL_GUIDE[req.channel] ?? CHANNEL_GUIDE.say,
    ``,
    `=== Persona ===`,
    personaText,
  ].join("\n");

  // Classic class ids are a subset of CLASS_NAMES, so both cores share it.
  const user = publicChatPrompt(req, CLASS_NAMES);

  let completion;
  try {
    completion = req.offer_group && isPublic && req.char_level && req.char_class
      ? {text:`lvl ${req.char_level} ${CLASS_NAMES[req.char_class]?.toLowerCase() ?? 'player'} here - anyone want to quest together? whisper me`,tokensIn:0,tokensOut:0}
      : await complete({
      model: env.MODEL_CHATTER, system, user,
      // Reasoning models count internal reasoning against this budget. Keep the
      // result itself brief in the prompt, but leave enough room to reliably
      // produce the one-line answer at medium reasoning effort.
      maxTokens: 300,
      budgetClass: !req.proactive && req.player_guid != null && req.original_msg.trim().length > 0
        ? "interactive" : "background",
    });
  } catch (error) {
    if (deliveryId) await db.execute(`DELETE FROM soul_public_chat_delivery WHERE delivery_id = ?`, [deliveryId]);
    throw error;
  }
  const { text, tokensIn, tokensOut } = completion;
  const reply = normalizeClientText(text.trim().replace(/^["']|["']$/g, ""))
    .replace(/^["']|["']$/g, "");
  if (!reply) {
    if (deliveryId) await db.execute(`DELETE FROM soul_public_chat_delivery WHERE delivery_id = ?`, [deliveryId]);
    return c.json({ error: "model_empty_response" }, 503);
  }
  if (isPublic && authoritativeSoulId != null) {
    const hash = messageHash(reply);
    const [duplicates] = await db.execute<ChatStateRow[]>(
      `SELECT delivered_at last_public_at, message_hash last_message_hash
       FROM soul_public_chat_message
       WHERE message_hash = ? AND delivered_at >= TIMESTAMPADD(HOUR, -24, NOW()) LIMIT 1`, [hash]);
    if (duplicates.length > 0) {
      await db.execute(`DELETE FROM soul_public_chat_delivery WHERE delivery_id = ?`, [deliveryId!]);
      return c.json({ error: "public_chat_suppressed", reason: "duplicate" }, 429);
    }
    const [updated] = await db.execute(
      `UPDATE soul_public_chat_delivery SET message_hash=?, tokens_in=?, tokens_out=?
       WHERE delivery_id=? AND expires_at > NOW(3)`, [hash, tokensIn ?? null, tokensOut ?? null, deliveryId!]);
    if (Number((updated as { affectedRows?: number }).affectedRows ?? 0) !== 1) {
      return c.json({ error: "delivery_reservation_expired" }, 409);
    }
  }
  return c.json({
    say: reply,
    soul_name: speakerName,
    receiver_name: canonicalReceiver,
    channel: req.channel,
    memory: false,
    model: env.MODEL_CHATTER,
    tokens_in: tokensIn,
    tokens_out: tokensOut,
    delivery_id: deliveryId,
  });
});

const ChatDeliverySchema = z.object({ delivery_id: z.string().uuid() });
playerbotRoute.post("/chat-delivery", zValidator("json", ChatDeliverySchema), async (c) => {
  const { delivery_id } = c.req.valid("json");
  const db = pool();
  const conn = await db.getConnection();
  let delivered: PendingDeliveryRow | undefined;
  try {
    await conn.beginTransaction();
    const [rows] = await conn.execute<PendingDeliveryRow[]>(
      `SELECT delivery_id, soul_id, channel_name, zone_id, speaker_name, humans_online,
              message_hash, tokens_in, tokens_out
       FROM soul_public_chat_delivery
       WHERE delivery_id=? AND expires_at > NOW(3) FOR UPDATE`, [delivery_id]);
    delivered = rows[0];
    if (!delivered?.message_hash) {
      await conn.rollback();
      return c.json({ error: "delivery_not_found" }, 404);
    }
    await conn.execute(
      `INSERT INTO soul_public_chat_message (soul_id, channel_name, zone_id, message_hash)
       VALUES (?, ?, ?, ?)`,
      [delivered.soul_id, delivered.channel_name, delivered.zone_id, delivered.message_hash]);
    await conn.execute(
      `INSERT INTO soul_public_chat_state (soul_id, last_public_at, last_channel, last_zone_id, last_message_hash)
       VALUES (?, NOW(3), ?, ?, ?)
       ON DUPLICATE KEY UPDATE last_public_at=VALUES(last_public_at), last_channel=VALUES(last_channel),
         last_zone_id=VALUES(last_zone_id), last_message_hash=VALUES(last_message_hash)`,
      [delivered.soul_id, delivered.channel_name, delivered.zone_id, delivered.message_hash]);
    await conn.execute(`DELETE FROM soul_public_chat_delivery WHERE delivery_id=?`, [delivery_id]);
    await conn.commit();
  } catch (error) {
    await conn.rollback();
    throw error;
  } finally {
    conn.release();
  }
  try {
    await recordSoulActivity(db, {
      eventType: "public_chat.posted", source: "public_chat", soulId: delivered.soul_id,
      playerPresent: delivered.humans_online > 0,
      summary: `${delivered.speaker_name} posted a bounded ${delivered.channel_name} message.`,
      detail: {
        channel: delivered.channel_name, zone_id: delivered.zone_id,
        ...modelUsageDetail(env.MODEL_CHATTER, delivered.tokens_in ?? undefined, delivered.tokens_out ?? undefined),
      },
    });
  } catch (error) {
    console.warn("[playerbot] delivered chat activity write failed", error);
  }
  return c.json({ ok: true, delivery_id });
});
