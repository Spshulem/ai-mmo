import { z } from "zod";
import type { BuildingKind, ResourceKind, UnitKind, UpgradeKind } from "./blueprints.ts";

export const RTS_STRATEGY_PLAN_SCHEMA_VERSION = 1 as const;

const unique = <T>(values: T[]): boolean => new Set(values).size === values.length;

export const RtsStrategyPlanV1Schema = z.object({
  schema_version: z.literal(RTS_STRATEGY_PLAN_SCHEMA_VERSION),
  economy_bias: z.enum(["gold", "lumber", "balanced", "military_rush"]),
  army_mix: z.object({
    grunt: z.number().int().min(0).max(10),
    archer: z.number().int().min(0).max(10),
    catapult: z.number().int().min(0).max(10),
  }).strict(),
  attack_threshold: z.number().int().min(1).max(50),
  retreat_threshold: z.number().min(0.1).max(0.8),
  build_priority: z.array(
    z.enum(["barracks", "lumber_mill", "tower", "shrine", "town_hall"]),
  ).min(1).max(8).refine(unique, "build_priority entries must be unique"),
  upgrade_priority: z.array(
    z.enum(["attack", "armor", "gathering", "capacity", "tower"]),
  ).max(8).refine(unique, "upgrade_priority entries must be unique"),
  phase_triggers: z.array(z.object({
    when: z.enum([
      "enemy_first_seen",
      "under_attack",
      "resource_starved",
      "army_advantage",
      "army_disadvantage",
      "time_pressure",
    ]),
    stance: z.enum(["defend", "economy", "harass", "attack", "retreat"]),
  }).strict()).max(8),
}).strict();

export type RTSStrategyPlanV1 = z.infer<typeof RtsStrategyPlanV1Schema>;
export type StrategyPhaseTrigger = RTSStrategyPlanV1["phase_triggers"][number];

export function parseRTSStrategyPlanV1(input: unknown): RTSStrategyPlanV1 {
  let candidate = input;
  if (typeof candidate === "string") {
    try {
      candidate = JSON.parse(candidate);
    } catch {
      throw new Error("RTSStrategyPlanV1 must be valid JSON");
    }
  }
  return RtsStrategyPlanV1Schema.parse(candidate);
}

export interface BoundedCommanderPreferences {
  resourcePriority: readonly ResourceKind[];
  armyMix: Readonly<Record<Exclude<UnitKind, "worker">, number>>;
  attackThreshold: number;
  retreatThreshold: number;
  buildPriority: readonly BuildingKind[];
  upgradePriority: readonly UpgradeKind[];
  phaseTriggers: readonly Readonly<StrategyPhaseTrigger>[];
}

const RESOURCE_PRIORITY: Record<RTSStrategyPlanV1["economy_bias"], readonly ResourceKind[]> = {
  gold: ["gold", "wood", "stone"],
  lumber: ["wood", "gold", "stone"],
  balanced: ["wood", "gold", "stone"],
  military_rush: ["gold", "wood", "stone"],
};

/**
 * The model's output stops at preferences. This conversion deliberately has
 * no entity IDs, positions, resource deltas, damage, or executable commands.
 */
export function strategyPlanToPreferences(input: unknown): BoundedCommanderPreferences {
  const plan = parseRTSStrategyPlanV1(input);
  return Object.freeze({
    resourcePriority: Object.freeze([...RESOURCE_PRIORITY[plan.economy_bias]]),
    armyMix: Object.freeze({ ...plan.army_mix }),
    attackThreshold: plan.attack_threshold,
    retreatThreshold: plan.retreat_threshold,
    buildPriority: Object.freeze([...plan.build_priority]),
    upgradePriority: Object.freeze([...plan.upgrade_priority]),
    phaseTriggers: Object.freeze(plan.phase_triggers.map((trigger) => Object.freeze({ ...trigger }))),
  });
}

export function makeStrategyPlanFixture(
  overrides: Partial<Omit<RTSStrategyPlanV1, "army_mix">> & {
    army_mix?: Partial<RTSStrategyPlanV1["army_mix"]>;
  } = {},
): RTSStrategyPlanV1 {
  return parseRTSStrategyPlanV1({
    schema_version: RTS_STRATEGY_PLAN_SCHEMA_VERSION,
    economy_bias: "balanced",
    attack_threshold: 4,
    retreat_threshold: 0.35,
    build_priority: ["barracks", "lumber_mill", "tower"],
    upgrade_priority: ["attack", "armor", "gathering"],
    phase_triggers: [
      { when: "under_attack", stance: "defend" },
      { when: "army_advantage", stance: "attack" },
      { when: "time_pressure", stance: "harass" },
    ],
    ...overrides,
    army_mix: { grunt: 4, archer: 4, catapult: 2, ...overrides.army_mix },
  });
}
