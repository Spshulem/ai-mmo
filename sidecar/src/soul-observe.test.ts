import { describe, expect, test } from "bun:test";
import { SoulObserveRequestSchema } from "./types.ts";
import { NEARBY_SOUL_OBSERVERS_SQL } from "./routes/soul-observe.ts";

describe("mapped soul observations", () => {
  test("accepts every required milestone kind", () => {
    for (const event_kind of ["combat", "group", "level", "death", "quest"] as const) {
      expect(SoulObserveRequestSchema.parse({
        player_guid: 42,
        player_name: "Testplayer",
        map: 0,
        x: -9000,
        y: 100,
        event_kind,
        observation: "did something memorable nearby",
      }).event_kind).toBe(event_kind);
    }
  });

  test("prefers an online mapped character position over a stationary body", () => {
    expect(NEARBY_SOUL_OBSERVERS_SQL).toContain("ch.online = 1, ch.map");
    expect(NEARBY_SOUL_OBSERVERS_SQL).toContain("ch.online = 1, ch.position_x");
    expect(NEARBY_SOUL_OBSERVERS_SQL).toContain("soul_playerbot");
  });
});
