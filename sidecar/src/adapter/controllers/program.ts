// Soul behavior programs for mapped bots: the model compiles a program, and the
// engine runs it with no model in the loop until a trigger recompiles it
// (lua/scripts/playerbot_program.lua on the live 3.3.5 line).
//
// - Login (unless AI_MMO_PLAYERBOT_PROGRAM_REAPPLY_ON_LOGIN=0): apply the stored
//   program (or compile one) after a per-bot stagger; retry every minute until
//   applied; recompile daily; sample the bot every minute.
// - Every fifth level and every third death: recompile.
// - Each minute's sample first asks soul progress (adapter/soul-progress.ts): a
//   tracked leveling goal with no XP / level / quest-reward progress for 15 min
//   recompiles with trigger progress_stalled. The compiled answer is only a
//   proposal: the same pending replan is rechecked against the native facts
//   before every strategy edit and after every verification; a verified apply
//   acknowledges the program's objective_kind, any failure marks the replan failed.
// - A bot without a tracked goal that has not moved for 5 minutes while idle gets
//   its program reapplied, backing off from 30 minutes up to 4 hours.
//
// 3.3.5 applies the plan as mod-playerbots nc/co self-whispers, one at a time,
// each verified against the persisted strategy state (1, 2, 4, 8 s backoff, five
// tries). Forever writes the PlayerbotV2 personality row and sends the stance.

import { pool } from "../../db.ts";
import { resolveCoreDialect } from "../../core-dialect.ts";
import { featureRoutes } from "../feature-routes.ts";
import type { BotState, PlayerRef } from "../protocol.ts";
import { callRoute, type AdapterContext, type Controller } from "../runtime.ts";
import { soulForBot } from "../bot-souls.ts";
import { worldView } from "../world-state.ts";
import * as progress from "../soul-progress.ts";

export const RETRY_MS = 60_000;
export const DAILY_MS = 24 * 60 * 60_000;
export const IDLE_SAMPLE_MS = 60_000;
const LOGIN_BASE_DELAY_MS = 5_000;
const VERIFY_ATTEMPTS = 5;
const VERIFY_BASE_DELAY_MS = 1_000;
const VERIFY_MAX_DELAY_MS = 8_000;
const STALLED_MS = 5 * 60_000;
const RECOVERY_BASE_COOLDOWN_MS = 30 * 60_000;
const RECOVERY_MAX_COOLDOWN_MS = 4 * 60 * 60_000;
// lua/scripts/living_world.lua: at most four program requests in flight, one per bot, and a response for an
// earlier login never applies to the body that logged in since.
const MAX_ACTIVE = 4;

export function reapplyOnLogin(source: Record<string, string | undefined> = process.env): boolean {
  return source.AI_MMO_PLAYERBOT_PROGRAM_REAPPLY_ON_LOGIN !== "0";
}

interface ProgramResponse {
  status?: string;
  objective_kind?: string;
  compiled_at?: string;
  strategy_plan?: { non_combat_command?: string; combat_command?: string };
  v2_plan?: { personality?: Record<string, number>; stance_order?: string | null };
}

type Trigger = "died_3x" | "leveled_5" | "daily" | "progress_stalled";

interface BotProgram {
  soulId: number;
  level: number;
  dueAt: number;
  /** Compile instead of applying the stored program (undefined = apply stored; null = compile without trigger). */
  compileTrigger: Trigger | null | undefined;
  recentEvent: string | null;
  recoveryTask: progress.ProgressTask | undefined;
  busy: boolean;
  appliedVersion: string | null;
  nextDaily: number;
  nextSample: number;
  monitored: boolean;
  deaths: number;
  intentionalRest: boolean;
  idle: { map: number; x: number; y: number; movedAt: number; nextRecovery: number; count: number } | null;
}

function programs(ctx: AdapterContext): Map<number, BotProgram> {
  return ctx.state("programs", () => new Map<number, BotProgram>());
}

function transport(ctx: AdapterContext): { active: number } {
  return ctx.state("program-transport", () => ({ active: 0 }));
}

/** "nc +a,-b" -> ["nc +a", "nc -b"] */
export function splitStrategyCommands(command: string | undefined): string[] {
  const m = command?.match(/^([a-z]+)\s+(.+)$/i);
  if (!m) return [];
  return m[2]!.split(",").map((c) => c.trim()).filter(Boolean).map((c) => `${m[1]} ${c}`);
}

export function commandAcknowledged(command: string, nonCombat: string, combat: string): boolean {
  const m = command.match(/^([a-z]+)\s+([+-])(.+)$/i);
  if (!m) return false;
  const state = m[1] === "nc" ? nonCombat : combat;
  const present = state.split(",").some((item) => item.trim().replace(/^\+/, "") === m[3]);
  return m[2] === "+" ? present : !present;
}

