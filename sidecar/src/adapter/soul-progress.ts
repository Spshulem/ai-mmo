// Measured leveling progress for soul bots (lua/scripts/07_soul_progress.lua):
// acknowledged leveling goals, XP / level / quest-reward milestones, and the
// 15-minute stall detector that asks for a replan through the program
// controller (trigger progress_stalled). Movement and generated dialogue never
// count as progress. The engine supplies the facts: player.quest_complete (the
// reward), player.level, and xp / combat / group / queue / instance state on
// every world.snapshot bot.
//
// The bounded FIFO admission is kept as on 3.3.5: fair oldest-first, at most two
// outstanding replans, 30 s apart, and an hourly limit of max(6, ceil(tracked/8))
// capped at 120. The sidecar's daily model ledger remains the spending authority.

import { resolveCoreDialect } from "../core-dialect.ts";
import { soulForBot } from "./bot-souls.ts";
import { attending as chatAttending } from "./chat-runtime.ts";
import { setActivityDescriber } from "./soul-activity.ts";
import { enqueueLifeEvent } from "./life-events.ts";
import type { BotState, EventOf } from "./protocol.ts";
import type { AdapterContext, Controller } from "./runtime.ts";

const STALL_S = 15 * 60;
const QUEUE_FRESH_S = 180;   // native samplers run every 65-123 seconds
const MAX_WAITING = 4096;    // AI_MMO.chat_runtime.MAX_PLAYERS

export interface ProgressSnapshot {
  level: number;
  xp: number;
  alive: boolean;
  combat: boolean;
  grouped: boolean;
  queued: boolean;
  inInstance: boolean;
  rewards: number;
}

export interface ProgressTask {
  kind: string | null;
  tracked: boolean;
  target: number | null;
  base: ProgressSnapshot;
  last: ProgressSnapshot;
  lastProgress: number;
  state: "active" | "untracked" | "completed" | "stalled" | "replan_pending" | "replan_failed";
  attempts: number;
  nextRecovery: number;
  pendingAt?: number;
}

interface Waiting {
  id: number;
  task: ProgressTask;
  at: number;
  seen: number;
}

interface ProgressState {
  tasks: Map<number, ProgressTask>;
  rewards: Map<number, number>;
  seenQuests: Map<number, number[]>;
  waiting: Map<number, Waiting>;
  queue: Waiting[];
  nextReplan: number;
  window: number;
  replans: number;
  bots: Map<number, BotState>;
}

function progress(ctx: AdapterContext): ProgressState {
  return ctx.state<ProgressState>("soul-progress", () => ({
    tasks: new Map(), rewards: new Map(), seenQuests: new Map(), waiting: new Map(), queue: [],
    nextReplan: 0, window: 0, replans: 0, bots: new Map(),
  }));
}

/** Directed attention (07_soul_progress.lua: AI_MMO.chat_runtime.attending). A bot attending a human is protected. */
export const progressHooks: { attending: (ctx: AdapterContext, guid: number) => boolean } = {
  attending: chatAttending,
};

function emit(guid: number, state: string): void {
  console.log(`[adapter] soul_task state=${state} bot=${guid}`);
}

function nowS(ctx: AdapterContext): number {
  return Math.floor(ctx.now() / 1000);
}

/** The engine facts for a bot (latest world.snapshot), or null. */
export function snapshotOf(ctx: AdapterContext, guid: number, bot?: BotState): ProgressSnapshot | null {
  const s = progress(ctx);
  const b = bot ?? s.bots.get(guid);
  if (!b) return null;
  return {
    level: b.level, xp: b.xp ?? 0, alive: b.hp_pct > 0, combat: b.in_combat, grouped: b.in_group,
    queued: b.in_bg_queue ?? false, inInstance: b.in_dungeon ?? b.in_instance, rewards: s.rewards.get(guid) ?? 0,
  };
}

function progressed(s: ProgressSnapshot, prior: ProgressSnapshot): boolean {
  return s.level > prior.level || (s.level === prior.level && s.xp > prior.xp) || s.rewards > prior.rewards;
}

function isProtected(ctx: AdapterContext, guid: number, s: ProgressSnapshot): boolean {
  return !s.alive || s.combat || s.grouped || s.queued || s.inInstance || progressHooks.attending(ctx, guid);
}

export function taskOf(ctx: AdapterContext, guid: number): ProgressTask | undefined {
  return progress(ctx).tasks.get(guid);
}

/** A compiled response is only a proposal: recheck the same pending obligation against native facts. */
export function recoveryCurrent(ctx: AdapterContext, guid: number, expected: ProgressTask | undefined): boolean {
  const t = progress(ctx).tasks.get(guid);
  const s = snapshotOf(ctx, guid);
  return expected !== undefined && t === expected && t.state === "replan_pending" && s !== null &&
    !progressed(s, t.last) && !isProtected(ctx, guid, s);
}

