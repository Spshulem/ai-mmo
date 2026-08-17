import { describe, expect, test } from "bun:test";
import { runCommanderTurn } from "./commander.ts";
import { RtsDomain } from "./domain.ts";
import { makeSimulationFixture } from "./fixtures.ts";
import { DeterministicRuleBot } from "./rule-bot.ts";
import { InMemoryRtsStore } from "./store.ts";
import { DeterministicIdFactory } from "./testing.ts";

async function runIsolatedMatch(index: number) {
  const suffix = String(index + 1).padStart(12, "0");
  const fixture = makeSimulationFixture({
    matchId: `90000000-0000-4000-8000-${suffix}`,
    seed: 10_000 + index,
  });
  const store = new InMemoryRtsStore();
  await store.create(fixture.state);
  const domain = new RtsDomain({ store, clock: fixture.clock });
  const a = new DeterministicRuleBot(fixture.clock);
  const b = new DeterministicRuleBot(fixture.clock);
  const idsA = new DeterministicIdFactory(`a${String(index).padStart(7, "0")}-0000-4000-8000`);
  const idsB = new DeterministicIdFactory(`b${String(index).padStart(7, "0")}-0000-4000-8000`);
  let rejected = 0;

  for (let turn = 0; turn < 400; turn += 1) {
    const ordered = index % 2 === 0
      ? [[fixture.actorA, a, idsA], [fixture.actorB, b, idsB]] as const
      : [[fixture.actorB, b, idsB], [fixture.actorA, a, idsA]] as const;
    for (const [actor, policy, ids] of ordered) {
      const result = await runCommanderTurn(domain, policy, fixture.state.matchId, actor, ids);
      if (result?.status === "rejected") rejected += 1;
    }
    const state = await domain.snapshot(fixture.state.matchId);
    if (state?.status === "completed") break;
    fixture.clock.advance(5_000);
  }
  return { final: await domain.snapshot(fixture.state.matchId), rejected };
}

describe("RTS bounded release load gate", () => {
  test("ten isolated AI-vs-AI matches finish without cross-match state or rejected commands", async () => {
    const results = await Promise.all(Array.from({ length: 10 }, (_, index) => runIsolatedMatch(index)));
    const ids = new Set(results.map((result) => result.final?.matchId));
    expect(ids.size).toBe(10);
    for (const result of results) {
      expect(result.final?.status).toBe("completed");
      expect(result.final?.finishReason).toBe("primary_town_hall_destroyed");
      expect(result.rejected).toBe(0);
    }
    const wins = results.reduce((counts, result) => {
      if (result.final?.winnerTeamId) counts[result.final.winnerTeamId] += 1;
      return counts;
    }, { team_a: 0, team_b: 0 });
    expect(wins.team_a).toBeGreaterThan(0);
    expect(wins.team_b).toBeGreaterThan(0);
  }, 20_000);
});
