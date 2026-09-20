import type { SoulBehaviorProgram } from "./types.ts";

export interface PlayerbotStrategyPlan {
  non_combat_command: string;
  combat_command: string;
  applied: PlayerbotStrategyChange[];
  ignored: PlayerbotStrategyIgnored[];
}

export interface PlayerbotStrategyChange {
  scope: "nc" | "co";
  strategy: string;
  enabled: boolean;
  source: "baseline" | "preference" | "disposition" | "reaction";
}

export interface PlayerbotStrategyIgnored {
  scope: "nc" | "co";
  strategy: string;
  enabled: boolean;
  reason: string;
}

export interface PlayerbotStrategyState {
  nc: ReadonlySet<string>;
  co: ReadonlySet<string>;
}

export const PLAYERBOT_AUTONOMOUS_BASELINE = "new rpg";

export function continuousSoulExecutionEnabled(source: NodeJS.ProcessEnv = process.env): boolean {
  return source.AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED === "1";
}

export function parsePersistedStrategies(value: string | null | undefined): Set<string> {
  const strategies = new Set<string>();
  for (const raw of (value ?? "").split(",")) {
    const strategy = raw.trim().replace(/^\+/, "");
    if (strategy) strategies.add(strategy);
  }
  return strategies;
}

export function verifyStrategyPlan(
  plan: PlayerbotStrategyPlan,
  state: PlayerbotStrategyState,
): { acknowledged: boolean; missing: string[] } {
  const missing: string[] = [];
  for (const change of plan.applied) {
    const present = state[change.scope].has(change.strategy);
    if (present !== change.enabled) {
      missing.push(`${change.scope} ${change.enabled ? "+" : "-"}${change.strategy}`);
    }
  }
  return { acknowledged: missing.length === 0, missing };
}

// Dependency-free deterministic translation into the verified Playerbot
// chat-command surface. Keeping this outside the HTTP route makes it testable
// without database or model credentials.
export function translateProgram(program: SoulBehaviorProgram, soulExecutionEnabled = false): PlayerbotStrategyPlan {
  const applied: PlayerbotStrategyChange[] = soulExecutionEnabled ? [{
      scope: "nc",
      strategy: PLAYERBOT_AUTONOMOUS_BASELINE,
      enabled: false,
      source: "baseline",
    }] : [];
  const ignored: PlayerbotStrategyIgnored[] = [];

  for (const enabled of [true, false]) {
    const strategies = enabled ? program.pb_strategies.enable : program.pb_strategies.disable;
    for (const strategy of strategies) {
      if (strategy === PLAYERBOT_AUTONOMOUS_BASELINE) {
        ignored.push({
          scope: "nc",
          strategy,
          enabled,
          reason: enabled
            ? "activation requires a bounded soul execution lease"
            : soulExecutionEnabled
              ? "already disabled by the soul-owned idle baseline"
              : "continuous soul execution is not enabled",
        });
        continue;
      }
      applied.push({ scope: "nc", strategy, enabled, source: "preference" });
    }
  }

  if (program.dispositions.aggression >= 0.65) {
    applied.push({ scope: "nc", strategy: "aggressive", enabled: true, source: "disposition" });
  } else if (program.dispositions.aggression <= 0.35) {
    applied.push({ scope: "nc", strategy: "aggressive", enabled: false, source: "disposition" });
  }

  const fleeWhenAttacked = program.reactions.some(
    (reaction) => reaction.trigger === "on_attacked" && reaction.action === "flee",
  );
  const fleeAtLowHealth = program.reactions.some(
    (reaction) => reaction.trigger === "on_low_hp" && reaction.action === "flee_if_low_hp",
  );
  const fightBack = program.reactions.some(
    (reaction) => reaction.trigger === "on_attacked" && reaction.action === "fight_back",
  );
  const shouldFlee = program.dispositions.bravery <= 0.35 || fleeWhenAttacked || fleeAtLowHealth;
  const shouldFight = program.dispositions.bravery >= 0.65 || fightBack;
  if (shouldFlee && !shouldFight) {
    applied.push({ scope: "co", strategy: "flee", enabled: true, source: "reaction" });
  } else if (shouldFight) {
    applied.push({ scope: "co", strategy: "flee", enabled: false, source: "reaction" });
  }

  const unique = [...new Map(
    applied.map((change) => [`${change.scope}:${change.strategy}`, change]),
  ).values()];
  const nc = unique
    .filter((change) => change.scope === "nc")
    .map((change) => `${change.enabled ? "+" : "-"}${change.strategy}`);
  const combat = unique
    .filter((change) => change.scope === "co")
    .map((change) => `${change.enabled ? "+" : "-"}${change.strategy}`);

  return {
    non_combat_command: nc.length > 0 ? `nc ${[...new Set(nc)].join(",")}` : "",
    combat_command: combat.length > 0 ? `co ${combat.join(",")}` : "",
    applied: unique,
    ignored,
  };
}
