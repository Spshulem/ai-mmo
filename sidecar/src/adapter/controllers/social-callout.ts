// Bounded, cohort-scoped social greetings and leader coordination proposals during
// sustained continuous-soul execution (port of
// lua/scripts/09_continuous_social_callout.lua, 3.3.5 LIVE). Every candidate still
// needs an independent soul authority decision, a one-shot claim, and the engine's
// witnessed directed-chat checks.
//
// Every 15 s at most one callout starts, in this order:
//   wsg_attack  a cohort bot in Warsong Gulch proposes "attack my target" to its leader
//   whisper     one idle cohort bot greets another through soul authority (whisper)
//   say         one still cohort bot greets another 15-22 yd away first, then < 15 yd (say)
//   follow      a cohort bot 12-45 yd from its party leader proposes "follow me"
// Lifetime caps per process: 1 delivered whisper / 24 attempts, 1 delivered say /
// 24 attempts, 24 attack and 8 follow proposals; cooldowns as on 3.3.5.
//
// Gates: AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED=1, AI_MMO_SOUL_DUNGEON_MOTOR_ENABLED=1,
// and a valid fixed cohort (AI_MMO_SOUL_AUTONOMOUS_DUEL_GUIDS with exactly
// AI_MMO_FIXED_COHORT_SIZE ids, default 100); the engine has said hello (boot id).
//
// Pluggable pieces owned by other families:
//   freshSnapshot  F6 continuous quest execution's has_fresh_snapshot. Absent: permissive,
//                  as on 3.3.5 when that module is not loaded.
//   coordination   F4 playerbot_coordination.propose_to_bot (+ group leader and the
//                  coordination_context read). Absent: wsg_attack and follow never start.
// HTTP_INFLIGHT >= 6 (3.3.5's realm-wide HTTP worker count) becomes this controller's
// outstanding soul authority calls >= 6.

import { attend, near } from "../chat-runtime.ts";
import { acked, generationOf } from "../chat-observe.ts";
import type { BotState, PlayerRef } from "../protocol.ts";
import type { AdapterContext, Controller } from "../runtime.ts";
import { authorityEnabled, handleAuthority, type AuthorityRequest } from "../soul-authority.ts";
import { currentBoot, observe } from "../v2.ts";
import { distance, worldView } from "../world-state.ts";

export const CALLOUT_TICK_MS = 15_000;
export const WHISPER_LINE = "hey there, hope your travels are going well out here.";
export const SAY_LINE = "good to see a friendly face out here, safe travels.";
const MAX_PLAYERS = 3200;
const MAX_CANDIDATES = 100;
const MAX_INFLIGHT = 6;
const CONTEXT_BATCH = 16;
const WARSONG_GULCH = 489;

export interface CalloutCoordination {
  /** group_leader(bot:GetGroup()): the in-world leader of the bot's group and whether it is alive. */
  leaderOf(ctx: AdapterContext, bot: BotState): Promise<{ leader: PlayerRef; alive: boolean } | null>;
  /** ReadSoulCoordinationContext(bot, leader, command): true when scoped with a snapshot and observation time. */
  readContext(ctx: AdapterContext, bot: BotState, leader: PlayerRef, command: string): Promise<boolean>;
  /** playerbot_coordination.propose_to_bot(bot, leader, channel, message). */
  proposeToBot(ctx: AdapterContext, bot: BotState, leader: PlayerRef, channel: "battleground" | "party", message: string): Promise<boolean>;
  /** soul_pvp.active[guid].entered: the bot is inside its PvP job. */
  inPvpJob?(ctx: AdapterContext, guid: number): boolean;
}

export interface CalloutHooks {
  freshSnapshot: ((ctx: AdapterContext, receiver: PlayerRef, nowS: number) => boolean) | null;
  coordination: CalloutCoordination | null;
  authority: (ctx: AdapterContext, req: AuthorityRequest) => Promise<boolean>;
}

const DEFAULT_HOOKS: CalloutHooks = { freshSnapshot: null, coordination: null, authority: handleAuthority };
let hooks: CalloutHooks = { ...DEFAULT_HOOKS };

/** Install family hooks (F4 coordination, F6 freshness) or, in tests, an authority stub. */
export function setCalloutHooks(next: Partial<CalloutHooks>): void {
  hooks = { ...hooks, ...next };
}

export function resetCalloutHooks(): void {
  hooks = { ...DEFAULT_HOOKS };
}