export function acknowledge(ctx: AdapterContext, guid: number, kind: string | null | undefined, now = nowS(ctx)): void {
  const st = progress(ctx);
  const s = snapshotOf(ctx, guid);
  if (!s) return;
  const old = st.tasks.get(guid);
  st.waiting.delete(guid);
  const cap = resolveCoreDialect().maxLevel;
  const tracked = kind === "level_up" && s.level < cap;
  st.tasks.set(guid, {
    kind: kind ?? null, tracked, target: tracked ? s.level + 1 : null, base: s, last: s, lastProgress: now,
    state: tracked ? "active" : "untracked", attempts: old?.attempts ?? 0, nextRecovery: old?.nextRecovery ?? 0,
  });
  emit(guid, tracked ? "goal_verified" : "goal_untracked");
}

export function failed(ctx: AdapterContext, guid: number): void {
  const t = progress(ctx).tasks.get(guid);
  if (t && t.state === "replan_pending") {
    t.state = "replan_failed";
    emit(guid, "replan_failed");
  }
}

function queueHead(st: ProgressState, now: number): Waiting | undefined {
  while (st.queue.length > 0) {
    const e = st.queue[0]!;
    if (st.waiting.get(e.id) === e && st.tasks.get(e.id) === e.task && now - e.seen <= QUEUE_FRESH_S) return e;
    if (st.waiting.get(e.id) === e) st.waiting.delete(e.id);
    st.queue.shift();
  }
  return undefined;
}

export function progressMetrics(ctx: AdapterContext, now = nowS(ctx)) {
  const st = progress(ctx);
  let tracked = 0, pending = 0, queued = 0, oldest = 0;
  for (const t of st.tasks.values()) {
    if (t.tracked) tracked += 1;
    if (t.state === "replan_pending" && now - (t.pendingAt ?? now) < 120) pending += 1;
  }
  for (const [id, e] of st.waiting) {
    if (st.tasks.get(id) === e.task && now - e.seen <= QUEUE_FRESH_S) {
      queued += 1;
      oldest = Math.max(oldest, now - e.at);
    }
  }
  return { tracked, pending, queued, oldest_wait_seconds: oldest, hourly_limit: Math.min(120, Math.max(6, Math.ceil(tracked / 8))) };
}

function admit(ctx: AdapterContext, guid: number, t: ProgressTask, now: number): boolean {
  const st = progress(ctx);
  queueHead(st, now);
  let e = st.waiting.get(guid);
  if (!e) {
    if (st.queue.length >= MAX_WAITING) {
      st.queue = st.queue.filter((prior) => {
        const live = st.waiting.get(prior.id) === prior && st.tasks.get(prior.id) === prior.task && now - prior.seen <= QUEUE_FRESH_S;
        if (!live && st.waiting.get(prior.id) === prior) st.waiting.delete(prior.id);
        return live;
      });
      if (st.queue.length >= MAX_WAITING) return false;
    }
    e = { id: guid, task: t, at: now, seen: now };
    st.waiting.set(guid, e);
    st.queue.push(e);
  } else e.seen = now;
  if (now < st.nextReplan || queueHead(st, now) !== e) return false;
  const m = progressMetrics(ctx, now);
  if (now - st.window >= 3600) {
    st.window = now;
    st.replans = 0;
  }
  if (st.replans >= m.hourly_limit || m.pending >= 2) return false;
  st.waiting.delete(guid);
  queueHead(st, now);
  st.nextReplan = now + 30;
  st.replans += 1;
  console.log(`[adapter] recovery_admission queued=${Math.max(0, m.queued - 1)} oldest_wait_seconds=${m.oldest_wait_seconds} ` +
    `hourly_limit=${m.hourly_limit} admitted=${st.replans} pending=${m.pending + 1}`);
  return true;
}

export const STALL_REASON = "No XP, level, or quest completion progress for at least 15 minutes. Movement is not progress. " +
  "Choose a safe alternative leveling plan; do not claim it has executed.";

/** One progress sample (the program controller calls it each idle sample). Returns a replan reason when one is admitted. */
export function sample(ctx: AdapterContext, guid: number, now = nowS(ctx)): string | null {
  const st = progress(ctx);
  const t = st.tasks.get(guid);
  const s = snapshotOf(ctx, guid);
  if (!t || !s) return null;
  if (t.state === "replan_pending" && now - (t.pendingAt ?? now) >= 120) failed(ctx, guid);
  if (progressed(s, t.last)) {
    st.waiting.delete(guid);
    t.lastProgress = now;
    t.attempts = 0;
    t.nextRecovery = 0;
    t.state = t.tracked ? "active" : "untracked";
    emit(guid, "progress_observed");
  }
  t.last = s;
  const cap = resolveCoreDialect().maxLevel;
  if (t.tracked && t.target !== null && s.level >= t.target) {
    emit(guid, "level_completed");
    t.target = s.level < cap ? s.level + 1 : null;
    t.tracked = t.target !== null;
    t.state = t.tracked ? "active" : "completed";
    t.base = s;
  }
  if (!t.tracked || now - t.lastProgress < STALL_S) {
    st.waiting.delete(guid);
    return null;
  }
  if (t.state !== "stalled" && t.state !== "replan_pending" && t.state !== "replan_failed") {
    t.state = "stalled";
    emit(guid, "stalled");
  }
  // Never displace combat, groups, PvP, instances, death or directed attention.
  if (isProtected(ctx, guid, s) || t.state === "replan_pending" || now < t.nextRecovery) {
    st.waiting.delete(guid);
    return null;
  }
  if (!admit(ctx, guid, t, now)) return null;
  t.attempts += 1;
  t.nextRecovery = now + Math.min(1800 * 2 ** (t.attempts - 1), 14400);
  t.state = "replan_pending";
  t.pendingAt = now;
  emit(guid, "replan_requested");
  return STALL_REASON;
}

