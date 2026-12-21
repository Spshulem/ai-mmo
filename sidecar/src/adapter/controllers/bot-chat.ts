// Humans talking to soul bots (port of lua/scripts/playerbot_bridge.lua):
//  - directed /say: the human's SELECTED player within 25 yd, 8 s per human;
//  - whispers: duel -> activity -> group-offer acceptance -> group plan ->
//    /playerbot/chat -> whisper reply -> delivery outcome -> re-plan against
//    fresh engine state, then dispatch;
//  - enrolled bots (soul authority) decide through soul-authority.ts instead;
//  - a mapped bot's own held-back /say (3.3.5 adapter only) gets a soul rewrite.
// Party/raid/battleground chat is not handled here: 3.3.5 LIVE does not register
// HandleGroupChat; group traffic belongs to coordination (F4).
//
// Conversation requests run strictly in order per (player, bot) pair, at most
// four per pair and 32 overall, so the soul's memory rows stay in order.

import { randomUUID } from "node:crypto";
import { featureRoutes } from "../feature-routes.ts";
import { accept, attend, attending, capture, currentPlayer, isAcceptance, near, resolve, type ActorRef } from "../chat-runtime.ts";
import { acked, generationOf, heardContext, readAuthority } from "../chat-observe.ts";
import { classifyGroupRequest, dispatchGroup, planGroup, type GroupPlan } from "../group-dispatch.ts";
import type { EventOf, PlayerRef } from "../protocol.ts";
import type { PlayerbotGroupIntent } from "../../playerbot-group.ts";
import { callRoute, type AdapterContext, type Controller } from "../runtime.ts";
import { soulForBot } from "../bot-souls.ts";
import { activityDescriber, activityReply } from "../soul-activity.ts";
import { authorityEnabled, handleAuthority } from "../soul-authority.ts";
import { handleDuel } from "../soul-duel.ts";
import { observe } from "../v2.ts";
import { distance, worldView } from "../world-state.ts";
import { describeLifeV3 } from "../../living-world-v3/drives.ts";

export const MAX_CHAT_QUEUE_DEPTH = 4;
export const MAX_CHAT_QUEUED = 32;
export const DIRECTED_SAY_RANGE = 25;
export const DIRECTED_SAY_COOLDOWN_MS = 8_000;
const OVERRIDE_RANGE = 35;

export const BRIDGE_LINES = {
  missed: "sorry, missed that - try again?",
  catching_up: "one sec, catching up",
} as const;

const GROUP_PENDING_NOTE =
  " Do not claim the action has already succeeded; describe it as pending until the observed-state follow-up.";

const CLASS_WORDS: Record<number, string> = {
  1: "warrior", 2: "paladin", 3: "hunter", 4: "rogue", 5: "priest", 6: "DK",
  7: "shaman", 8: "mage", 9: "warlock", 11: "druid",
};

type WhisperIntent =
  | "boost_request" | "heal_request" | "port_request" | "trade_inquiry"
  | "group_request" | "question" | "smalltalk";

export function classifyWhisperIntent(message: string): WhisperIntent {
  const lower = message.toLowerCase();
  if (lower.includes("boost") || lower.includes("carry") || lower.includes("run me")) return "boost_request";
  if (lower.includes("heal") || lower.includes("rez") || lower.includes("res ")) return "heal_request";
  if (lower.includes("port") || lower.includes("portal") || lower.includes("teleport")) return "port_request";
  if (lower.includes("trade") || lower.includes("buy") || lower.includes("sell") || lower.includes("wts") || lower.includes("wtb")) {
    return "trade_inquiry";
  }
  if (lower.includes("group") || lower.includes("party") || lower.includes("invite") || lower.includes("inv ")) return "group_request";
  if (lower.includes("?")) return "question";
  return "smalltalk";
}

