import { describe, expect, test } from "bun:test";
import {
  PlayerbotGroupActionResponseSchema,
  buildPlayerbotGroupAction,
  classifyPlayerbotGroupIntent,
} from "./playerbot-group.ts";

const ungrouped = {
  grouped: false,
  bot_in_other_group: false,
  sender_is_leader: false,
  allow_all_proven: false,
  in_lfg: false,
  in_dungeon: false,
  member_count: 0,
};

describe("classifyPlayerbotGroupIntent", () => {
  test.each([
    ["Invite me, friend.", "invite"],
    ["Join my group for these quests.", "accept"],
    ["Follow me into the keep.", "follow"],
    ["Can you tank this dungeon?", "role"],
    ["Queue us for a dungeon.", "queue"],
    ["Let's run a dungeon together.", "queue"],
    ["Leave the party when we are outside.", "leave"],
    ["What is our party status?", "status"],
  ] as const)("classifies %s", (message, kind) => {
    expect(classifyPlayerbotGroupIntent(message)?.kind).toBe(kind);
  });

  test("does not turn ordinary conversation into a group command", () => {
    expect(classifyPlayerbotGroupIntent("The inn was busy last night.")).toBeNull();
  });
});

describe("buildPlayerbotGroupAction", () => {
  test("uses only the pinned role-balanced party-fill command", () => {
    const action = buildPlayerbotGroupAction({ kind: "accept" }, ungrouped);
    expect(action.chat_command).toBe("lfg 5");
    expect(action.completion).toBe("grouped");
    expect(action.fanout_limit).toBe(1);
  });

  test("fans party fill out to at most four nearby mapped bots", () => {
    const action = buildPlayerbotGroupAction({ kind: "queue" }, ungrouped);
    expect(action.chat_command).toBe("lfg 5");
    expect(action.completion).toBe("party_filled");
    expect(action.fanout_limit).toBe(4);
    expect(action.acknowledgement).toContain("human leader");
  });

  test("leaves actual Dungeon Finder submission to the human leader", () => {
    const action = buildPlayerbotGroupAction(
      { kind: "queue" },
      { ...ungrouped, grouped: true, sender_is_leader: true, allow_all_proven: true, member_count: 5 },
    );
    expect(action.chat_command).toBeNull();
    expect(action.completion).toBe("guidance");
    expect(action.acknowledgement).toContain("leader");
  });

  test("does not invent a role override command", () => {
    const action = buildPlayerbotGroupAction(
      { kind: "role", role: "tank" },
      { ...ungrouped, grouped: true, member_count: 2 },
    );
    expect(action.chat_command).toBeNull();
    expect(action.completion).toBe("guidance");
    expect(action.acknowledgement).toContain("class and specialization");
  });

  test("invites first and defers follow until ownership is observed", () => {
    const action = buildPlayerbotGroupAction({ kind: "follow" }, ungrouped);
    expect(action.chat_command).toBe("lfg 5");
    expect(action.completion).toBe("follow_after_group");
    expect(action.follow_after_group).toBe(true);
    expect(action.acknowledgement).toContain("join your party first");
  });

  test("rejects follow when leadership or ALLOW_ALL ownership is unproven", () => {
    const notLeader = buildPlayerbotGroupAction(
      { kind: "follow" },
      { ...ungrouped, grouped: true, member_count: 2 },
    );
    expect(notLeader.chat_command).toBeNull();
    expect(notLeader.acknowledgement).toContain("leader");

    const unprovenLeader = buildPlayerbotGroupAction(
      { kind: "follow" },
      { ...ungrouped, grouped: true, sender_is_leader: true, member_count: 2 },
    );
    expect(unprovenLeader.chat_command).toBeNull();
    expect(unprovenLeader.acknowledgement).toContain("not proven");
  });

  test("permits follow only with observed leadership and ownership proof", () => {
    const action = buildPlayerbotGroupAction(
      { kind: "follow" },
      { ...ungrouped, grouped: true, sender_is_leader: true, allow_all_proven: true, member_count: 2 },
    );
    expect(action.chat_command).toBe("follow");
    expect(action.completion).toBe("following");
  });

  test("reports real LFG, dungeon, and member-count state", () => {
    expect(buildPlayerbotGroupAction(
      { kind: "status" },
      { ...ungrouped, grouped: true, in_lfg: true, member_count: 5 },
    ).acknowledgement).toContain("Dungeon Finder");
    expect(buildPlayerbotGroupAction(
      { kind: "status" },
      { ...ungrouped, grouped: true, in_dungeon: true, member_count: 5 },
    ).acknowledgement).toContain("inside a dungeon");
    expect(buildPlayerbotGroupAction(
      { kind: "status" },
      { ...ungrouped, grouped: true, member_count: 3 },
    ).acknowledgement).toContain("3 members");
  });

  test("returns closed, schema-valid responses for every executable intent", () => {
    const intents = [
      { kind: "invite" as const },
      { kind: "accept" as const },
      { kind: "follow" as const },
      { kind: "leave" as const },
      { kind: "status" as const },
    ];
    for (const intent of intents) {
      expect(() => PlayerbotGroupActionResponseSchema.parse({
        say: "Aye, I understand.",
        group_action: buildPlayerbotGroupAction(intent, ungrouped),
      })).not.toThrow();
    }
  });

  test("rejects arbitrary command text", () => {
    expect(() => PlayerbotGroupActionResponseSchema.parse({
      say: "Certainly.",
      group_action: {
        intent: { kind: "follow" },
        chat_command: "teleport 0 1 2 3",
        completion: "following",
        acknowledgement: "Following.",
        timeout_ms: 4_000,
        fanout_limit: 1,
        follow_after_group: false,
      },
    })).toThrow();
  });
});
