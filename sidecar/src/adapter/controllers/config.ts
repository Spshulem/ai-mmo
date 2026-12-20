// adapter.hello -> adapter.config: tells the engine which creatures are souls and
// how often to poll and snapshot. Neither adapter guesses soul identity locally.
//
// Forever also gets its v2 body selections from the realm's own soul mapping
// (soul_playerbot): the 5 s session heartbeat cohort, the standing soul-lease
// fence, and the native execution switches with the bodies they select. The
// 3.3.5 realm keeps its own Lua orchestration and environment, so its config
// is unchanged.

import type { RowDataPacket } from "mysql2";
import { pool } from "../../db.ts";
import { cohortMembers, lifeCohortSouls, livingWorldCohortSouls } from "../cohort.ts";
import { soulDuelConfig } from "../duel-cohort.ts";
import type { Core } from "../protocol.ts";
import type { Controller } from "../runtime.ts";

export const ADAPTER_POLL_MS = 500;
export const ADAPTER_SNAPSHOT_MS = 5_000;

/** PlayerbotV2 SoulLease classes of the standing fence: objective choice, the 3.3.5 `-new rpg`. */
export const DEFAULT_FENCE_CLASSES = ["quest", "grind", "errand", "travel", "wander"] as const;
export const SOUL_LEASE_CLASSES = [
  "quest", "grind", "loot", "gather", "errand", "social", "queue", "recovery", "travel", "owner_catch_up", "wander",
] as const;

interface CreatureGuidRow extends RowDataPacket {
  creature_guid: number;
}

export async function loadSoulCreatureGuids(): Promise<number[]> {
  const [rows] = await pool().execute<CreatureGuidRow[]>(
    `SELECT creature_guid FROM soul WHERE creature_guid IS NOT NULL AND creature_guid > 0`,
  );
  return rows.map((r) => Number(r.creature_guid));
}

/**
 * The 3.3.5 realm's explicit heartbeat list (AI_MMO_ADAPTER_COHORT_GUIDS, default empty). Forever derives its
 * cohort from the soul mapping instead (foreverBodies).
 */
export function cohortGuids(raw: string | undefined = process.env.AI_MMO_ADAPTER_COHORT_GUIDS): number[] {
  if (!raw) return [];
  const out = new Set<number>();
  for (const part of raw.split(",")) {
    const n = Number(part.trim());
    if (Number.isInteger(n) && n > 0) out.add(n);
  }
  return [...out];
}

/** AI_MMO_SOUL_FENCE_CLASSES (comma separated), defaulting to the 3.3.5 `rpg do quest fence` equivalent. */
export function fenceClasses(raw: string | undefined = process.env.AI_MMO_SOUL_FENCE_CLASSES): string[] {
  if (!raw) return [...DEFAULT_FENCE_CLASSES];
  const known = new Set<string>(SOUL_LEASE_CLASSES);
  return [...new Set(raw.split(",").map((c) => c.trim()).filter((c) => known.has(c)))];
}

export function continuousExecutionEnabled(source: Record<string, string | undefined> = process.env): boolean {
  return source.AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED === "1";
}

/**
 * soul_gathering for the engine (F11): the 3.3.5 realm's AI_MMO_SOUL_GATHERING_ENABLED and the native load gate
 * AI_MMO_CONTINUOUS_SOUL_EXECUTION_MAX_TICK_MS (the engine parses it as 3.3.5's LoadLimit does).
 */
export function soulGatheringConfig(source: Record<string, string | undefined> = process.env) {
  const raw = source.AI_MMO_CONTINUOUS_SOUL_EXECUTION_MAX_TICK_MS;
  const ms = raw !== undefined && /^[1-9][0-9]{0,15}$/.test(raw) ? Number(raw) : undefined;
  return { enabled: source.AI_MMO_SOUL_GATHERING_ENABLED === "1", ...(ms !== undefined && ms <= 500 ? { max_tick_ms: ms } : {}) };
}

/** The standing fence; with soul gathering on, the souls own herb / mining too (PlayerbotV2's `gather` class). */
export function soulFenceClasses(source: Record<string, string | undefined> = process.env): string[] {
  const classes = fenceClasses(source.AI_MMO_SOUL_FENCE_CLASSES);
  return source.AI_MMO_SOUL_GATHERING_ENABLED === "1" && !classes.includes("gather") ? [...classes, "gather"] : classes;
}

export function partyDepartureEnabled(source: Record<string, string | undefined> = process.env): boolean {
  return continuousExecutionEnabled(source) && source.AI_MMO_SOUL_PARTY_DEPARTURE_ENABLED === "1";
}

export interface ForeverBodies {
  cohort_guids: number[];
  party_departure_guids: number[];
}

/** Session heartbeat cohort (living-world + continuous-life souls) and the party departure bodies, from soul_playerbot. */
export async function foreverBodies(): Promise<ForeverBodies> {
  const life = lifeCohortSouls();
  const members = await cohortMembers([...livingWorldCohortSouls(), ...life]);
  const lifeSet = new Set(life);
  return {
    cohort_guids: members.map((m) => m.character_guid),
    party_departure_guids: partyDepartureEnabled()
      ? members.filter((m) => lifeSet.has(m.soul_id)).map((m) => m.character_guid).slice(0, 100)
      : [],
  };
}

async function configFor(core: Core) {
  const base = {
    kind: "adapter.config" as const,
    soul_creature_guids: await loadSoulCreatureGuids(),
    poll_ms: ADAPTER_POLL_MS,
    snapshot_ms: ADAPTER_SNAPSHOT_MS,
  };
  if (core !== "forever") return { ...base, cohort_guids: cohortGuids() };
  const bodies = await foreverBodies();
  const execution = continuousExecutionEnabled();
  return {
    ...base,
    cohort_guids: bodies.cohort_guids,
    // 3.3.5 13_continuous_quest_execution.lua fences soul bodies only while continuous execution runs.
    soul_fence: process.env.AI_MMO_SOUL_FENCE_CLASSES?.trim().toLowerCase() === "none"
      ? { enabled: false, classes: [] }
      : { enabled: execution, classes: soulFenceClasses() },
    soul_execution: {
      enabled: execution,
      party_departure: partyDepartureEnabled(),
      party_departure_guids: bodies.party_departure_guids,
    },
    soul_gathering: soulGatheringConfig(),
    soul_duel: await soulDuelConfig(),
  };
}

export const configController: Controller<"adapter.hello"> = {
  name: "config",
  kinds: ["adapter.hello"],
  async handle(ctx) {
    ctx.emit(await configFor(ctx.core));
  },
};
