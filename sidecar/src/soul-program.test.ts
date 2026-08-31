import { describe, expect, test } from "bun:test";
import {
  SoulBehaviorProgramLLMSchema,
  SoulBehaviorProgramSchema,
} from "./types.ts";
import {
  PLAYERBOT_AUTONOMOUS_BASELINE,
  parsePersistedStrategies,
  translateProgram,
  verifyStrategyPlan,
} from "./playerbot-strategy.ts";

function candidate() {
  return {
    objective: { kind: "level_up", target_text: "reach level 20", target_amount: 20, deadline_days: 7 },
    pb_strategies: { enable: ["quest", "loot"], disable: ["pvp"] },
    dispositions: { aggression: 0.5, bravery: 0.5 },
    reactions: [],
  };
}

describe("soul Playerbot strategy contract", () => {
  test("always restores autonomous scheduling even for a legacy disable request", () => {
    const legacy = SoulBehaviorProgramSchema.parse({
      ...candidate(),
      pb_strategies: { enable: ["quest"], disable: ["new rpg"] },
    });
    const plan = translateProgram(legacy);
    expect(plan.non_combat_command).toStartWith("nc +new rpg");
    expect(plan.non_combat_command).not.toContain("-new rpg");
    expect(plan.applied[0]).toMatchObject({
      strategy: PLAYERBOT_AUTONOMOUS_BASELINE,
      enabled: true,
      source: "baseline",
    });
    expect(plan.ignored).toContainEqual(expect.objectContaining({
      strategy: "new rpg",
      enabled: false,
    }));
  });

  test("removes the engine baseline from the model-visible strategy vocabulary", () => {
    expect(() => SoulBehaviorProgramLLMSchema.parse({
      ...candidate(),
      pb_strategies: { enable: [], disable: ["new rpg"] },
    })).toThrow();
    expect(SoulBehaviorProgramLLMSchema.parse(candidate()).pb_strategies.disable).toEqual(["pvp"]);
  });

  test("acknowledges only persisted strategy state that matches every change", () => {
    const plan = translateProgram(SoulBehaviorProgramSchema.parse(candidate()));
    const pending = verifyStrategyPlan(plan, {
      nc: parsePersistedStrategies("+chat,+quest,+loot"),
      co: parsePersistedStrategies("+chat"),
    });
    expect(pending.acknowledged).toBeFalse();
    expect(pending.missing).toContain("nc +new rpg");

    const applied = verifyStrategyPlan(plan, {
      nc: parsePersistedStrategies("+chat,+new rpg,+quest,+loot"),
      co: parsePersistedStrategies("+chat"),
    });
    expect(applied).toEqual({ acknowledged: true, missing: [] });
  });
});
