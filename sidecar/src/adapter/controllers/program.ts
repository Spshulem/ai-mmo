// Soul behavior programs for mapped bots: the model compiles a program, and the
// engine runs it with no model in the loop until a trigger recompiles it.
//
// - Login: apply the stored program (or compile one) after a per-bot stagger;
//   retry every minute until applied; recompile daily.
// - Every fifth level and every third death: recompile.
// - A bot that has not moved for 5 minutes while idle gets its program
//   reapplied, backing off from 30 minutes up to 4 hours.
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

export const RETRY_MS = 60_000;
export const DAILY_MS = 24 * 60 * 60_000;
const LOGIN_BASE_DELAY_MS = 5_000;
const VERIFY_ATTEMPTS = 5;
const VERIFY_BASE_DELAY_MS = 1_000;
const VERIFY_MAX_DELAY_MS = 8_000;
const STALLED_MS = 5 * 60_000;
const RECOVERY_BASE_COOLDOWN_MS = 30 * 60_000;
const RECOVERY_MAX_COOLDOWN_MS = 4 * 60 * 60_000;
const MAX_APPLIES_PER_TICK = 8;

interface ProgramResponse {
  status?: string;
  objective_kind?: string;
  compiled_at?: string;
  strategy_plan?: { non_combat_command?: string; combat_command?: string };
  v2_plan?: { personality?: Record<string, number>; stance_order?: string | null };
}

interface BotProgram {
  soulId: number;
  level: number;
  dueAt: number;
  compileTrigger: string | null;
  busy: boolean;
  appliedVersion: string | null;
  nextDaily: number;
  deaths: number;
  intentionalRest: boolean;
  idle: { map: number; x: number; y: number; movedAt: number; nextRecovery: number; cooldown: number } | null;
}

