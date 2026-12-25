// Short-lived chat audience evidence, never a global transcript (port of
// lua/scripts/01_chat_runtime.lua). No whispers enter this buffer. Every stored
// actor is a {guid, name, generation} reference, resolved afresh against the
// latest engine view after each asynchronous hop: a logout or relogin (a new
// login generation) invalidates the reference, its offers and its attention.
//
// The engine owns the live checks that need native state (channel membership,
// mute, ignore lists, selection); callers pass them in as predicates read from
// chat readers (chat_audience, chat_authority) or engine action results.

import type { PlayerRef } from "./protocol.ts";
import type { AdapterContext, Controller } from "./runtime.ts";
import { sessionOf } from "./v2.ts";
import { distance, worldView } from "./world-state.ts";

/** Same bounds as the 3.3.5 runtime: a 3,000-body realm plus human headroom. */
export const MAX_PLAYERS = 3200;
export const SCAN_WINDOW = 1200;
export const MAX_HISTORY = 64;
export const TTL_MS = 180_000;
export const MAX_OFFERS = 400;
const MAX_ATTENTION_S = 600;

export interface ActorRef {
  guid: number;
  name: string;
  generation: number;
}

export interface ChatEntry {
  speaker: ActorRef;
  text: string;
  scope: string;
  at: number;
  audience: Map<number, ActorRef>;
  synthetic: boolean;
  depth: number;
  audit_safe?: boolean;
  delivery_id?: string;
  root_delivery_id?: string;
  root_speaker?: ActorRef;
  return_used?: boolean;
}

interface GroupEntry {
  speaker: ActorRef;
  text: string;
  key: string;
  channel: string;
  at: number;
  audience: Map<number, ActorRef>;
  synthetic: boolean;
}

interface Offer {
  actor: ActorRef;
  expires: number;
  audience: Map<number, ActorRef>;
  channel: string;
}

interface RuntimeState {
  history: ChatEntry[];
  groupHistory: GroupEntry[];
  offers: Map<number, Offer>;
  attention: Map<number, number>;
}

function state(ctx: AdapterContext): RuntimeState {
  return ctx.state("chat-runtime", () => ({ history: [], groupHistory: [], offers: new Map(), attention: new Map() }));
}

/** `team:map:instance:phase:zone`, the engines' chat scope. */
export function scopeOf(p: PlayerRef): string {
  return [p.team ?? 0, p.map, p.instance ?? 0, p.phase ?? 0, p.zone].join(":");
}

/** The engine's current view of a body (latest snapshot or session), or null when offline. */
export function currentPlayer(ctx: AdapterContext, guid: number): PlayerRef | null {
  const world = worldView(ctx).current;
  const seen = world.bots.find((b) => b.guid === guid) ?? world.humans.find((h) => h.guid === guid);
  const session = sessionOf(ctx, guid);
  if (session && session.observed_ms >= world.at) {
    if (!session.online) return null;
    if (!seen || (seen.generation ?? 0) < session.generation) return session.player;
  }
  return seen ?? null;
}

export function capture(p: PlayerRef): ActorRef {
  return { guid: p.guid, name: p.name, generation: p.generation ?? 0 };
}

/** The live body for a reference, or null after logout, relogin or invalidation. */
export function resolve(ctx: AdapterContext, ref: ActorRef | undefined | null): PlayerRef | null {
  if (!ref) return null;
  const p = currentPlayer(ctx, ref.guid);
  return p && (p.generation ?? 0) === ref.generation ? p : null;
}

export function near(a: PlayerRef, b: PlayerRef, range: number): boolean {
  return scopeOf(a) === scopeOf(b) && distance(a, b) <= range;
}

// ---------- attention ----------

export function attend(ctx: AdapterContext, bot: number, seconds = 120): void {
  const s = state(ctx);
  const now = ctx.now();
  for (const [id, until] of s.attention) if (until <= now) s.attention.delete(id);
  const until = now + Math.min(seconds, MAX_ATTENTION_S) * 1000;
  s.attention.set(bot, Math.max(s.attention.get(bot) ?? 0, until));
}

