// Bounded public (General) chatter for mapped Playerbots (port of
// lua/scripts/bot_alive_chat.lua, 3.3.5 LIVE). The engine owns eligibility and
// delivery; the sidecar composes one profile-grounded line through
// /playerbot/chat, which reserves a delivery slot the engine's receipt confirms
// (/playerbot/chat-delivery) or any abort releases (/playerbot/chat-cancel).
//
// Gates, as on 3.3.5: one generation in flight, 22 s between public lines
// realm-wide, 300 s per bot (an A -> B -> A chain gets one early return turn),
// replies 23 s after a delivered line up to depth 2, human General lines
// coalesced into one pending turn, a 90 s ambient tick (first at 12 s) that
// prefers bots with a shared audience and offers a group 1 time in 4 when
// ungrouped, and level-up lines. Env: AI_MMO_PLAYERBOT_PUBLIC_CHAT (tick and
// human replies), AI_MMO_PLAYERBOT_OVERNIGHT_CHAT, AI_MMO_PLAYERBOT_DINGS.
//
// 3.3.5's live predicates come from the engine: shares()/can-say/GetGroup() from
// the chat_audience reader at decision time and again before delivery, the
// delivered line's audience from bot.channel's result. Lua ran each decision in
// one world tick; here the decision reads the engine first, so a decision holds
// a `deciding` lock that the other entry points treat like the in-flight flag.

import { featureRoutes } from "../feature-routes.ts";
import {
  attending,
  auditSafe,
  capture,
  context,
  currentPlayer,
  heardSpeakers,
  mayReply,
  observe as observeLine,
  offer,
  resolve,
  scopeOf,
  type ChatEntry,
  type SharesFn,
} from "../chat-runtime.ts";
import { acked, generationOf } from "../chat-observe.ts";
import { communityAudit } from "../community-audit.ts";
import type { EventOf, PlayerRef } from "../protocol.ts";
import { callRoute, type AdapterContext, type Controller } from "../runtime.ts";
import { activityDescriber } from "../soul-activity.ts";
import { currentBoot, observe } from "../v2.ts";
import { worldView } from "../world-state.ts";
import { cachedSoul, warmMappedSouls } from "./mapped-souls.ts";
import { luaTimerDue } from "./social.ts";

export const PUBLIC_CHAT_TICK_MS = 90_000;
export const PUBLIC_CHAT_FIRST_TICK_MS = 12_000;
export const GLOBAL_GAP_MS = 22_000;
export const PER_BOT_GAP_MS = 300_000;
/** The return turn may come 40 s after the speaker's own line. */
export const RETURN_TURN_AFTER_MS = 40_000;
export const REPLY_DELAY_MS = 23_000;
export const SOURCE_TTL_MS = 180_000;
const MAX_PLAYERS = 3200;
const AUDIENCE_PEERS_MAX = 64;
const ACTIVITY_MAX = 800;
export const REPLY_HINT = "Reply to the last speaker, not a new topic. Do not promise group actions.";
const SAFE_REASONS = new Set(["no_humans", "global_cooldown", "zone_cooldown", "soul_cooldown", "delivery_pending", "duplicate"]);

export interface PublicChatConfig {
  enabled: boolean;
  overnight: boolean;
  dings: boolean;
}

export function publicChatConfig(env: Record<string, string | undefined> = process.env): PublicChatConfig {
  return {
    enabled: env.AI_MMO_PLAYERBOT_PUBLIC_CHAT === "1",
    overnight: env.AI_MMO_PLAYERBOT_OVERNIGHT_CHAT === "1",
    dings: env.AI_MMO_PLAYERBOT_DINGS === "1",
  };
}

interface PublicState {
  inflight: boolean;
  deciding: boolean;
  nextGlobal: number;
  nextBot: Map<number, number>;
  pendingHuman: ChatEntry | null;
  humanTimer: boolean;
}

function publicState(ctx: AdapterContext): PublicState {
  return ctx.state("public-chat", () => ({
    inflight: false, deciding: false, nextGlobal: 0, nextBot: new Map(), pendingHuman: null, humanTimer: false,
  }));
}

function busy(ctx: AdapterContext, s: PublicState): boolean {
  return s.inflight || s.deciding || ctx.now() < s.nextGlobal;
}

const log = (line: string) => console.log(line);

// ---------- engine reads ----------

export interface Audience {
  scope: string;
  can_say: boolean;
  in_group: boolean;
  shares: Set<number>;
}

