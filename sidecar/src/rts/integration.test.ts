import { describe, expect, test } from "bun:test";
import { runCommanderTurn } from "./commander.ts";
import { RtsDomain } from "./domain.ts";
import { makeSimulationFixture } from "./fixtures.ts";
import { DeterministicRuleBot } from "./rule-bot.ts";
import { InMemoryRtsStore } from "./store.ts";
import { DeterministicIdFactory } from "./testing.ts";

describe("RTS v2 headless solo and PvP", () => {
  test("deterministic rule commander can finish a solo match without free waves", async () => {
    const fixture = makeSimulationFixture({ solo: true, seed: 404 });
    const store = new InMemoryRtsStore();
    await store.create(fixture.state);
    const domain = new RtsDomain({ store, clock: fixture.clock });
    const bot = new DeterministicRuleBot(fixture.clock);
    const ids = new DeterministicIdFactory("bbbbbbbb-bbbb-4bbb-8bbb");

    for (let turn = 0; turn < 400; turn += 1) {
      await runCommanderTurn(domain, bot, fixture.state.matchId, fixture.actorB, ids);
      const state = await domain.snapshot(fixture.state.matchId);
      if (state?.status === "completed") break;
      fixture.clock.advance(5_000);
    }
    const final = await domain.snapshot(fixture.state.matchId);
    expect(final?.status).toBe("completed");
    expect(final?.winnerTeamId).toBe("team_b");
    expect(final?.finishReason).toBe("primary_town_hall_destroyed");
  });

  test("PvP challenge accept and surrender are idempotent terminal flows", async () => {
    const fixture = makeSimulationFixture();
    const store = new InMemoryRtsStore();
    const domain = new RtsDomain({ store, clock: fixture.clock });
    const pending = await domain.createMatch({
      matchId: fixture.state.matchId, actorId: fixture.actorA,
      opponentId: fixture.actorB, mode: "pvp", arenaId: 1, seed: 9,
    });
    expect(pending.status).toBe("pending");
    const accepted = await domain.acceptChallenge(
      pending.matchId, "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      fixture.actorB, pending.epoch, pending.stateVersion,
    );
    expect(accepted.status).toBe("accepted");
    const duplicate = await domain.acceptChallenge(
      pending.matchId, "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      fixture.actorB, pending.epoch, pending.stateVersion,
    );
    expect(duplicate).toEqual(accepted);
    const surrender = await domain.surrender(
      pending.matchId, "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      fixture.actorA, pending.epoch, accepted.committed_version,
    );
    expect(surrender.status).toBe("accepted");
    const final = await domain.snapshot(pending.matchId);
    expect(final?.winnerTeamId).toBe("team_b");
    expect(final?.finishReason).toBe("surrender");
  });
});
