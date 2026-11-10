// Humans talking to soul bots: whispers (with natural-language party control),
// /say naming a nearby bot, and questions in party chat. Also rewrites a mapped
// bot's own /say line on 3.3.5, where the engine holds the line back first.
//
// Replies for one (bot, player) pair run strictly in order, four deep, so the
// soul's memory rows stay in conversation order.

import { featureRoutes } from "../feature-routes.ts";
import type { EventOf, PlayerRef } from "../protocol.ts";
import { callRoute, type AdapterContext, type Controller } from "../runtime.ts";
import { soulForBot } from "../bot-souls.ts";
import { distance, worldView } from "../world-state.ts";

const PAIR_QUEUE_DEPTH = 4;
const SAY_NAME_RANGE = 25;
const SAY_NEAREST_RANGE = 12;
const SAY_REWRITE_RANGE = 35;
const NO_ANSWER = "I could not form an answer just now.";

const CLASS_WORDS: Record<number, string> = {
  1: "warrior", 2: "paladin", 3: "hunter", 4: "rogue", 5: "priest", 6: "DK",
  7: "shaman", 8: "mage", 9: "warlock", 11: "druid",
};

type WhisperIntent =
  | "boost_request" | "heal_request" | "port_request" | "trade_inquiry"
  | "group_request" | "question" | "smalltalk";

export function classifyWhisperIntent(message: string): WhisperIntent {
  const lower = message.toLowerCase();
  if (/boost|carry|run me/.test(lower)) return "boost_request";
  if (/heal|rez|res /.test(lower)) return "heal_request";
  if (/port|portal|teleport/.test(lower)) return "port_request";
  if (/trade|buy|sell|wts|wtb/.test(lower)) return "trade_inquiry";
  if (/group|party|invite|inv /.test(lower)) return "group_request";
  if (lower.includes("?")) return "question";
  return "smalltalk";
}

export function whisperHint(message: string, bot: PlayerRef): string {
  const cls = CLASS_WORDS[bot.class] ?? "adventurer";
  const lvl = bot.level || 1;
  switch (classifyWhisperIntent(message)) {
    case "boost_request":
      return `(player asked you to boost/carry them through a dungeon. you're ${cls} a level ${lvl} ${cls}. answer naturally — accept if level-appropriate, decline politely if not, or explain conditions)`;
    case "heal_request":
      return `(player asked for a heal. answer based on whether you can — class ${cls} level ${lvl})`;
    case "port_request":
      return `(player asked for a portal/teleport. answer based on class ${cls} level ${lvl} — only mages can portal cleanly)`;
    case "trade_inquiry":
      return `(player wants to trade. respond as a level ${lvl} ${cls} with what you might sell or want)`;
    case "group_request":
      return `(player wants to group. accept or decline based on what you're doing — class ${cls} level ${lvl})`;
    case "question":
      return `(player asked you a question. answer plainly and briefly, in character — class ${cls} level ${lvl})`;
    default:
      return `(player whispered you. respond briefly, in character — class ${cls} level ${lvl})`;
  }
}

function isCommandLike(text: string): boolean {
  return /^[.;/!]/.test(text.trimStart());
}

interface ChatReply {
  say?: string;
  correlation_id?: string;
  group_action?: {
    chat_command: string | null;
    completion: string;
    acknowledgement: string;
    timeout_ms: number;
    fanout_limit: number;
    follow_after_group: boolean;
  };
}

/** Run `work` after earlier work for the same pair; drop when four are waiting. */
function enqueuePair(ctx: AdapterContext, bot: number, player: number, work: (bg: AdapterContext) => Promise<void>): boolean {
  const lanes = ctx.state("bot-chat-lanes", () => new Map<string, { depth: number; tail: Promise<void> }>());
  const key = `${bot}:${player}`;
  const lane = lanes.get(key) ?? { depth: 0, tail: Promise.resolve() };
  if (lane.depth >= PAIR_QUEUE_DEPTH) return false;
  lane.depth += 1;
  lanes.set(key, lane);
  ctx.background("bot-chat", async (bg) => {
    const previous = lane.tail;
    let release!: () => void;
    lane.tail = new Promise<void>((resolve) => { release = resolve; });
    try {
      await previous;
      await work(bg);
    } finally {
      lane.depth -= 1;
      if (lane.depth === 0) lanes.delete(key);
      release();
    }
  });
  return true;
}

function chatBody(bot: PlayerRef, soulId: number, player: PlayerRef, channel: string, message: string) {
  return {
    soul_id: soulId,
    character_guid: bot.guid,
    char_name: bot.name,
    char_race: bot.race,
    char_class: Math.min(bot.class, 11),
    char_level: Math.min(Math.max(bot.level, 1), 80),
    player_guid: player.guid,
    player_name: player.name,
    original_msg: message,
    channel,
    zone_id: bot.zone,
  };
}

