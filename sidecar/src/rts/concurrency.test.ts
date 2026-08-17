import { describe, expect, test } from "bun:test";
import { RtsDomain, type RtsCommandEnvelope } from "./domain.ts";
import { makeSimulationFixture } from "./fixtures.ts";
import { InMemoryRtsStore } from "./store.ts";

describe("RTS v2 concurrent transaction gate", () => {
  test("serializes one version so concurrent retries cannot double commit", async () => {
    const fixture = makeSimulationFixture();
    const store = new InMemoryRtsStore();
    await store.create(fixture.state);
    const domain = new RtsDomain({ store, clock: fixture.clock });
    const workers = Object.values(fixture.state.entities)
      .filter((entity) => entity.teamId === "team_a" && entity.blueprintId === "worker");
    const envelope = (commandId: string, workerId: string): RtsCommandEnvelope => ({
      command_id: commandId, epoch: 1, actor_id: fixture.actorA,
      expected_version: 0, intent: { type: "stop", entity_ids: [workerId] },
    });
    const results = await Promise.all([
      domain.executeCommand(fixture.state.matchId, envelope("10101010-1010-4010-8010-101010101010", workers[0]!.id)),
      domain.executeCommand(fixture.state.matchId, envelope("20202020-2020-4020-8020-202020202020", workers[1]!.id)),
    ]);
    expect(results.filter((result) => result.status === "accepted")).toHaveLength(1);
    expect(results.filter((result) => result.status === "rejected" && result.error === "stale_version")).toHaveLength(1);
    expect((await store.get(fixture.state.matchId))?.stateVersion).toBe(1);
  });
});
