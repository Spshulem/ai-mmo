import { describe, expect, test } from "bun:test";
import { PlayerbotGroupEventSchema } from "./routes/playerbot.ts";

describe("Playerbot group outcome events", () => {
  test("accepts a bounded observed completion", () => {
    expect(PlayerbotGroupEventSchema.parse({
      character_guid: 100000,
      outcome: "completed",
      completion: "party_filled",
      command: "lfg 5",
      member_count: 5,
      in_lfg: true,
      in_dungeon: false,
      correlation_id: "11111111-1111-4111-8111-111111111111",
    })).toMatchObject({ outcome: "completed", member_count: 5 });
  });

  test("defaults omitted commands to null and rejects invented outcomes", () => {
    const guidance = PlayerbotGroupEventSchema.parse({
      character_guid: 100000,
      outcome: "rejected",
      completion: "guidance",
      member_count: 0,
      in_lfg: false,
      in_dungeon: false,
      correlation_id: "22222222-2222-4222-8222-222222222222",
    });
    expect(guidance.command).toBeNull();
    expect(PlayerbotGroupEventSchema.safeParse({ ...guidance, outcome: "claimed" }).success).toBe(false);
  });
});