/** chat_audience on `body` for `peers` (chunked by the reader's 64-peer bound); null when unreadable. */
async function readAudience(ctx: AdapterContext, body: PlayerRef, peers: readonly number[]): Promise<Audience | null> {
  const unique = [...new Set(peers.filter((g) => g !== body.guid))];
  const chunks: number[][] = [];
  for (let i = 0; i < unique.length; i += AUDIENCE_PEERS_MAX) chunks.push(unique.slice(i, i + AUDIENCE_PEERS_MAX));
  if (chunks.length === 0) chunks.push([]);
  const generation = generationOf(ctx, body);
  const reads = await Promise.all(chunks.map((chunk) =>
    observe(ctx, body.guid, generation, ["chat_audience"], { peers: chunk })
      .then((data) => data.chat_audience ?? null)
      .catch(() => null)));
  const first = reads[0];
  if (!first || reads.some((r) => r === null) || typeof first.scope !== "string") return null;
  const shares = new Set<number>();
  for (const r of reads) for (const g of Array.isArray(r!.shares) ? (r!.shares as unknown[]) : []) {
    if (typeof g === "number") shares.add(g);
  }
  return { scope: first.scope, can_say: first.can_say === true, in_group: first.in_group === true, shares };
}

function sharesFor(viewer: number, audience: Audience): SharesFn {
  return (a, b) => a === viewer && (b === viewer ? audience.can_say : audience.shares.has(b));
}

function humansOnline(ctx: AdapterContext): number {
  return worldView(ctx).current.humans.length;
}

function players(ctx: AdapterContext) {
  return worldView(ctx).current.bots.slice(0, MAX_PLAYERS);
}

// ---------- CanSpeak / ComposeAndDeliver ----------

function canSpeak(ctx: AdapterContext, s: PublicState, bot: number, source: ChatEntry | null): boolean {
  if (attending(ctx, bot)) return false;
  const nextAt = s.nextBot.get(bot) ?? 0;
  const now = ctx.now();
  if (now >= nextAt) return true;
  // A -> B -> A needs no third bystander. Only the live original speaker may take
  // this one return turn; ambient and unrelated replies stay limited.
  return !!source && source.depth === 1 && !source.return_used && !!source.root_speaker &&
    source.root_speaker.guid === bot && resolve(ctx, source.root_speaker) !== null &&
    now >= nextAt - PER_BOT_GAP_MS + RETURN_TURN_AFTER_MS;
}

interface ComposeRequest {
  bot: PlayerRef;
  humans: number;
  hint: string;
  source: ChatEntry | null;
  offerGroup: boolean;
  /** The caller already holds the decision lock (tick, ReplyTo). */
  held: boolean;
  /** A fresh chat_audience read of the bot covering its heard speakers. */
  audience?: Audience;
}

/**
 * bot_alive_chat.lua ComposeAndDeliver. Resolves once the line was reserved (true)
 * or refused (false); generation and delivery continue in background work.
 */
async function compose(ctx: AdapterContext, req: ComposeRequest): Promise<boolean> {
  const s = publicState(ctx);
  if (!req.held) {
    if (busy(ctx, s)) return false;
    s.deciding = true;
  }
  let job: Parameters<typeof generateAndDeliver>[1] | null = null;
  try {
    const bot = resolve(ctx, capture(req.bot));
    if (!bot) return false;
    const audience = req.audience ?? await readAudience(ctx, bot, heardSpeakers(ctx, bot));
    if (!audience || !audience.can_say || s.inflight || ctx.now() < s.nextGlobal || !canSpeak(ctx, s, bot.guid, req.source)) return false;
    const soulId = cachedSoul(ctx, bot.guid);
    if (!soulId) return false;
    if (req.source) req.source.return_used = true;
    const shares = sharesFor(bot.guid, audience);
    const safe = req.humans === 0 && auditSafe(ctx, bot, shares) && (!req.source || req.source.audit_safe === true);
    const now = ctx.now();
    s.inflight = true;
    s.nextGlobal = now + GLOBAL_GAP_MS;
    s.nextBot.set(bot.guid, now + PER_BOT_GAP_MS);
    job = { bot, soulId, scope: audience.scope, auditSafe: safe, contextLines: context(ctx, bot, shares), req };
  } finally {
    if (!req.held) s.deciding = false;
  }
  if (!job) return false;
  const reserved = job;
  ctx.background("public-chat", (bg) => generateAndDeliver(bg, reserved));
  return true;
}

