import { describe, expect, test } from "bun:test";
import { makeRtsCommandFixture, makeRtsMatchFixture } from "./fixtures.ts";

describe("deterministic RTS fixtures", () => {
  test("replays the same clock, RNG, identity, and command envelope", () => {
    const first = makeRtsMatchFixture({ seed: 7 });
    const second = makeRtsMatchFixture({ seed: 7 });
    expect(first.matchId).toBe(second.matchId);
    expect(first.clock.now()).toBe(second.clock.now());
    expect(first.rng.next()).toBe(second.rng.next());
    expect(makeRtsCommandFixture()).toEqual(makeRtsCommandFixture());
  });
});
