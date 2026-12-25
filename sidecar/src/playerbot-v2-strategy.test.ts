import { describe, expect, test } from "bun:test";
import { SoulBehaviorProgramSchema } from "./types.ts";
import {
  V2_ACTIVITY_PREF,
  encodeV2CombatState,
  encodeV2NonCombatState,
  translateProgramForV2,
  verifyV2ProgramPlan,
} from "./playerbot-v2-strategy.ts";
import {
  ForeverPlayerbotGroupActionResponseSchema,
  buildForeverPlayerbotGroupAction,
} from "./playerbot-group.ts";

describe("PlayerbotV2 SoulBehaviorProgram translation", () => {
  test("silences built-in canned speech for Soul-backed bots while mapping brave/aggressive traits", () => {
    const program = SoulBehaviorProgramSchema.parse({
      objective: { kind: "pvp", target_text: "contest Hillsbrad", target_amount: 0, deadline_days: 3 },
      pb_strategies: { enable: ["pvp", "quest"], disable: ["gather"] },
      dispositions: { aggression: 0.85, bravery: 0.9 },
      reactions: [{ trigger: "on_attacked", action: "fight_back" }],
    });
    const plan = translateProgramForV2(program);
    expect(plan.personality.verbosity).toBe(0); // Verbosity::Silent suppresses canned pools
    expect(plan.personality.aggression).toBe(3); // Aggressive
    expect(plan.personality.risk_tolerance).toBe(3); // Reckless
    expect(plan.personality.loyalty).toBe(2); // Devoted
    expect(plan.personality.activity_pref & V2_ACTIVITY_PREF.Pvp).toBe(V2_ACTIVITY_PREF.Pvp);
    expect(plan.personality.activity_pref & V2_ACTIVITY_PREF.Profession).toBe(0);
    expect(plan.stance_order).toBeNull();
  });

  test("maps timid fleeing scholar to Passive/Cautious with flee stance order", () => {
    const program = SoulBehaviorProgramSchema.parse({
      objective: { kind: "farm_gold", target_text: "gather peacebloom", target_amount: 50000, deadline_days: 5 },
      pb_strategies: { enable: ["gather"], disable: ["pvp"] },
      dispositions: { aggression: 0.1, bravery: 0.15 },
      reactions: [{ trigger: "on_attacked", action: "flee" }],
    });
    const plan = translateProgramForV2(program);
    expect(plan.personality.aggression).toBe(0); // Passive
    expect(plan.personality.risk_tolerance).toBe(0); // Cautious
    expect(plan.personality.politeness).toBe(2); // Polite
    expect(plan.personality.loyalty).toBe(0); // Flighty
    expect(plan.personality.activity_pref & V2_ACTIVITY_PREF.Profession).toBe(
      V2_ACTIVITY_PREF.Profession,
    );
    expect(plan.personality.activity_pref & V2_ACTIVITY_PREF.Pvp).toBe(0);
    expect(plan.stance_order).toBe("flee");
  });

  test("verifies persisted playerbot_v2_personality state round-trip", () => {
    const program = SoulBehaviorProgramSchema.parse({
      objective: { kind: "level_up", target_text: "reach level 30", target_amount: 30, deadline_days: 7 },
      pb_strategies: { enable: ["quest"], disable: ["pvp"] },
      dispositions: { aggression: 0.5, bravery: 0.5 },
      reactions: [],
    });
    const plan = translateProgramForV2(program);

    const mismatch = verifyV2ProgramPlan(plan, {
      non_combat_state: "verbosity=2,politeness=1,loyalty=1,activity_pref=27",
      combat_state: encodeV2CombatState(plan.personality),
    });
    expect(mismatch.acknowledged).toBeFalse();
    expect(mismatch.missing).toContain("nc verbosity=0");

    const ok = verifyV2ProgramPlan(plan, {
      non_combat_state: encodeV2NonCombatState(plan.personality),
      combat_state: encodeV2CombatState(plan.personality),
    });
    expect(ok).toEqual({ acknowledged: true, missing: [] });
  });
});

describe("WoW Forever PlayerbotV2 group action planner", () => {
  const groupedAuthorizedLeader = {
    grouped: true,
    bot_in_other_group: false,
    sender_is_leader: true,
    allow_all_proven: true,
    in_lfg: false,
    in_dungeon: false,
    member_count: 2,
  };

  test("supports PlayerbotV2 /setrole override when grouped with authorized leader", () => {
    const action = buildForeverPlayerbotGroupAction(
      { kind: "role", role: "tank" },
      groupedAuthorizedLeader,
    );
    expect(action.chat_command).toBe("setrole tank");
    expect(action.completion).toBe("status");
  });

  test("uses LfgFillNow (lfg_fill) to fill open party slots up to 5", () => {
    const fill = buildForeverPlayerbotGroupAction({ kind: "queue" }, groupedAuthorizedLeader);
    expect(fill.chat_command).toBe("lfg_fill");
    expect(fill.completion).toBe("party_filled");
    expect(fill.fanout_limit).toBe(4);

    const alreadyFull = buildForeverPlayerbotGroupAction(
      { kind: "queue" },
      { ...groupedAuthorizedLeader, member_count: 5 },
    );
    expect(alreadyFull.chat_command).toBeNull();
    expect(alreadyFull.completion).toBe("guidance");
  });

  test("rejects arbitrary non-allowlisted command strings in Forever group responses", () => {
    expect(() =>
      ForeverPlayerbotGroupActionResponseSchema.parse({
        say: "Sure thing.",
        group_action: {
          intent: { kind: "invite" },
          chat_command: "mailitem 99999",
          completion: "grouped",
          acknowledgement: "Sending.",
          timeout_ms: 2_000,
          fanout_limit: 1,
          follow_after_group: false,
        },
      }),
    ).toThrow();
  });
});