function cancel(ctx: AdapterContext, deliveryId: string | undefined, attempt = 1): void {
  if (!deliveryId) return;
  ctx.background("public-chat-cancel", async (bg) => {
    let ok = false;
    try {
      const res = await callRoute(featureRoutes.playerbot, "/chat-cancel", { delivery_id: deliveryId });
      ok = res.status >= 200 && res.status < 300;
    } catch {
      ok = false;
    }
    if (!ok && attempt < 2) {
      await bg.sleep(1000);
      cancel(bg, deliveryId, attempt + 1);
    }
  });
}

async function generateAndDeliver(
  ctx: AdapterContext,
  job: {
    bot: PlayerRef;
    soulId: number;
    scope: string;
    auditSafe: boolean;
    contextLines: Array<{ speaker: string; text: string }>;
    req: ComposeRequest;
  },
): Promise<void> {
  const s = publicState(ctx);
  const { bot, req } = job;
  const source = req.source;
  const botRef = capture(bot);
  let res: { status: number; json: Record<string, unknown> | null };
  try {
    let activity: string | undefined;
    const describe = activityDescriber(ctx);
    if (describe) {
      try {
        const value = await describe(ctx, bot);
        if (typeof value === "string" && value.length <= ACTIVITY_MAX) activity = value;
      } catch {
        activity = undefined;
      }
    }
    const cfg = publicChatConfig();
    res = await callRoute<Record<string, unknown>>(featureRoutes.playerbot, "/chat", {
      soul_id: job.soulId, character_guid: bot.guid, char_name: bot.name,
      char_race: bot.race, char_class: bot.class, char_level: bot.level,
      channel: "general", original_msg: source ? source.text : "", hint: req.hint, zone_id: bot.zone,
      context_lines: job.contextLines, offer_group: req.offerGroup,
      ...(activity !== undefined ? { activity_context: activity } : {}),
      humans_online: req.humans, overnight_simulation: cfg.overnight,
    });
  } catch {
    res = { status: 0, json: null };
  } finally {
    s.inflight = false;
  }
  // Metadata only: never log generated text or the response body.
  if (res.status < 200 || res.status >= 300 || !res.json) {
    const reason = typeof res.json?.reason === "string" ? res.json.reason : "";
    log(`[ai-mmo] public chat outcome=http_unavailable status=${res.status} reason=${SAFE_REASONS.has(reason) ? reason : "unknown"}`);
    return;
  }
  const deliveryId = typeof res.json.delivery_id === "string" ? res.json.delivery_id : undefined;
  const live = resolve(ctx, botRef);
  const sourceSpeaker = source ? resolve(ctx, source.speaker) : null;
  const audience = live
    ? await readAudience(ctx, live, sourceSpeaker ? [sourceSpeaker.guid] : [])
    : null;
  const liveBot = resolve(ctx, botRef);
  if (!live || !liveBot || attending(ctx, liveBot.guid) || !audience || audience.scope !== job.scope || !audience.can_say) {
    cancel(ctx, deliveryId);
    log("[ai-mmo] public chat outcome=actor_changed");
    return;
  }
  if (source) {
    const speaker = resolve(ctx, source.speaker);
    if (ctx.now() - source.at > SOURCE_TTL_MS || !speaker || !audience.shares.has(speaker.guid)) {
      cancel(ctx, deliveryId);
      return;
    }
  }
  if (req.offerGroup && audience.in_group) {
    cancel(ctx, deliveryId);
    return;
  }
  const line = typeof res.json.say === "string" ? res.json.say : "";
  if (!line || !deliveryId) {
    cancel(ctx, deliveryId);
    log("[ai-mmo] public chat outcome=invalid_response");
    return;
  }
  const sent = await acked(ctx, { kind: "bot.channel", bot: liveBot.guid, channel: "general", text: line, delivery_id: deliveryId });
  if (sent?.ok !== true) {
    cancel(ctx, deliveryId);
    log(sent ? "[ai-mmo] public chat outcome=native_rejected" : "[ai-mmo] public chat outcome=native_unacknowledged");
    return;
  }
  ctx.background("public-chat-delivery", async () => {
    await callRoute(featureRoutes.playerbot, "/chat-delivery", { delivery_id: deliveryId });
  });
  const heardBy = Array.isArray(sent.data?.audience) ? (sent.data!.audience as unknown[]).filter((g): g is number => typeof g === "number") : [];
  const listeners = heardBy.map((g) => currentPlayer(ctx, g)).filter((p): p is PlayerRef => p !== null);
  const speakerNow = resolve(ctx, botRef) ?? liveBot;
  const event = observeLine(ctx, speakerNow, line, listeners, true, source ? source.depth + 1 : 0);
  event.delivery_id = deliveryId;
  event.root_delivery_id = source ? (source.root_delivery_id ?? source.delivery_id) : deliveryId;
  // RealPlayerCount(Players()) == 0: no human online, and nobody but known bots heard it.
  const world = worldView(ctx).current;
  const botGuids = new Set(world.bots.map((b) => b.guid));
  const noHumans = world.humans.length === 0 && heardBy.every((g) => botGuids.has(g));
  event.audit_safe = job.auditSafe && noHumans;
  try {
    communityAudit().record({
      delivery_id: deliveryId, root_id: event.root_delivery_id ?? "",
      parent_id: source?.delivery_id ?? "", actor: botRef.guid, depth: event.depth, scope: job.scope,
      text: line, at: Math.floor(ctx.now() / 1000), safe: event.audit_safe, offer: req.offerGroup,
    });
  } catch {
    log("[ai-mmo] community_audit outcome=write_failed");
  }
  event.root_speaker = source ? (source.root_speaker ?? source.speaker) : event.speaker;
  if (req.offerGroup) offer(ctx, speakerNow, listeners, "general");
  log(`[ai-mmo] contextual public delivery bot=${botRef.guid} depth=${event.depth} offer=${req.offerGroup}`);
  if (mayReply(event.depth)) {
    ctx.background("public-reply", async (bg) => {
      await bg.sleep(REPLY_DELAY_MS);
      await replyTo(bg, event);
    });
  }
}