async function strategyState(characterGuid: number): Promise<{ nc: string; co: string } | null> {
  const res = await callRoute<{ non_combat_state?: string; combat_state?: string }>(
    featureRoutes.playerbot, "/strategy-state", { character_guid: characterGuid });
  if (res.status !== 200 || !res.json) return null;
  return { nc: res.json.non_combat_state ?? "", co: res.json.combat_state ?? "" };
}

/** RecoveryStillCurrent: a stall replan applies only while its exact pending obligation stands. */
function recoveryStillCurrent(ctx: AdapterContext, bot: number, task: progress.ProgressTask | undefined, entry?: BotProgram): boolean {
  // The login that asked is gone (logout drops the entry; a relog makes a new one): nothing applies.
  if (entry && programs(ctx).get(bot) !== entry) return false;
  if (!task) return true;
  if (progress.recoveryCurrent(ctx, bot, task)) return true;
  if (progress.taskOf(ctx, bot) === task) progress.failed(ctx, bot);
  console.log(`[adapter] soul_task state=replan_discarded_stale bot=${bot}`);
  return false;
}

async function applyAcore(ctx: AdapterContext, bot: number, plan: ProgramResponse, task: progress.ProgressTask | undefined,
  entry: BotProgram): Promise<"applied" | "failed" | "discarded"> {
  const commands = [
    ...splitStrategyCommands(plan.strategy_plan?.non_combat_command),
    ...splitStrategyCommands(plan.strategy_plan?.combat_command),
  ];
  if (commands.length === 0) return "failed";
  const initial = await strategyState(bot);
  const pending = initial ? commands.filter((c) => !commandAcknowledged(c, initial.nc, initial.co)) : commands;
  for (const command of pending) {
    let acknowledged = false;
    for (let attempt = 1; attempt <= VERIFY_ATTEMPTS && !acknowledged; attempt++) {
      if (!recoveryStillCurrent(ctx, bot, task, entry)) return "discarded";
      ctx.emit({ kind: "bot.strategy", bot, acore_commands: [command] });
      await ctx.sleep(Math.min(VERIFY_BASE_DELAY_MS * 2 ** (attempt - 1), VERIFY_MAX_DELAY_MS));
      const state = await strategyState(bot);
      if (!recoveryStillCurrent(ctx, bot, task, entry)) return "discarded";
      acknowledged = state != null && commandAcknowledged(command, state.nc, state.co);
    }
    if (!acknowledged) {
      console.warn(`[adapter] soul program not verified for bot ${bot}; missing ${command}`);
      return "failed";
    }
  }
  return "applied";
}

const PERSONALITY_LIMITS: Record<string, [number, number, number]> = {
  skill_tier: [0, 3, 1], verbosity: [0, 4, 0], aggression: [0, 3, 2], risk_tolerance: [0, 3, 2],
  politeness: [0, 2, 1], loyalty: [0, 2, 1], activity_pref: [0, 0x3f, 27],
  response_delay_ms: [0, 5000, 300], response_jitter_ms: [0, 2000, 100], mistake_rate: [0, 100, 2],
};

export function clampPersonality(raw: Record<string, number> | undefined): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [key, [min, max, fallback]] of Object.entries(PERSONALITY_LIMITS)) {
    const v = Number(raw?.[key]);
    out[key] = Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : fallback;
  }
  return out;
}

async function applyForever(ctx: AdapterContext, bot: number, plan: ProgramResponse, task: progress.ProgressTask | undefined,
  entry: BotProgram): Promise<"applied" | "failed" | "discarded"> {
  if (!recoveryStillCurrent(ctx, bot, task, entry)) return "discarded";
  const p = clampPersonality(plan.v2_plan?.personality);
  const { schemas } = resolveCoreDialect();
  const keys = Object.keys(PERSONALITY_LIMITS);
  await pool().execute(
    `INSERT INTO ${schemas.characters}.playerbot_v2_personality (character_guid_low, ${keys.join(", ")})
     VALUES (?, ${keys.map(() => "?").join(", ")})
     ON DUPLICATE KEY UPDATE ${keys.map((k) => `${k}=VALUES(${k})`).join(", ")}`,
    [bot, ...keys.map((k) => p[k])],
  );
  if (!recoveryStillCurrent(ctx, bot, task, entry)) return "discarded";
  if (plan.v2_plan?.stance_order) {
    ctx.emit({ kind: "bot.strategy", bot, stance_order: plan.v2_plan.stance_order });
  }
  return "applied";
}