/** What the soul can truthfully say about its current activity (prompt hints). */
export function describe(ctx: AdapterContext, guid: number): string {
  const s = snapshotOf(ctx, guid);
  if (!s) return "I cannot read my current activity reliably.";
  if (!s.alive) return "I'm dead right now.";
  const t = progress(ctx).tasks.get(guid);
  const prefix = s.combat ? "I'm in a fight. " : s.queued ? "I'm queued for PvP. " : "";
  if (!t || !t.tracked) return `${prefix}I have no confirmed measurable goal right now.`;
  const gained = s.level === t.base.level ? Math.max(0, s.xp - t.base.xp) : 0;
  const state = t.state === "replan_pending" ? " A new plan is pending, not confirmed."
    : t.state === "replan_failed" ? " The replan failed; no new plan is confirmed."
    : t.state === "stalled" ? " No recent progress; I need another plan." : "";
  return `${prefix}My plan is level ${t.target}; I'm ${s.level} now, with ${gained} XP gained and ` +
    `${Math.max(0, s.rewards - t.base.rewards)} quest completions since this goal.${state}`;
}

/** The continuous quest hub decorates a completion with its owned lease (F6); default: none. */
export const questCompletionHooks: {
  decorate: (ctx: AdapterContext, guid: number, questId: number, payload: Record<string, unknown>, observedAt: number,
    event?: EventOf<"player.quest_complete">) => void;
} = { decorate: () => {} };

function onQuestReward(ctx: AdapterContext, event: EventOf<"player.quest_complete">): void {
  const st = progress(ctx);
  const p = event.player;
  if (!p.is_bot || event.quest_id <= 0) return;
  const seen = st.seenQuests.get(p.guid) ?? [];
  if (seen.includes(event.quest_id)) return;
  seen.push(event.quest_id);
  if (seen.length > 64) seen.shift();
  st.seenQuests.set(p.guid, seen);
  st.rewards.set(p.guid, (st.rewards.get(p.guid) ?? 0) + 1);
  console.log(`[adapter] soul_task state=quest_completed bot=${p.guid}`);
  const occurred = ctx.now();
  const actor = { guid: p.guid, generation: p.generation ?? 0, occurred_at_ms: occurred };
  const payload: Record<string, unknown> = {
    quest_id: event.quest_id, level: event.level ?? p.level, xp: event.xp ?? 0, eligible_target_ids: [], available_adapters: [],
    outcome: "completed", evidence_source: "native_quest_reward",
  };
  try {
    questCompletionHooks.decorate(ctx, p.guid, event.quest_id, payload, occurred, event);
  } catch (err) {
    console.error("[adapter] quest completion decoration failed:", err);
  }
  ctx.background("soul-progress-reward", async (bg) => {
    const soul = await soulForBot(bg, p.guid);
    if (!soul) return;
    enqueueLifeEvent(bg, actor, soul, "quest.completed",
      `quest:${event.quest_id}:completed:soul:${soul}:generation:${actor.generation}`, payload);
  });
}

export const soulProgressController: Controller<"world.snapshot" | "player.quest_complete" | "player.logout"> = {
  name: "soul-progress",
  feature: "soul_progress",
  kinds: ["world.snapshot", "player.quest_complete", "player.logout"],
  handle(ctx, event) {
    const st = progress(ctx);
    if (event.kind === "world.snapshot") {
      st.bots = new Map(event.bots.map((b) => [b.guid, b]));
      return;
    }
    if (event.kind === "player.quest_complete") {
      onQuestReward(ctx, event);
      return;
    }
    const guid = event.player.guid;
    st.tasks.delete(guid);
    st.waiting.delete(guid);
    st.rewards.delete(guid);
    st.seenQuests.delete(guid);
  },
};

// The activity line every chat family reads (playerbot_bridge.lua, 02_soul_authority.lua,
// bot_alive_chat.lua: AI_MMO.soul_progress.describe), wherever soul progress runs.
setActivityDescriber(async (ctx, bot) => describe(ctx, bot.guid), "soul_progress");