/** INTENT_PROMPTS with every %s replaced by the class word and every %d by the level, as 3.3.5 does. */
export function whisperHint(message: string, bot: PlayerRef): string {
  const cls = CLASS_WORDS[bot.class || 1] ?? "adventurer";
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

// ---------- conversation queue ----------

type Reply = (ctx: AdapterContext, status: number, json: Record<string, unknown> | null) => Promise<void>;

interface Lane {
  running: boolean;
  items: Array<{ body: Record<string, unknown>; reply: Reply }>;
}

interface Queues {
  lanes: Map<string, Lane>;
  total: number;
}

function queues(ctx: AdapterContext): Queues {
  return ctx.state("bot-chat-queues", () => ({ lanes: new Map<string, Lane>(), total: 0 }));
}

/** ConversationKey(speaker, addressingPlayer): "player:bot". */
function conversationKey(bot: number, player: number): string {
  return `${player}:${bot}`;
}

/** EnqueueConversation: false (backpressure) when 32 are queued overall or four for this pair. */
export function enqueueConversation(ctx: AdapterContext, key: string, body: Record<string, unknown>, reply: Reply): boolean {
  const q = queues(ctx);
  if (q.total >= MAX_CHAT_QUEUED) return false;
  const lane = q.lanes.get(key) ?? { running: false, items: [] };
  if (lane.items.length >= MAX_CHAT_QUEUE_DEPTH) return false;
  q.lanes.set(key, lane);
  lane.items.push({ body, reply });
  q.total += 1;
  startNext(ctx, key);
  return true;
}

function startNext(ctx: AdapterContext, key: string): void {
  const q = queues(ctx);
  const lane = q.lanes.get(key);
  if (!lane || lane.running || lane.items.length === 0) return;
  lane.running = true;
  const job = lane.items[0]!;
  ctx.background("bot-chat-conversation", async (bg) => {
    let status = 0;
    let json: Record<string, unknown> | null = null;
    try {
      const res = await callRoute(featureRoutes.playerbot, "/chat", job.body);
      status = res.status;
      json = res.json;
    } catch (err) {
      console.error("[adapter] /playerbot/chat failed:", err);
    }
    try {
      await job.reply(bg, status, json);
    } catch (err) {
      console.error(`[adapter] conversation callback failed key=${key}:`, err);
    }
    lane.items.shift();
    q.total = Math.max(0, q.total - 1);
    lane.running = false;
    if (lane.items.length === 0) q.lanes.delete(key);
    else startNext(bg, key);
  });
}

/** BuildChatBody: a mapped soul's directed request with the public lines it heard. */
async function chatBody(
  ctx: AdapterContext,
  bot: PlayerRef,
  soulId: number,
  message: string,
  channel: "say" | "whisper",
  player: PlayerRef,
): Promise<Record<string, unknown>> {
  const body: Record<string, unknown> = {
    character_guid: bot.guid,
    char_name: bot.name,
    original_msg: message,
    channel,
    soul_id: soulId,
    player_guid: player.guid,
    player_name: player.name,
  };
  const lines = await heardContext(ctx, bot);
  const describe = activityDescriber(ctx);
  const v3Life = describeLifeV3(bot.guid);
  const baseActivity = describe ? await describe(ctx, bot) : "";
  const activity = [baseActivity, v3Life].filter(Boolean).join(" ").trim();
  if (activity) {
    body.hint = activity;
    body.activity_context = activity;
    if (lines.length >= 8) lines.shift();
    lines.push({ speaker: "Native activity", text: activity });
  }
  body.context_lines = lines;
  return body;
}

function sayText(status: number, json: Record<string, unknown> | null): string | null {
  const say = status >= 200 && status < 300 && typeof json?.say === "string" ? json.say : "";
  return say !== "" ? say : null;
}

// ---------- directed /say ----------

function cooldowns(ctx: AdapterContext): Map<number, number> {
  return ctx.state("bot-chat-directed-say", () => new Map<number, number>());
}

/**
 * SelectedSayBot / StillSelected: the human still has `bot` selected and is
 * within 25 yd in the same scope, read natively (chat_authority on the bot).
 */
async function stillSelected(ctx: AdapterContext, player: PlayerRef, bot: PlayerRef): Promise<boolean> {
  const auth = await readAuthority(ctx, bot, player);
  return !!auth && auth.peer_selected_guid === bot.guid && auth.near25 === true;
}

const PROXIMITY_SAY_RANGE = 18;

function reemitDirectedSay(ctx: AdapterContext, bot: PlayerRef, player: PlayerRef, text: string, proximity = false): void {
  // Living World v3: targeted /say guards on selected_by; untargeted /say guards on near_player within 25 yd.
  if (proximity) {
    ctx.emit({ kind: "bot.say", bot: bot.guid, text, near_player: player.guid });
  } else {
    ctx.emit({ kind: "bot.say", bot: bot.guid, text, selected_by: player.guid });
  }
}

export function findNearestBotForSay(ctx: AdapterContext, speaker: PlayerRef, maxRange = PROXIMITY_SAY_RANGE): PlayerRef | null {
  let best: PlayerRef | null = null;
  let bestDist = maxRange;
  for (const b of worldView(ctx).current.bots) {
    if (b.guid === speaker.guid) continue;
    const d = distance(speaker, b);
    if (d <= bestDist) {
      bestDist = d;
      best = b;
    }
  }
  return best;
}

async function handleHumanSay(ctx: AdapterContext, event: EventOf<"player.chat">): Promise<void> {
  const selected = event.selected_guid;
  let proximity = false;
  let target = selected && selected !== event.player.guid ? currentPlayer(ctx, selected) : null;
  if (!target && process.env.AI_MMO_UNTARGETED_SAY_ENABLED === "1") {
    target = findNearestBotForSay(ctx, event.player, PROXIMITY_SAY_RANGE);
    if (target) proximity = true;
  }
  if (!target) {
    console.log("[adapter] directed say ignored reason=no_near_selected_player");
    return;
  }
  const human = event.player.guid;
  const next = cooldowns(ctx);
  const now = ctx.now();
  for (const [guid, deadline] of next) if (deadline <= now) next.delete(guid);
  if ((next.get(human) ?? 0) > now) {
    console.log("[adapter] directed say ignored reason=human_cooldown");
    return;
  }
  const deadline = now + DIRECTED_SAY_COOLDOWN_MS;
  next.set(human, deadline);
  const playerRef = capture(event.player);
  const botRef = capture(target);
  const message = event.text;
  ctx.background("bot-chat-say", async (bg) => {
    const ok = proximity
      ? near(event.player, target!, DIRECTED_SAY_RANGE)
      : await stillSelected(bg, event.player, target!);
    if (!ok) {
      if (next.get(human) === deadline) next.delete(human);
      console.log("[adapter] directed say ignored reason=no_near_selected_player");
      return;
    }
    const correlation = randomUUID();
    const soulId = await soulForBot(bg, botRef.guid);
    const player = resolve(bg, playerRef);
    const bot = resolve(bg, botRef);
    if (!soulId || !player || !bot) return;
    if (proximity ? !near(player, bot, DIRECTED_SAY_RANGE) : !(await stillSelected(bg, player, bot))) return;
    attend(bg, bot.guid, 120);
    console.log(`[adapter] directed say received mode=${proximity ? "proximity" : "selected"} correlation=${correlation} bot=${bot.guid} bytes=${message.length}`);
    if (!proximity && authorityEnabled(bot.guid)) {
      await handleAuthority(bg, { player, bot, message, channel: "say", decision_id: correlation });
      return;
    }
    if (await handleDuel(bg, player, bot, message, correlation)) return;
    const status = await activityReply(bg, bot, message);
    if (status) {
      reemitDirectedSay(bg, bot, player, status, proximity);
      return;
    }
    const body = await chatBody(bg, bot, soulId, message, "say", player);
    body.conversation_id = correlation;
    const queued = enqueueConversation(bg, conversationKey(bot.guid, player.guid), body, async (cb, code, json) => {
      const p = resolve(cb, playerRef);
      const b = resolve(cb, botRef);
      if (!p || !b) {
        console.log("[adapter] directed say cancelled actor_or_target_changed");
        return;
      }
      reemitDirectedSay(cb, b, p, sayText(code, json) ?? BRIDGE_LINES.missed, proximity);
    });
    if (!queued) reemitDirectedSay(bg, bot, player, BRIDGE_LINES.catching_up, proximity);
  });
}

// ---------- whispers ----------

async function whisperFromBot(ctx: AdapterContext, bot: PlayerRef, to: PlayerRef, text: string): Promise<boolean> {
  const result = await acked(ctx, { kind: "bot.whisper", bot: bot.guid, to: to.guid, text });
  if (!result?.ok) {
    console.log(`[adapter] whisper delivery failed bot=${bot.name} error=${result?.error ?? "no_result"}`);
    return false;
  }
  return true;
}

function deliveryOutcome(ctx: AdapterContext, bot: number, correlation: string, outcome: string): void {
  console.log(`[adapter] whisper outcome correlation=${correlation} bot=${bot} outcome=${outcome}`);
  ctx.background("bot-chat-whisper-delivery", async () => {
    try {
      await callRoute(featureRoutes.playerbot, "/whisper-delivery", { character_guid: bot, correlation_id: correlation, outcome });
    } catch (err) {
      console.error("[adapter] /playerbot/whisper-delivery failed:", err);
    }
  });
}

/** Chat.accept with the engine's live state: group membership and shared General. */
async function acceptance(ctx: AdapterContext, human: PlayerRef, bot: PlayerRef, message: string): Promise<"invite me" | null> {
  if (!isAcceptance(message)) return null;
  try {
    const [botSide, humanSide] = await Promise.all([
      observe(ctx, bot.guid, generationOf(ctx, bot), ["chat_audience"], { peers: [human.guid] }),
      observe(ctx, human.guid, generationOf(ctx, human), ["body"]),
    ]);
    const audience = botSide.chat_audience ?? {};
    return accept(ctx, human, bot, message, {
      bot_in_group: audience.in_group === true,
      human_in_group: humanSide.body?.in_group === true,
      shares: Array.isArray(audience.shares) && (audience.shares as number[]).includes(human.guid),
    });
  } catch {
    return null;
  }
}

interface GroupDecision {
  intent: PlayerbotGroupIntent;
  plan: GroupPlan;
}

/** group.handle_whisper: classify, then plan against the engine's observed group state. */
async function groupDecision(ctx: AdapterContext, sender: PlayerRef, bot: PlayerRef, message: string): Promise<GroupDecision | null> {
  const intent = classifyGroupRequest(message);
  if (!intent) return null;
  const auth = await readAuthority(ctx, bot, sender);
  if (!auth) return null;
  return { intent, plan: planGroup(ctx.core, intent, auth.group) };
}

async function handleWhisper(ctx: AdapterContext, event: EventOf<"player.chat">): Promise<void> {
  const receiverEvent = event.target;
  if (!receiverEvent || receiverEvent.guid === event.player.guid) return;
  const senderRef = capture(event.player);
  const receiverRef = capture(receiverEvent);
  const message = event.text;
  ctx.background("bot-chat-whisper", async (bg) => {
    const correlation = randomUUID();
    const soulId = await soulForBot(bg, receiverRef.guid);
    const sender = resolve(bg, senderRef);
    const receiver = resolve(bg, receiverRef);
    if (!soulId || !sender || !receiver) return;
    attend(bg, receiver.guid, 120);
    if (authorityEnabled(receiver.guid)) {
      await handleAuthority(bg, {
        player: sender, bot: receiver, message, channel: "whisper", decision_id: correlation,
        on_delivery: (o) => deliveryOutcome(bg, receiverRef.guid, correlation, o.delivered ? "native_accepted" : "native_rejected"),
      });
      return;
    }
    if (await handleDuel(bg, sender, receiver, message, correlation)) return;
    const status = await activityReply(bg, receiver, message);
    if (status) {
      const delivered = await whisperFromBot(bg, receiver, sender, status);
      deliveryOutcome(bg, receiverRef.guid, correlation, delivered ? "fallback_accepted" : "native_rejected");
      return;
    }
    const accepted = await acceptance(bg, sender, receiver, message);
    const decision = await groupDecision(bg, sender, receiver, accepted ?? message);
    console.log(`[adapter] mapped player whisper received bytes=${message.length}`);

    const body = await chatBody(bg, receiver, soulId, message, "whisper", sender);
    body.conversation_id = correlation;
    body.hint = whisperHint(message, receiver);
    if (decision?.plan.acknowledgement) {
      body.group_intent = decision.intent.kind;
      body.group_correlation_id = correlation;
      body.hint = `${body.hint} ${decision.plan.acknowledgement}${GROUP_PENDING_NOTE}`;
    }

    const replyAndDispatch: Reply = async (cb, code, json) => {
      const liveSender = resolve(cb, senderRef);
      const liveReceiver = resolve(cb, receiverRef);
      if (!liveSender || !liveReceiver) {
        deliveryOutcome(cb, receiverRef.guid, correlation, "actor_unavailable");
        return;
      }
      const generated = sayText(code, json);
      const say = generated ?? decision?.plan.acknowledgement ?? BRIDGE_LINES.missed;
      const delivered = await whisperFromBot(cb, liveReceiver, liveSender, say);
      deliveryOutcome(cb, receiverRef.guid, correlation,
        delivered ? (generated ? "native_accepted" : "fallback_accepted") : "native_rejected");
      if (delivered && decision) {
        // Re-plan against current native membership before dispatching.
        const fresh = await groupDecision(cb, liveSender, liveReceiver, accepted ?? message);
        if (fresh) {
          await dispatchGroup(cb, { bot: liveReceiver.guid, sender: liveSender.guid, plan: fresh.plan, correlation_id: correlation });
        }
      }
    };
    const queued = enqueueConversation(bg, conversationKey(receiver.guid, sender.guid), body, replyAndDispatch);
    if (!queued) await replyAndDispatch(bg, 0, null);
  });
}

// ---------- a mapped bot's own /say (3.3.5 adapter) ----------

function reemitSay(ctx: AdapterContext, bot: PlayerRef, text: string): void {
  if (attending(ctx, bot.guid) || text === "") return;
  ctx.emit({ kind: "bot.say", bot: bot.guid, text });
}

function nearestHuman(ctx: AdapterContext, bot: PlayerRef): PlayerRef | undefined {
  return worldView(ctx).current.humans
    .filter((h) => near(bot, h, OVERRIDE_RANGE))
    .sort((a, b) => distance(bot, a) - distance(bot, b))[0];
}

/**
 * The engine already held the line (a human within 35 yd, 8 s per bot, half the
 * time). A bot attending a conversation stays quiet; an unmapped bot gets its
 * original line back; a mapped one gets its soul's rewrite.
 */
function handleBotSay(ctx: AdapterContext, event: EventOf<"bot.chat_out">): void {
  const bot = event.bot;
  const original = event.text;
  if (attending(ctx, bot.guid)) return;
  const nearby = nearestHuman(ctx, bot);
  if (!nearby) {
    reemitSay(ctx, bot, original);
    return;
  }
  const botRef: ActorRef = capture(bot);
  const nearbyRef: ActorRef = capture(nearby);
  ctx.background("bot-chat-rewrite", async (bg) => {
    const soulId = await soulForBot(bg, botRef.guid);
    const liveBot = resolve(bg, botRef);
    const liveHuman = resolve(bg, nearbyRef);
    if (!liveBot || !liveHuman || !near(liveBot, liveHuman, OVERRIDE_RANGE)) return;
    if (!soulId) {
      reemitSay(bg, liveBot, original);
      return;
    }
    const body = await chatBody(bg, liveBot, soulId, "", "say", liveHuman);
    body.proactive = true;
    body.hint = `You were about to say aloud: ${original}`;
    const queued = enqueueConversation(bg, conversationKey(liveBot.guid, liveHuman.guid), body, async (cb, code, json) => {
      const b = resolve(cb, botRef);
      const h = resolve(cb, nearbyRef);
      if (!b || !h || !near(b, h, OVERRIDE_RANGE)) return;
      reemitSay(cb, b, sayText(code, json) ?? original);
    });
    if (!queued) reemitSay(bg, liveBot, original);
  });
}

export const botChatController: Controller<"player.chat" | "bot.chat_out"> = {
  name: "bot-chat",
  feature: "bot_chat",
  kinds: ["player.chat", "bot.chat_out"],
  async handle(ctx, event) {
    if (event.kind === "bot.chat_out") {
      handleBotSay(ctx, event);
      return;
    }
    if (event.player.is_bot) return;
    if (event.channel === "whisper") await handleWhisper(ctx, event);
    else if (event.channel === "say") await handleHumanSay(ctx, event);
  },
};