async function compile(soulId: number, bot: number, level: number, trigger: Trigger | null, recentEvent: string | null) {
  const compiled = await callRoute<ProgramResponse>(featureRoutes.soulProgram, "/", {
    soul_id: soulId, character_guid: bot, level: Math.min(80, Math.max(1, level)),
    recent_events: recentEvent ? [recentEvent] : [], ...(trigger ? { trigger } : {}),
  });
  return compiled.status === 200 ? compiled.json : null;
}

/** ApplyStoredOrCompile: the stored program, or a fresh compile (no trigger) when none is stored. */
async function fetchPlan(entry: BotProgram, bot: number): Promise<{ plan: ProgramResponse | null; compiled: boolean }> {
  if (entry.compileTrigger === undefined) {
    const current = await callRoute<ProgramResponse>(featureRoutes.soulProgram, "/current", {
      soul_id: entry.soulId, character_guid: bot, recent_events: [],
    });
    if (current.status === 200 && current.json?.status !== "missing") return { plan: current.json, compiled: false };
    if (current.status !== 200 && current.status !== 404) return { plan: null, compiled: false };
    return { plan: await compile(entry.soulId, bot, entry.level, null, null), compiled: true };
  }
  return { plan: await compile(entry.soulId, bot, entry.level, entry.compileTrigger, entry.recentEvent), compiled: true };
}

function run(ctx: AdapterContext, bot: number, entry: BotProgram): void {
  const t = transport(ctx);
  t.active += 1;
  entry.busy = true;
  const trigger = entry.compileTrigger;
  const recentEvent = entry.recentEvent;
  const task = entry.recoveryTask;
  entry.compileTrigger = undefined;
  entry.recentEvent = null;
  entry.recoveryTask = undefined;
  entry.dueAt = Number.POSITIVE_INFINITY;
  ctx.background("soul-program", async (bg) => {
    try {
      const { plan, compiled } = await fetchPlan({ ...entry, compileTrigger: trigger, recentEvent }, bot);
      if (!recoveryStillCurrent(bg, bot, task, entry)) return;
      if (!plan) {
        if (compiled) progress.failed(bg, bot);
        entry.dueAt = bg.now() + RETRY_MS;
        return;
      }
      entry.intentionalRest = plan.objective_kind === "rest_recover";
      const version = plan.compiled_at ?? `compiled-${bg.now()}`;
      if (!compiled && version === entry.appliedVersion) return;
      const result = bg.core === "forever" ? await applyForever(bg, bot, plan, task, entry) : await applyAcore(bg, bot, plan, task, entry);
      if (programs(bg).get(bot) !== entry) return;
      if (result === "applied") {
        entry.appliedVersion = version;
        progress.acknowledge(bg, bot, plan.objective_kind);
        console.log(`[adapter] verified soul program for bot ${bot}`);
      } else {
        if (result === "failed") progress.failed(bg, bot);
        if (!task) entry.dueAt = bg.now() + RETRY_MS;
      }
    } finally {
      entry.busy = false;
      t.active = Math.max(0, t.active - 1);
    }
  });
}

/** CompileAndApply: queue a recompile. A progress_stalled compile needs the bot's pending replan. */
function scheduleCompile(ctx: AdapterContext, bot: PlayerRef, entry: BotProgram, trigger: Trigger, delayMs: number,
  recentEvent: string | null = null): boolean {
  if (entry.busy) return false;
  const task = trigger === "progress_stalled" ? progress.taskOf(ctx, bot.guid) : undefined;
  if (trigger === "progress_stalled" && !task) return false;
  entry.level = bot.level;
  entry.compileTrigger = trigger;
  entry.recentEvent = recentEvent;
  entry.recoveryTask = task;
  entry.dueAt = Math.min(entry.dueAt, ctx.now() + delayMs);
  return true;
}

/** ApplyStoredOrCompile: queue applying the stored program unless one is applied or pending. */
function scheduleApply(ctx: AdapterContext, bot: PlayerRef, entry: BotProgram, delayMs: number): void {
  if (entry.appliedVersion || entry.busy || entry.compileTrigger !== undefined) return;
  entry.level = bot.level;
  entry.dueAt = Math.min(entry.dueAt, ctx.now() + delayMs);
}

async function entryFor(ctx: AdapterContext, bot: PlayerRef): Promise<BotProgram | null> {
  const all = programs(ctx);
  const existing = all.get(bot.guid);
  if (existing) return existing;
  const soulId = await soulForBot(ctx, bot.guid);
  if (!soulId) return null;
  const entry: BotProgram = {
    soulId, level: bot.level, dueAt: Number.POSITIVE_INFINITY, compileTrigger: undefined, recentEvent: null,
    recoveryTask: undefined, busy: false, appliedVersion: null, nextDaily: Number.POSITIVE_INFINITY,
    nextSample: Number.POSITIVE_INFINITY, monitored: false, deaths: 0, intentionalRest: false, idle: null,
  };
  all.set(bot.guid, entry);
  return entry;
}