// ---------- ReplyTo ----------

function skipped(event: ChatEntry, reason: string, mapped = 0, audience = 0, shared = 0): void {
  // Fixed reason vocabulary and counts only; no actor names or chat text.
  log(`[ai-mmo] public reply skipped reason=${reason} depth=${event.depth} mapped=${mapped} audience=${audience} shared=${shared}`);
}

/** bot_alive_chat.lua ReplyTo. */
export async function replyTo(ctx: AdapterContext, event: ChatEntry | null, attempt = 0): Promise<void> {
  if (!event || !mayReply(event.depth)) return;
  const s = publicState(ctx);
  if (ctx.now() - event.at > SOURCE_TTL_MS) {
    skipped(event, "expired");
    return;
  }
  if (busy(ctx, s)) {
    if (attempt < 2) {
      const delay = Math.max(1000, s.nextGlobal - ctx.now() + 1000);
      ctx.background("public-reply-retry", async (bg) => {
        await bg.sleep(delay);
        await replyTo(bg, event, attempt + 1);
      });
    } else {
      skipped(event, "busy");
    }
    return;
  }
  const speaker = resolve(ctx, event.speaker);
  if (!speaker) {
    skipped(event, "speaker_unavailable");
    return;
  }
  const humans = humansOnline(ctx);
  if (humans === 0 && !publicChatConfig().overnight) {
    skipped(event, "overnight_disabled");
    return;
  }
  s.deciding = true;
  try {
    const mappedBots = players(ctx).filter((b) => b.guid !== event.speaker.guid && cachedSoul(ctx, b.guid) !== null);
    const heard = new Set(mappedBots.filter((b) => resolve(ctx, event.audience.get(b.guid)) !== null).map((b) => b.guid));
    const audience = heard.size > 0 ? await readAudience(ctx, speaker, [...heard]) : null;
    let mapped = 0;
    let inAudience = 0;
    let shared = 0;
    for (const bot of mappedBots) {
      mapped += 1;
      if (!heard.has(bot.guid)) continue;
      inAudience += 1;
      if (!audience?.shares.has(bot.guid)) continue;
      shared += 1;
      if (canSpeak(ctx, s, bot.guid, event)) {
        await compose(ctx, { bot, humans, hint: REPLY_HINT, source: event, offerGroup: false, held: true });
        return;
      }
    }
    skipped(event, mapped === 0 ? "no_mapped_peer" : inAudience === 0 ? "no_live_audience" :
      shared === 0 ? "audience_changed" : "peer_cooldown", mapped, inAudience, shared);
  } finally {
    s.deciding = false;
  }
}

// ---------- entry points ----------