function programs(ctx: AdapterContext): Map<number, BotProgram> {
  return ctx.state("programs", () => new Map<number, BotProgram>());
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

async function applyAcore(ctx: AdapterContext, bot: number, plan: ProgramResponse): Promise<boolean> {
  const commands = [
    ...splitStrategyCommands(plan.strategy_plan?.non_combat_command),
    ...splitStrategyCommands(plan.strategy_plan?.combat_command),
  ];
  const initial = await strategyState(bot);
  const pending = initial ? commands.filter((c) => !commandAcknowledged(c, initial.nc, initial.co)) : commands;
  for (const command of pending) {
    let acknowledged = false;
    for (let attempt = 1; attempt <= VERIFY_ATTEMPTS && !acknowledged; attempt++) {
      ctx.emit({ kind: "bot.strategy", bot, acore_commands: [command] });
      await ctx.sleep(Math.min(VERIFY_BASE_DELAY_MS * 2 ** (attempt - 1), VERIFY_MAX_DELAY_MS));
      const state = await strategyState(bot);
      acknowledged = state != null && commandAcknowledged(command, state.nc, state.co);
    }
    if (!acknowledged) {
      console.warn(`[adapter] soul program not verified for bot ${bot}; missing ${command}`);
      return false;
    }
  }
  return true;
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

async function applyForever(ctx: AdapterContext, bot: number, plan: ProgramResponse): Promise<boolean> {
  const p = clampPersonality(plan.v2_plan?.personality);
  const { schemas } = resolveCoreDialect();
  const keys = Object.keys(PERSONALITY_LIMITS);
  await pool().execute(
    `INSERT INTO ${schemas.characters}.playerbot_v2_personality (character_guid_low, ${keys.join(", ")})
     VALUES (?, ${keys.map(() => "?").join(", ")})
     ON DUPLICATE KEY UPDATE ${keys.map((k) => `${k}=VALUES(${k})`).join(", ")}`,
    [bot, ...keys.map((k) => p[k])],
  );
  if (plan.v2_plan?.stance_order) {
    ctx.emit({ kind: "bot.strategy", bot, stance_order: plan.v2_plan.stance_order });
  }
  return true;
}

async function fetchPlan(soulId: number, bot: number, level: number, trigger: string | null): Promise<ProgramResponse | null> {
  if (!trigger) {
    const current = await callRoute<ProgramResponse>(featureRoutes.soulProgram, "/current", {
      soul_id: soulId, character_guid: bot, recent_events: [],
    });
    if (current.status === 200 && current.json?.status !== "missing") return current.json;
    if (current.status !== 200 && current.status !== 404) return null;
    trigger = "daily";
  }
  const compiled = await callRoute<ProgramResponse>(featureRoutes.soulProgram, "/", {
    soul_id: soulId, character_guid: bot, level: Math.min(80, Math.max(1, level)), recent_events: [], trigger,
  });
  return compiled.status === 200 ? compiled.json : null;
}

function run(ctx: AdapterContext, bot: number, entry: BotProgram): void {
  entry.busy = true;
  const trigger = entry.compileTrigger;
  entry.compileTrigger = null;
  ctx.background("soul-program", async (bg) => {
    try {
      const plan = await fetchPlan(entry.soulId, bot, entry.level, trigger);
      if (!plan) {
        entry.dueAt = bg.now() + RETRY_MS;
        return;
      }
      entry.intentionalRest = plan.objective_kind === "rest_recover";
      const version = plan.compiled_at ?? `compiled-${bg.now()}`;
      if (!trigger && version === entry.appliedVersion) {
        entry.dueAt = Number.POSITIVE_INFINITY;
        return;
      }
      const ok = bg.core === "forever" ? await applyForever(bg, bot, plan) : await applyAcore(bg, bot, plan);
      if (ok) {
        entry.appliedVersion = version;
        entry.dueAt = Number.POSITIVE_INFINITY;
      } else {
        entry.dueAt = bg.now() + RETRY_MS;
      }
    } finally {
      entry.busy = false;
    }
  });
}

function schedule(ctx: AdapterContext, bot: PlayerRef, entry: BotProgram, trigger: string | null, delayMs: number): void {
  entry.level = bot.level;
  if (trigger) entry.compileTrigger = trigger;
  entry.dueAt = Math.min(entry.dueAt, ctx.now() + delayMs);
}

async function entryFor(ctx: AdapterContext, bot: PlayerRef): Promise<BotProgram | null> {
  const all = programs(ctx);
  const existing = all.get(bot.guid);
  if (existing) return existing;
  const soulId = await soulForBot(ctx, bot.guid);
  if (!soulId) return null;
  const entry: BotProgram = {
    soulId, level: bot.level, dueAt: Number.POSITIVE_INFINITY, compileTrigger: null, busy: false,
    appliedVersion: null, nextDaily: ctx.now() + DAILY_MS, deaths: 0, intentionalRest: false, idle: null,
  };
  all.set(bot.guid, entry);
  return entry;
}

/** Idle-stall bookkeeping from one snapshot sample; returns true when recovery is due. */
export function idleStalled(entry: BotProgram, bot: BotState, now: number): boolean {
  const prior = entry.idle;
  const busy = bot.in_combat || bot.moving || bot.hp_pct <= 0;
  const moved = !prior || prior.map !== bot.map || (bot.x - prior.x) ** 2 + (bot.y - prior.y) ** 2 >= 1;
  entry.idle = {
    map: bot.map, x: bot.x, y: bot.y,
    movedAt: moved || busy ? now : prior!.movedAt,
    nextRecovery: prior?.nextRecovery ?? 0,
    cooldown: prior?.cooldown ?? RECOVERY_BASE_COOLDOWN_MS,
  };
  const idle = entry.idle;
  if (entry.intentionalRest || now - idle.movedAt < STALLED_MS || now < idle.nextRecovery) return false;
  idle.nextRecovery = now + idle.cooldown;
  idle.cooldown = Math.min(idle.cooldown * 2, RECOVERY_MAX_COOLDOWN_MS);
  idle.movedAt = now;
  return true;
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
      const entry = await entryFor(ctx, bot);
      if (!entry) return;
      if (event.kind === "player.login") {
        entry.appliedVersion = null;
        schedule(ctx, bot, entry, null, LOGIN_BASE_DELAY_MS + (bot.guid % 30) * 2_000);
      } else if (event.kind === "player.level") {
        if (bot.level > event.old_level && bot.level % 5 === 0) schedule(ctx, bot, entry, "leveled_5", 1_000);
      } else {
        entry.deaths += 1;
        if (entry.deaths >= 3) {
          entry.deaths = 0;
          schedule(ctx, bot, entry, "died_3x", 2_000);
        }
      }
      return;
    }

    const now = ctx.now();
    let started = 0;
    for (const bot of worldView(ctx).current.bots) {
      const entry = all.get(bot.guid);
      if (!entry) continue;
      if (entry.appliedVersion && now >= entry.nextDaily) {
        entry.nextDaily = now + DAILY_MS;
        schedule(ctx, bot, entry, "daily", 0);
      }
      if (entry.appliedVersion && idleStalled(entry, bot, now)) {
        entry.appliedVersion = null;
        schedule(ctx, bot, entry, null, 0);
      }
      if (!entry.busy && now >= entry.dueAt && started < MAX_APPLIES_PER_TICK) {
        started += 1;
        run(ctx, bot.guid, entry);
      }
    }
  },
};