// ---------- cohort + gates ----------

/** AI_MMO_FIXED_COHORT_SIZE: 1..100 digits only, default 100; anything else disables the cohort. */
export function fixedCohortSize(raw: string | undefined): number | null {
  const value = raw ?? "100";
  if (!/^\d+$/.test(value)) return null;
  const n = Number(value);
  return n >= 1 && n <= 100 ? n : null;
}

/** AI_MMO_SOUL_AUTONOMOUS_DUEL_GUIDS: unique comma-separated ids, exactly the fixed size, else empty. */
export function parseCohort(raw: string | undefined, size: number | null): Set<number> {
  const text = raw ?? "";
  if (text === "" || size === null) return new Set();
  const parsed = new Set<number>();
  for (const term of text.split(",")) {
    if (!/^\d+$/.test(term)) return new Set();
    const id = Number(term);
    if (id < 1 || id > 4294967295 || parsed.has(id)) return new Set();
    parsed.add(id);
  }
  return parsed.size === size ? parsed : new Set();
}

function cohort(env: Record<string, string | undefined> = process.env): Set<number> {
  return parseCohort(env.AI_MMO_SOUL_AUTONOMOUS_DUEL_GUIDS, fixedCohortSize(env.AI_MMO_FIXED_COHORT_SIZE));
}

export function calloutEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED === "1" &&
    env.AI_MMO_SOUL_DUNGEON_MOTOR_ENABLED === "1" && cohort(env).size > 0;
}

// ---------- state ----------

export interface CalloutState {
  whispersDelivered: number;
  whisperAttempts: number;
  nextWhisperAt: number;
  whisperPairTried: Set<string>;
  saysDelivered: number;
  sayAttempts: number;
  nextSayAt: number;
  sayPairTried: Set<string>;
  attacksProposed: number;
  attackCooldown: Map<number, number>;
  followsProposed: number;
  nextFollowAt: number;
  followCooldown: Map<number, number>;
  sequence: number;
  /** Outstanding soul authority calls (the HTTP_INFLIGHT substitute). */
  inflight: number;
  ticking: boolean;
  nextTick: number;
}

export function calloutState(ctx: AdapterContext): CalloutState {
  return ctx.state("social-callout", () => ({
    whispersDelivered: 0, whisperAttempts: 0, nextWhisperAt: 0, whisperPairTried: new Set(),
    saysDelivered: 0, sayAttempts: 0, nextSayAt: 0, sayPairTried: new Set(),
    attacksProposed: 0, attackCooldown: new Map(), followsProposed: 0, nextFollowAt: 0, followCooldown: new Map(),
    sequence: 0, inflight: 0, ticking: false, nextTick: 0,
  }));
}

function alive(b: BotState): boolean {
  return b.alive ?? b.hp_pct > 0;
}

function idleCohortBot(b: BotState, members: Set<number>): boolean {
  return members.has(b.guid) && alive(b) && !b.in_combat && b.in_battleground !== true;
}

function hex(n: number, width: number): string {
  return Math.floor(n).toString(16).padStart(width, "0");
}

/** `%08x-%04x-400N-8000-%012x` (now mod 2^32, sequence mod 2^16, receiver guid). */
export function calloutDecisionId(nowS: number, sequence: number, receiver: number, variant: "4002" | "4003"): string {
  return `${hex(nowS % 0x100000000, 8)}-${hex(sequence % 0x10000, 4)}-${variant}-8000-${hex(receiver, 12)}`;
}

function fresh(ctx: AdapterContext, receiver: PlayerRef, nowS: number): boolean {
  return hooks.freshSnapshot ? hooks.freshSnapshot(ctx, receiver, nowS) : true;
}

/** ReadSoulDirectedChatContext(sender, channel) on the receiver: a ready context with a snapshot. */
async function readyContext(ctx: AdapterContext, receiver: PlayerRef, sender: PlayerRef, channel: "say" | "whisper"): Promise<boolean> {
  try {
    const data = await observe(ctx, receiver.guid, generationOf(ctx, receiver), ["chat_context"], { peer: sender.guid, channel });
    const c = data.chat_context;
    return !!c && c.ready === true && typeof c.snapshot === "string";
  } catch {
    return false;
  }
}