/** A human's General line: remember it, and reply now or in one coalesced pending turn. */
function humanLine(ctx: AdapterContext, event: EventOf<"player.chat">): void {
  const listeners = (event.audience ?? []).map((g) => currentPlayer(ctx, g)).filter((p): p is PlayerRef => p !== null);
  const entry = observeLine(ctx, event.player, event.text, listeners, false, 0);
  const s = publicState(ctx);
  if (!busy(ctx, s)) {
    ctx.background("public-reply", (bg) => replyTo(bg, entry));
    return;
  }
  s.pendingHuman = entry;
  if (!s.humanTimer) {
    s.humanTimer = true;
    ctx.background("public-reply-pending", async (bg) => {
      await bg.sleep(REPLY_DELAY_MS);
      const latest = s.pendingHuman;
      s.pendingHuman = null;
      s.humanTimer = false;
      await replyTo(bg, latest);
    });
  }
}

/** bot_alive_chat.lua PublicChatTick (from background work). */
export async function publicChatTick(ctx: AdapterContext): Promise<void> {
  const s = publicState(ctx);
  const humans = humansOnline(ctx);
  if (humans === 0 && !publicChatConfig().overnight) return;
  // ComposeAndDeliver would refuse; the tick has no other effect.
  if (busy(ctx, s)) return;
  const now = ctx.now();
  const candidates = players(ctx).filter((p) => (p.level ?? 0) > 0 && cachedSoul(ctx, p.guid) !== null &&
    now >= (s.nextBot.get(p.guid) ?? 0));
  if (candidates.length === 0) return;
  s.deciding = true;
  try {
    // Scope buckets avoid comparing every bot with the whole realm.
    const buckets = new Map<string, number[]>();
    for (const c of candidates) {
      const key = scopeOf(c);
      const list = buckets.get(key) ?? [];
      list.push(c.guid);
      buckets.set(key, list);
    }
    const audiences = await Promise.all(candidates.map((c) =>
      readAudience(ctx, c, [...buckets.get(scopeOf(c))!, ...heardSpeakers(ctx, c)])));
    const speakers = new Set<number>();
    const able: number[] = [];
    candidates.forEach((c, i) => {
      if (audiences[i]?.can_say) {
        speakers.add(c.guid);
        able.push(i);
      }
    });
    if (able.length === 0) return;
    // Prefer an actual shared native audience over an isolated monologue.
    const social = able.filter((i) => buckets.get(scopeOf(candidates[i]!))!
      .some((peer) => peer !== candidates[i]!.guid && speakers.has(peer) && audiences[i]!.shares.has(peer)));
    const pool = social.length > 0 ? social : able;
    const pick = pool[Math.floor(ctx.random() * pool.length)]!;
    const audience = audiences[pick]!;
    const offerGroup = !audience.in_group && Math.floor(ctx.random() * 4) === 0;
    await compose(ctx, { bot: candidates[pick]!, humans, hint: "", source: null, offerGroup, held: true, audience });
  } finally {
    s.deciding = false;
  }
}

export const publicChatController: Controller<"world.snapshot" | "player.level" | "player.chat"> = {
  name: "public-chat",
  feature: "public_chat",
  kinds: ["world.snapshot", "player.level", "player.chat"],
  handle(ctx, event) {
    // The chat readers this needs exist only on a protocol v2 engine.
    if (!currentBoot(ctx)) return;
    const cfg = publicChatConfig();
    if (event.kind === "player.level") {
      const bot = event.player;
      if (!cfg.dings || !bot.is_bot || cachedSoul(ctx, bot.guid) === null) return;
      const humans = humansOnline(ctx);
      ctx.background("public-ding", async (bg) => {
        await compose(bg, {
          bot, humans, source: null, offerGroup: false, held: false,
          hint: `You just reached level ${bot.level}. Announce it naturally in one short MMO-style line.`,
        });
      });
      return;
    }
    if (event.kind === "player.chat") {
      // Only the real General channel; private/party/guild text never enters this context.
      if (!cfg.enabled || event.channel !== "general" || event.player.is_bot) return;
      humanLine(ctx, event);
      return;
    }
    if (cfg.enabled || cfg.dings) warmMappedSouls(ctx);
    if (!cfg.enabled) return;
    if (!luaTimerDue(ctx, "public-chat-timer", PUBLIC_CHAT_FIRST_TICK_MS, PUBLIC_CHAT_TICK_MS)) return;
    ctx.background("public-chat-tick", (bg) => publicChatTick(bg));
  },
};