export function attending(ctx: AdapterContext, bot: number): boolean {
  return (state(ctx).attention.get(bot) ?? 0) > ctx.now();
}

export function releaseAttention(ctx: AdapterContext, bot: number): void {
  state(ctx).attention.delete(bot);
}

/** Logout/login: work, offers and attention made for the old login are void. */
export function invalidate(ctx: AdapterContext, guid: number): void {
  const s = state(ctx);
  s.offers.delete(guid);
  s.attention.delete(guid);
}

// ---------- public (General) history ----------

export type SharesFn = (a: number, b: number) => boolean;

/**
 * Record a public line. `listeners` are the bodies the engine reported as able
 * to hear it (the speaker is always included); at most SCAN_WINDOW are kept.
 */
export function observe(
  ctx: AdapterContext,
  speaker: PlayerRef,
  text: string,
  listeners: readonly PlayerRef[],
  synthetic: boolean,
  depth = 0,
): ChatEntry {
  const s = state(ctx);
  const ref = capture(speaker);
  const entry: ChatEntry = {
    speaker: ref,
    text: text.slice(0, 500),
    scope: scopeOf(speaker),
    at: ctx.now(),
    audience: new Map([[ref.guid, ref]]),
    synthetic,
    depth,
  };
  for (const p of listeners.slice(0, SCAN_WINDOW)) entry.audience.set(p.guid, capture(p));
  s.history.push(entry);
  while (s.history.length > MAX_HISTORY) s.history.shift();
  return entry;
}

function heard(ctx: AdapterContext, entry: ChatEntry, viewer: PlayerRef, shares: SharesFn): boolean {
  return ctx.now() - entry.at <= TTL_MS && entry.scope === scopeOf(viewer) &&
    resolve(ctx, entry.audience.get(viewer.guid)) !== null &&
    resolve(ctx, entry.speaker) !== null && shares(viewer.guid, entry.speaker.guid);
}

/** The last eight public lines `viewer` heard and can still hear the speaker of. */
export function context(ctx: AdapterContext, viewer: PlayerRef, shares: SharesFn): Array<{ speaker: string; text: string }> {
  const out: Array<{ speaker: string; text: string }> = [];
  const { history } = state(ctx);
  for (let i = history.length - 1; i >= 0 && out.length < 8; i--) {
    const e = history[i]!;
    if (heard(ctx, e, viewer, shares)) out.unshift({ speaker: e.speaker.name, text: e.text });
  }
  return out;
}

/**
 * Speakers of the public lines `viewer` heard that are still in scope, so a caller
 * can ask the engine (chat_audience) which of them still share General with it.
 */
export function heardSpeakers(ctx: AdapterContext, viewer: PlayerRef): number[] {
  const out = new Set<number>();
  for (const e of state(ctx).history) {
    if (ctx.now() - e.at <= TTL_MS && e.scope === scopeOf(viewer) &&
        resolve(ctx, e.audience.get(viewer.guid)) !== null && resolve(ctx, e.speaker) !== null) out.add(e.speaker.guid);
  }
  return [...out];
}

/** Audit provenance is stricter than hearing: any eligible human/tainted line excludes capture. */
export function auditSafe(ctx: AdapterContext, viewer: PlayerRef, shares: SharesFn): boolean {
  for (const e of state(ctx).history) {
    if (heard(ctx, e, viewer, shares) && (e.synthetic !== true || e.audit_safe !== true)) return false;
  }
  return true;
}

export function mayReply(depth: number): boolean {
  return depth < 2;
}

// ---------- party/raid/battleground history ----------

function groupKey(p: PlayerRef, channel: string, leader: number): string {
  return [channel, p.team ?? 0, p.map, p.instance ?? 0, leader].join(":");
}