async function startAuthority(ctx: AdapterContext, st: CalloutState, req: AuthorityRequest): Promise<boolean> {
  st.inflight += 1;
  try {
    return (await hooks.authority(ctx, req)) === true;
  } catch (err) {
    console.error("[adapter] social callout authority failed:", err);
    return false;
  } finally {
    st.inflight -= 1;
  }
}

// ---------- callouts ----------

async function tryWsgAttack(ctx: AdapterContext, st: CalloutState, bots: BotState[], members: Set<number>, nowS: number): Promise<boolean> {
  const coord = hooks.coordination;
  if (!coord || st.attacksProposed >= 24) return false;
  for (const pass of [1, 2]) {
    for (const bot of bots) {
      try {
        if (!members.has(bot.guid)) continue;
        const inPvpJob = coord.inPvpJob?.(ctx, bot.guid) === true;
        if ((pass === 1 && !inPvpJob) || (pass === 2 && inPvpJob)) continue;
        if ((st.attackCooldown.get(bot.guid) ?? 0) > nowS || !alive(bot) || bot.in_battleground !== true ||
            bot.map !== WARSONG_GULCH) continue;
        const found = await coord.leaderOf(ctx, bot);
        if (!found) continue;
        const { leader } = found;
        if (leader.guid === bot.guid || !found.alive || leader.map !== WARSONG_GULCH ||
            (leader.instance ?? 0) !== (bot.instance ?? 0)) continue;
        if (!(await coord.readContext(ctx, bot, leader, "do attack my target"))) continue;
        if (!(await coord.proposeToBot(ctx, bot, leader, "battleground", "attack my target"))) continue;
        st.attackCooldown.set(bot.guid, nowS + 90);
        st.attacksProposed += 1;
        return true;
      } catch {
        continue;
      }
    }
  }
  return false;
}

interface Pair {
  sender: BotState;
  receiver: BotState;
  key: string;
}

function eligiblePair(ctx: AdapterContext, sender: BotState, receiver: BotState, tried: Set<string>, nowS: number): Pair | null {
  const key = `${sender.guid}:${receiver.guid}`;
  if (tried.has(key) || !fresh(ctx, receiver, nowS)) return null;
  if ((sender.team ?? 0) !== (receiver.team ?? 0) || !authorityEnabled(receiver.guid)) return null;
  return { sender, receiver, key };
}

async function claim(
  ctx: AdapterContext,
  st: CalloutState,
  pair: Pair,
  nowS: number,
  channel: "whisper" | "say",
): Promise<boolean> {
  const whisper = channel === "whisper";
  (whisper ? st.whisperPairTried : st.sayPairTried).add(pair.key);
  st.sequence += 1;
  if (whisper) {
    st.whisperAttempts += 1;
    st.nextWhisperAt = nowS + 180;
  } else {
    st.sayAttempts += 1;
    st.nextSayAt = nowS + 120;
  }
  const id = calloutDecisionId(nowS, st.sequence, pair.receiver.guid, whisper ? "4002" : "4003");
  attend(ctx, pair.sender.guid, 45);
  attend(ctx, pair.receiver.guid, 120);
  return startAuthority(ctx, st, {
    player: pair.sender,
    bot: pair.receiver,
    message: whisper ? WHISPER_LINE : SAY_LINE,
    channel,
    decision_id: id,
    witnessed_only: true,
    on_delivery(outcome) {
      if (outcome.delivered && outcome.witness && typeof outcome.witness === "object") {
        if (whisper) st.whispersDelivered += 1;
        else st.saysDelivered += 1;
      }
    },
  });
}

async function tryWhisper(ctx: AdapterContext, st: CalloutState, bots: BotState[], members: Set<number>, nowS: number): Promise<boolean> {
  if (st.whispersDelivered >= 1 || st.whisperAttempts >= 24 || nowS < st.nextWhisperAt) return false;
  const candidates = bots.filter((b) => idleCohortBot(b, members)).slice(0, MAX_CANDIDATES);
  const pairs: Pair[] = [];
  for (const sender of candidates) {
    for (const receiver of candidates) {
      if (sender === receiver) continue;
      const pair = eligiblePair(ctx, sender, receiver, st.whisperPairTried, nowS);
      if (pair) pairs.push(pair);
    }
  }
  // Read contexts a batch at a time (readers are side-effect free); claim in loop order.
  for (let i = 0; i < pairs.length; i += CONTEXT_BATCH) {
    const batch = pairs.slice(i, i + CONTEXT_BATCH);
    const ready = await Promise.all(batch.map((p) => readyContext(ctx, p.receiver, p.sender, "whisper")));
    for (let k = 0; k < batch.length; k++) {
      const pair = batch[k]!;
      if (!ready[k] || st.whisperPairTried.has(pair.key)) continue;
      if (await claim(ctx, st, pair, nowS, "whisper")) return true;
    }
  }
  return false;
}

