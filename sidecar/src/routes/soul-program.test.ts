import { describe, expect, test } from "bun:test";
import { SoulBehaviorProgramSchema } from "../types.ts";
import { translateProgram } from "../playerbot-strategy.ts";

function program(dispositions: { aggression: number; bravery: number }) {
  return SoulBehaviorProgramSchema.parse({
    objective: {
      kind: "level_up",
      target_text: "reach level 20",
      target_amount: 20,
      deadline_days: 7,
    },
    pb_strategies: {
      enable: ["grind", "loot"],
      disable: ["pvp"],
    },
    dispositions: {
      ...dispositions,
    },
    reactions: [],
  });
}

describe("translateProgram", () => {
  test("makes a timid, non-aggressive soul flee", () => {
    expect(translateProgram(program({ aggression: 0.2, bravery: 0.2 }), true)).toMatchObject({
      non_combat_command: "nc -new rpg,+grind,+loot,-pvp,-aggressive",
      combat_command: "co +flee",
    });
  });

  test("makes a brave, aggressive soul stand and fight", () => {
    expect(translateProgram(program({ aggression: 0.9, bravery: 0.9 }), true)).toMatchObject({
      non_combat_command: "nc -new rpg,+grind,+loot,-pvp,+aggressive",
      combat_command: "co -flee",
    });
  });

  test("rejects contradictory strategy toggles", () => {
    const candidate = program({ aggression: 0.5, bravery: 0.5 });
    expect(() => SoulBehaviorProgramSchema.parse({
      ...candidate,
      pb_strategies: { enable: ["grind"], disable: ["grind"] },
    })).toThrow("strategy cannot be both enabled and disabled");
  });
});