/** MonitorSoulBotIdle movement half: returns true when the 5-minute idle recovery is due. */
export function idleStalled(entry: BotProgram, bot: BotState, now: number): boolean {
  const prior = entry.idle;
  const current = { map: bot.map, x: bot.x, y: bot.y, movedAt: now, nextRecovery: 0, count: 0 };
  if (!prior) {
    entry.idle = current;
    return false;
  }
  const busy = bot.in_combat || bot.moving || bot.hp_pct <= 0;
  const moved = prior.map !== bot.map || (bot.x - prior.x) ** 2 + (bot.y - prior.y) ** 2 >= 1;
  if (moved || busy) {
    entry.idle = current;
    return false;
  }
  current.movedAt = prior.movedAt;
  current.count = prior.count;
  current.nextRecovery = prior.nextRecovery;
  entry.idle = current;
  if (entry.intentionalRest) {
    if (now - current.movedAt >= STALLED_MS) current.movedAt = now;
    return false;
  }
  if (now - current.movedAt < STALLED_MS || entry.busy || (current.nextRecovery && now < current.nextRecovery)) return false;
  current.movedAt = now;
  current.count = Math.min(current.count + 1, 8);
  current.nextRecovery = now + Math.min(RECOVERY_BASE_COOLDOWN_MS * 2 ** (current.count - 1), RECOVERY_MAX_COOLDOWN_MS);
  return true;
}

/** One minute's sample for a monitored bot (MonitorSoulBotIdle). */
function sampleBot(ctx: AdapterContext, bot: BotState, entry: BotProgram, now: number): void {
  const reason = progress.sample(ctx, bot.guid, Math.floor(now / 1000));
  if (reason) {
    if (entry.busy || !scheduleCompile(ctx, bot, entry, "progress_stalled", 0, reason)) progress.failed(ctx, bot.guid);
    return;
  }
  // Measured leveling goals use XP/reward progress, never movement.
  if (progress.taskOf(ctx, bot.guid)?.tracked) return;
  if (idleStalled(entry, bot, now)) {
    console.log(`[adapter] idle recovery: bot ${bot.guid} stalled; reapplying verified autonomous baseline`);
    entry.appliedVersion = null;
    scheduleApply(ctx, bot, entry, 0);
  }
}

export const programController: Controller<
  "player.login" | "player.logout" | "player.level" | "player.killed_by_creature" | "player.killed_by_player" | "world.snapshot"
> = {
  name: "program",
  feature: "program",
  kinds: ["player.login", "player.logout", "player.level", "player.killed_by_creature", "player.killed_by_player", "world.snapshot"],
  async handle(ctx, event) {
    const all = programs(ctx);
    if (event.kind !== "world.snapshot") {
      const bot = event.player;
      if (!bot.is_bot) return;
      if (event.kind === "player.logout") {
        all.delete(bot.guid);
        return;
      }
      if (event.kind === "player.login" && !reapplyOnLogin()) return;
      const entry = await entryFor(ctx, bot);
      if (!entry) return;
      if (event.kind === "player.login") {
        const stagger = LOGIN_BASE_DELAY_MS + (bot.guid % 30) * 2_000;
        entry.appliedVersion = null;
        entry.monitored = true;
        entry.nextDaily = ctx.now() + DAILY_MS + stagger;
        entry.nextSample = ctx.now() + IDLE_SAMPLE_MS + stagger;
        scheduleApply(ctx, bot, entry, stagger);
      } else if (event.kind === "player.level") {
        if (bot.level % 5 === 0) {
          entry.appliedVersion = null;
          scheduleCompile(ctx, bot, entry, "leveled_5", 1_000);
        }
      } else {
        entry.deaths += 1;
        if (entry.deaths >= 3) {
          entry.deaths = 0;
          entry.appliedVersion = null;
          scheduleCompile(ctx, bot, entry, "died_3x", 2_000);
        }
      }
      return;
    }

    const now = ctx.now();
    const t = transport(ctx);
    for (const bot of worldView(ctx).current.bots) {
      const entry = all.get(bot.guid);
      if (!entry) continue;
      if (entry.monitored) {
        if (now >= entry.nextDaily) {
          entry.nextDaily = now + DAILY_MS;
          scheduleCompile(ctx, bot, entry, "daily", 0);
        }
        if (now >= entry.nextSample) {
          entry.nextSample = now + IDLE_SAMPLE_MS;
          sampleBot(ctx, bot, entry, now);
        }
      }
      if (!entry.busy && now >= entry.dueAt && t.active < MAX_ACTIVE) run(ctx, bot.guid, entry);
    }
  },
};