async function trySay(ctx: AdapterContext, st: CalloutState, bots: BotState[], members: Set<number>, nowS: number): Promise<boolean> {
  if (st.saysDelivered >= 1 || st.sayAttempts >= 24 || nowS < st.nextSayAt) return false;
  // Still bodies only, so the snapshot's positions are the live ones.
  const candidates = bots.filter((b) => idleCohortBot(b, members) && !b.moving).slice(0, MAX_CANDIDATES);
  for (const pass of [1, 2]) {
    for (const sender of candidates) {
      for (const receiver of candidates) {
        if (sender === receiver) continue;
        try {
          const pair = eligiblePair(ctx, sender, receiver, st.sayPairTried, nowS);
          if (!pair || !near(sender, receiver, 22)) continue;
          if (pass === 1 && near(sender, receiver, 15)) continue;
          const selected = await acked(ctx, { kind: "bot.select_peer", bot: sender.guid, peer: receiver.guid });
          if (selected?.ok !== true) continue;
          if (!(await readyContext(ctx, receiver, sender, "say"))) continue;
          if (await claim(ctx, st, pair, nowS, "say")) return true;
        } catch {
          continue;
        }
      }
    }
  }
  return false;
}

async function tryFollow(ctx: AdapterContext, st: CalloutState, bots: BotState[], members: Set<number>, nowS: number): Promise<boolean> {
  const coord = hooks.coordination;
  if (!coord || st.followsProposed >= 8 || nowS < st.nextFollowAt) return false;
  for (const bot of bots) {
    try {
      if (!members.has(bot.guid) || (st.followCooldown.get(bot.guid) ?? 0) > nowS || !alive(bot) ||
          bot.in_combat || bot.in_battleground === true) continue;
      const found = await coord.leaderOf(ctx, bot);
      if (!found) continue;
      const { leader } = found;
      if (leader.guid === bot.guid || !found.alive || leader.map !== bot.map ||
          (leader.instance ?? 0) !== (bot.instance ?? 0)) continue;
      const d = distance(bot, leader);
      if (!Number.isFinite(d) || d < 12 || d > 45) continue;
      if (!(await coord.readContext(ctx, bot, leader, "do follow"))) continue;
      if (!(await coord.proposeToBot(ctx, bot, leader, "party", "follow me"))) continue;
      st.followCooldown.set(bot.guid, nowS + 600);
      st.nextFollowAt = nowS + 180;
      st.followsProposed += 1;
      return true;
    } catch {
      continue;
    }
  }
  return false;
}

export type CalloutKind = "wsg_attack" | "whisper" | "say" | "follow";

/** 09_continuous_social_callout.lua S.tick: start at most one callout. */
export async function calloutTick(ctx: AdapterContext): Promise<CalloutKind | null> {
  const st = calloutState(ctx);
  if (!calloutEnabled() || st.inflight >= MAX_INFLIGHT) return null;
  if (!currentBoot(ctx)) return null;
  const members = cohort();
  const bots = worldView(ctx).current.bots.slice(0, MAX_PLAYERS);
  const nowS = Math.floor(ctx.now() / 1000);
  if (await tryWsgAttack(ctx, st, bots, members, nowS)) return "wsg_attack";
  if (await tryWhisper(ctx, st, bots, members, nowS)) return "whisper";
  if (await trySay(ctx, st, bots, members, nowS)) return "say";
  if (await tryFollow(ctx, st, bots, members, nowS)) return "follow";
  return null;
}

export const socialCalloutController: Controller<"world.snapshot"> = {
  name: "social-callout",
  feature: "social_callout",
  kinds: ["world.snapshot"],
  handle(ctx) {
    if (process.env.AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED !== "1") return;
    const st = calloutState(ctx);
    const now = ctx.now();
    if (now < st.nextTick || st.ticking) return;
    st.nextTick = now + CALLOUT_TICK_MS;
    st.ticking = true;
    ctx.background("social-callout", async (bg) => {
      try {
        await calloutTick(bg);
      } finally {
        st.ticking = false;
      }
    });
  },
};