async function handleWhisper(ctx: AdapterContext, event: EventOf<"player.chat">, bot: PlayerRef): Promise<void> {
  const player = event.player;
  const soulId = await soulForBot(ctx, bot.guid);
  if (!soulId) return;
  enqueuePair(ctx, bot.guid, player.guid, async (bg) => {
    const body = {
      ...chatBody(bot, soulId, player, "whisper", event.text),
      hint: whisperHint(event.text, bot),
      ...(event.group_context ? { group_context: event.group_context } : {}),
    };
    const res = await callRoute<ChatReply>(featureRoutes.playerbot, "/chat", body);
    const ok = res.status >= 200 && res.status < 300;
    const reply = ok ? res.json : null;
    const group = reply?.group_action;
    bg.emit({ kind: "bot.whisper", bot: bot.guid, to: player.guid, text: reply?.say || group?.acknowledgement || NO_ANSWER });
    if (group && reply?.correlation_id) {
      bg.emit({
        kind: "bot.group",
        bot: bot.guid,
        sender: player.guid,
        chat_command: group.chat_command as never,
        completion: group.completion,
        acknowledgement: group.acknowledgement,
        correlation_id: reply.correlation_id,
        timeout_ms: group.timeout_ms,
        fanout_limit: group.fanout_limit,
        follow_after_group: group.follow_after_group,
      });
    }
  });
}

/** The bot a human's /say addresses: one named within 25 yd, else the nearest within 12 yd. */
export async function addressedBot(ctx: AdapterContext, player: PlayerRef, text: string): Promise<PlayerRef | null> {
  const lower = ` ${text.toLowerCase().replace(/[^a-z0-9]+/g, " ")} `;
  const nearby = worldView(ctx).current.bots
    .map((b) => ({ b, d: distance(player, b) }))
    .filter(({ d }) => d <= SAY_NAME_RANGE)
    .sort((x, y) => x.d - y.d);
  const named = nearby.filter(({ b }) => b.name.length >= 3 && lower.includes(` ${b.name.toLowerCase()} `));
  for (const { b } of [...named, ...nearby.filter(({ d }) => d <= SAY_NEAREST_RANGE)]) {
    if (await soulForBot(ctx, b.guid)) return b;
  }
  return null;
}

async function handleSay(ctx: AdapterContext, event: EventOf<"player.chat">): Promise<void> {
  if (isCommandLike(event.text)) return;
  const bot = await addressedBot(ctx, event.player, event.text);
  if (!bot) return;
  const soulId = (await soulForBot(ctx, bot.guid))!;
  enqueuePair(ctx, bot.guid, event.player.guid, async (bg) => {
    const res = await callRoute<ChatReply>(featureRoutes.playerbot, "/chat", chatBody(bot, soulId, event.player, "say", event.text));
    if (res.status >= 200 && res.status < 300 && res.json?.say) {
      bg.emit({ kind: "bot.say", bot: bot.guid, text: res.json.say });
    }
  });
}

async function handleParty(ctx: AdapterContext, event: EventOf<"player.chat">): Promise<void> {
  if (!event.text.includes("?") || !event.members?.length) return;
  const bots = new Map(worldView(ctx).current.bots.map((b) => [b.guid, b]));
  for (const guid of event.members) {
    const bot = bots.get(guid);
    if (!bot || guid === event.player.guid) continue;
    const soulId = await soulForBot(ctx, guid);
    if (!soulId) continue;
    enqueuePair(ctx, guid, event.player.guid, async (bg) => {
      const res = await callRoute<ChatReply>(featureRoutes.playerbot, "/chat", chatBody(bot, soulId, event.player, "party", event.text));
      if (res.status >= 200 && res.status < 300 && res.json?.say) {
        bg.emit({ kind: "bot.party", bot: guid, text: res.json.say });
      }
    });
    return;
  }
}

/** 3.3.5: a mapped bot's own /say, held back by the engine, gets a soul rewrite. */
async function handleBotSay(ctx: AdapterContext, event: EventOf<"bot.chat_out">): Promise<void> {
  const bot = event.bot;
  const original = event.text;
  const nearest = worldView(ctx).current.humans
    .map((h) => ({ h, d: distance(bot, h) }))
    .filter(({ d }) => d <= SAY_REWRITE_RANGE)
    .sort((a, b) => a.d - b.d)[0]?.h;
  const soulId = nearest ? await soulForBot(ctx, bot.guid) : null;
  if (!nearest || !soulId) {
    ctx.emit({ kind: "bot.say", bot: bot.guid, text: original });
    return;
  }
  const queued = enqueuePair(ctx, bot.guid, nearest.guid, async (bg) => {
    const res = await callRoute<ChatReply>(featureRoutes.playerbot, "/chat", {
      ...chatBody(bot, soulId, nearest, "say", ""),
      proactive: true,
      hint: `You were about to say aloud: ${original}`.slice(0, 400),
    });
    const say = res.status >= 200 && res.status < 300 ? res.json?.say : undefined;
    bg.emit({ kind: "bot.say", bot: bot.guid, text: say || original });
  });
  if (!queued) ctx.emit({ kind: "bot.say", bot: bot.guid, text: original });
}

export const botChatController: Controller<"player.chat" | "bot.chat_out"> = {
  name: "bot-chat",
  feature: "bot_chat",
  kinds: ["player.chat", "bot.chat_out"],
  async handle(ctx, event) {
    if (event.kind === "bot.chat_out") {
      await handleBotSay(ctx, event);
      return;
    }
    if (event.player.is_bot) return;
    if (event.channel === "whisper") {
      if (event.target?.is_bot && event.target.guid !== event.player.guid && !isCommandLike(event.text)) {
        await handleWhisper(ctx, event, event.target);
      }
    } else if (event.channel === "say") {
      await handleSay(ctx, event);
    } else if (event.channel === "party" && !ctx.has("coordination")) {
      // A core that hands over coordination answers group questions there
      // (one rotating soul, 06_playerbot_coordination.lua's compose_group_reply).
      await handleParty(ctx, event);
    }
  },
};
