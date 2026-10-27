import { describe, expect, test } from "bun:test";
import { PlayerbotCoordinationEventSchema } from "./playerbot-coordination.ts";

const base = {
  character_guid: 7, speaker_guid: 9, correlation_id: "00000000-0000-4000-8000-000000000007",
  channel: "battleground", intent: "attack_enemy_flag_carrier",
  command: "do attack enemy flag carrier", outcome: "issued",
  reader_count: 40, actor_count: 8, map_id: 489, instance_id: 2,
  moved: false, in_combat: false, target_guid: null,
  speaker_is_playerbot: false,
} as const;

describe("grounded playerbot coordination receipt", () => {
  test("accepts only bounded native facts", () => {
    expect(PlayerbotCoordinationEventSchema.parse(base)).toEqual(base);
  });
  test("rejects arbitrary model commands and unbounded fanout", () => {
    expect(() => PlayerbotCoordinationEventSchema.parse({ ...base, command: "teleport everyone" })).toThrow();
    expect(() => PlayerbotCoordinationEventSchema.parse({ ...base, command: "do bg protect fc" })).toThrow();
    expect(() => PlayerbotCoordinationEventSchema.parse({ ...base, actor_count: 9 })).toThrow();
    expect(() => PlayerbotCoordinationEventSchema.parse({ ...base, outcome: "claimed_complete" })).toThrow();
    expect(() => PlayerbotCoordinationEventSchema.parse({ ...base,
      command: "go 857.674;1146.16;11.529", objective: "gold_mine" })).toThrow();
  });
  test("binds a named battleground objective to its exact native route", () => {
    expect(PlayerbotCoordinationEventSchema.parse({ ...base, intent: "battleground_tactics",
      command: "go 857.674;1146.16;11.529", objective: "lumber_mill" }).objective).toBe("lumber_mill");
  });
  test("accepts only the closed native tank-leader handoff", () => {
    const handoff = { ...base, channel: "party", intent: "tank_lead",
      command: "group.SetLeader", outcome: "completed", target_guid: 17 } as const;
    expect(PlayerbotCoordinationEventSchema.parse(handoff)).toEqual(handoff);
    expect(() => PlayerbotCoordinationEventSchema.parse({ ...handoff,
      command: "do follow" })).toThrow();
  });
});