/** Group context stays separate from public chat; membership is revalidated on read. */
export function observeGroup(
  ctx: AdapterContext,
  speaker: PlayerRef,
  text: string,
  members: readonly PlayerRef[],
  channel: string,
  leader: number,
  synthetic = false,
): void {
  const s = state(ctx);
  const key = groupKey(speaker, channel, leader);
  const entry: GroupEntry = { speaker: capture(speaker), text: text.slice(0, 500), key, channel, at: ctx.now(),
    audience: new Map(), synthetic };
  for (const m of members) if (groupKey(m, channel, leader) === key) entry.audience.set(m.guid, capture(m));
  s.groupHistory.push(entry);
  while (s.groupHistory.length > MAX_HISTORY) s.groupHistory.shift();
}

export function groupContext(ctx: AdapterContext, viewer: PlayerRef, channel: string, leader: number): Array<{ speaker: string; text: string }> {
  const out: Array<{ speaker: string; text: string }> = [];
  const key = groupKey(viewer, channel, leader);
  const { groupHistory } = state(ctx);
  for (let i = groupHistory.length - 1; i >= 0 && out.length < 8; i--) {
    const e = groupHistory[i]!;
    const speaker = resolve(ctx, e.speaker);
    if (ctx.now() - e.at <= TTL_MS && e.key === key && e.channel === channel &&
        resolve(ctx, e.audience.get(viewer.guid)) && speaker && groupKey(speaker, channel, leader) === key) {
      out.unshift({ speaker: e.speaker.name, text: e.text });
    }
  }
  return out;
}

// ---------- offers ----------

/** A bot offered to group; only the listeners that observed the offer may accept it. */
export function offer(ctx: AdapterContext, bot: PlayerRef, listeners: readonly PlayerRef[], channel: "general" | "whisper", shares?: SharesFn): void {
  const s = state(ctx);
  const now = ctx.now();
  let count = 0;
  for (const [guid, o] of s.offers) {
    if (o.expires < now) s.offers.delete(guid);
    else count += 1;
  }
  if (count >= MAX_OFFERS && !s.offers.has(bot.guid)) return;
  const o: Offer = { actor: capture(bot), expires: now + TTL_MS, audience: new Map(), channel };
  for (const p of listeners.slice(0, SCAN_WINDOW)) {
    if (channel === "whisper" || !shares || shares(bot.guid, p.guid)) o.audience.set(p.guid, capture(p));
  }
  s.offers.set(bot.guid, o);
}

const ACCEPTANCES = new Set(["im down", "i am down", "yes", "yeah", "yep", "sure", "lets go", "count me in"]);

/** Whether a line is one of the short consents `accept` understands (callers read live state only then). */
export function isAcceptance(message: string): boolean {
  return ACCEPTANCES.has(message.toLowerCase().replace(/[!-/:-@[-`{-~]/g, "").trim());
}

export interface AcceptState {
  human_in_group: boolean;
  bot_in_group: boolean;
  /** shares(human, bot) on General; only consulted for General offers. */
  shares?: boolean;
}

/**
 * A short consent ("yes", "im down") to an offer this human observed becomes the
 * "invite me" group request, once. Returns null when it is not an acceptance.
 */
export function accept(ctx: AdapterContext, human: PlayerRef, bot: PlayerRef, message: string, live: AcceptState): "invite me" | null {
  if (!isAcceptance(message)) return null;
  const s = state(ctx);
  const o = s.offers.get(bot.guid);
  if (!o || o.expires < ctx.now() || !resolve(ctx, o.actor) || !resolve(ctx, o.audience.get(human.guid))) return null;
  if (live.bot_in_group || live.human_in_group || Math.abs(bot.level - human.level) > 5 || !near(bot, human, 120)) return null;
  if (o.channel === "general" && live.shares !== true) return null;
  s.offers.delete(bot.guid);
  return "invite me";
}

/** Always-on plumbing: a login or logout voids offers and attention of the old login. */
export const chatRuntimeController: Controller<"player.login" | "player.logout"> = {
  name: "chat-runtime",
  kinds: ["player.login", "player.logout"],
  handle(ctx, event) {
    invalidate(ctx, event.player.guid);
  },
};
