// Deterministic SoulBehaviorProgram -> WoW Forever PlayerbotV2 translator.
//
// Unlike AzerothCore's mod-playerbots (`nc +new rpg,+quest,...` stored in
// acore_playerbots.playerbots_db_store), WoW Forever's PlayerbotV2 drives
// autonomous world/companion bots from `characters.playerbot_v2_personality`
// (BotPersonality.h + 0001_init.sql) and world-thread intent/stance controls.
//
// Crucially, setting `verbosity = 0` (`Verbosity::Silent`) on Soul-mapped bots
// silences PlayerbotV2's built-in canned speech pools (ReactWhisper, ReactSay,
// ReactYell, ChannelChat, AmbientRules) without affecting combat, questing,
// pathing, or grouping — so only the AI Soul speaks for Soul-backed characters
// while unmapped Forever pool bots keep full default chatter.

import type { SoulBehaviorProgram } from "./types.ts";
import {
  translateProgram,
  type PlayerbotStrategyPlan,
} from "./playerbot-strategy.ts";

export const V2_ACTIVITY_PREF = {
  Solo: 1 << 0,
  Group: 1 << 1,
  Pvp: 1 << 2,
  Profession: 1 << 3,
  Social: 1 << 4,
  Housing: 1 << 5,
  All: 0x3f,
} as const;

export interface PlayerbotV2Personality {
  skill_tier: 0 | 1 | 2 | 3;
  verbosity: 0 | 1 | 2 | 3 | 4;
  aggression: 0 | 1 | 2 | 3;
  risk_tolerance: 0 | 1 | 2 | 3;
  politeness: 0 | 1 | 2;
  loyalty: 0 | 1 | 2;
  activity_pref: number;
  response_delay_ms: number;
  response_jitter_ms: number;
  mistake_rate: number;
}

export type PlayerbotV2StanceOrder = "passive" | "flee" | null;

export interface PlayerbotV2ProgramPlan {
  personality: PlayerbotV2Personality;
  stance_order: PlayerbotV2StanceOrder;
  expected_non_combat_state: string;
  expected_combat_state: string;
  strategy_plan: PlayerbotStrategyPlan;
}

export interface TranslateV2Options {
  /** Keep Verbosity::Silent (0) so PlayerbotV2 canned speech never duplicates Soul replies. */
  soulManagedChatter?: boolean;
}

export function encodeV2NonCombatState(
  p: Pick<PlayerbotV2Personality, "verbosity" | "politeness" | "loyalty" | "activity_pref">,
): string {
  return [
    `verbosity=${p.verbosity}`,
    `politeness=${p.politeness}`,
    `loyalty=${p.loyalty}`,
    `activity_pref=${p.activity_pref}`,
  ].join(",");
}

export function encodeV2CombatState(
  p: Pick<PlayerbotV2Personality, "aggression" | "risk_tolerance" | "skill_tier">,
): string {
  return [
    `aggression=${p.aggression}`,
    `risk_tolerance=${p.risk_tolerance}`,
    `skill_tier=${p.skill_tier}`,
  ].join(",");
}

export function parseV2StateKeyValues(raw: string | null | undefined): Map<string, number> {
  const out = new Map<string, number>();
  for (const part of (raw ?? "").split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = Number(trimmed.slice(eq + 1).trim());
    if (key && Number.isFinite(val)) out.set(key, val);
  }
  return out;
}

export function verifyV2ProgramPlan(
  plan: PlayerbotV2ProgramPlan,
  persisted: { non_combat_state: string; combat_state: string },
): { acknowledged: boolean; missing: string[] } {
  const nc = parseV2StateKeyValues(persisted.non_combat_state);
  const co = parseV2StateKeyValues(persisted.combat_state);
  const missing: string[] = [];

  const expectedNc: Array<[string, number]> = [
    ["verbosity", plan.personality.verbosity],
    ["politeness", plan.personality.politeness],
    ["loyalty", plan.personality.loyalty],
    ["activity_pref", plan.personality.activity_pref],
  ];
  for (const [key, expected] of expectedNc) {
    if (nc.get(key) !== expected) missing.push(`nc ${key}=${expected}`);
  }

  const expectedCo: Array<[string, number]> = [
    ["aggression", plan.personality.aggression],
    ["risk_tolerance", plan.personality.risk_tolerance],
    ["skill_tier", plan.personality.skill_tier],
  ];
  for (const [key, expected] of expectedCo) {
    if (co.get(key) !== expected) missing.push(`co ${key}=${expected}`);
  }

  return { acknowledged: missing.length === 0, missing };
}

export function translateProgramForV2(
  program: SoulBehaviorProgram,
  opts: TranslateV2Options = {},
): PlayerbotV2ProgramPlan {
  const soulManagedChatter = opts.soulManagedChatter ?? true;
  const enabled = new Set<string>(program.pb_strategies.enable);
  const disabled = new Set<string>(program.pb_strategies.disable);

  const fleeWhenAttacked = program.reactions.some(
    (r) => r.trigger === "on_attacked" && r.action === "flee",
  );
  const fleeAtLowHealth = program.reactions.some(
    (r) => r.trigger === "on_low_hp" && r.action === "flee_if_low_hp",
  );
  const fightBack = program.reactions.some(
    (r) => r.trigger === "on_attacked" && r.action === "fight_back",
  );

  let aggression: 0 | 1 | 2 | 3;
  if (program.dispositions.aggression >= 0.65) {
    aggression = 3; // Aggressive
  } else if (program.dispositions.aggression <= 0.2 && !fightBack) {
    aggression = 0; // Passive
  } else if (program.dispositions.aggression <= 0.35) {
    aggression = 1; // Defensive
  } else {
    aggression = 2; // Normal
  }

  let riskTolerance: 0 | 1 | 2 | 3;
  if ((fleeWhenAttacked && !fightBack) || program.dispositions.bravery <= 0.2) {
    riskTolerance = 0; // Cautious
  } else if ((fleeAtLowHealth && !fightBack) || program.dispositions.bravery <= 0.35) {
    riskTolerance = 1; // Careful
  } else if (
    program.dispositions.bravery >= 0.75 ||
    (program.dispositions.bravery >= 0.65 && fightBack)
  ) {
    riskTolerance = 3; // Reckless
  } else {
    riskTolerance = 2; // Normal
  }

  const politeness: 0 | 1 | 2 =
    program.dispositions.aggression <= 0.35 ? 2 : 1;
  const loyalty: 0 | 1 | 2 =
    fleeWhenAttacked && !fightBack
      ? 0
      : fightBack || program.dispositions.bravery >= 0.65
        ? 2
        : 1;

  let activityPref =
    V2_ACTIVITY_PREF.Solo |
    V2_ACTIVITY_PREF.Group |
    V2_ACTIVITY_PREF.Profession |
    V2_ACTIVITY_PREF.Social;
  if (
    enabled.has("pvp") ||
    program.objective.kind === "pvp" ||
    (!disabled.has("pvp") && aggression === 3)
  ) {
    activityPref |= V2_ACTIVITY_PREF.Pvp;
  }
  if (disabled.has("pvp") && program.objective.kind !== "pvp") {
    activityPref &= ~V2_ACTIVITY_PREF.Pvp;
  }
  const professionObjective =
    program.objective.kind === "farm_gold" ||
    program.objective.kind === "craft_profession";
  if (disabled.has("gather") && !professionObjective) {
    activityPref &= ~V2_ACTIVITY_PREF.Profession;
  }
  if (enabled.has("gather") || professionObjective) {
    activityPref |= V2_ACTIVITY_PREF.Profession;
  }

  const personality: PlayerbotV2Personality = {
    skill_tier: 1, // Competent
    verbosity: soulManagedChatter ? 0 : 2,
    aggression,
    risk_tolerance: riskTolerance,
    politeness,
    loyalty,
    activity_pref: activityPref & V2_ACTIVITY_PREF.All,
    response_delay_ms: 300,
    response_jitter_ms: 100,
    mistake_rate: 2,
  };

  const stanceOrder: PlayerbotV2StanceOrder =
    fleeWhenAttacked && !fightBack
      ? "flee"
      : aggression === 0
        ? "passive"
        : null;

  return {
    personality,
    stance_order: stanceOrder,
    expected_non_combat_state: encodeV2NonCombatState(personality),
    expected_combat_state: encodeV2CombatState(personality),
    strategy_plan: translateProgram(program),
  };
}
