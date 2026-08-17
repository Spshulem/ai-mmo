import { describe, expect, test } from "bun:test";
import { RtsDomain } from "./domain.ts";
import { firstEntity, makeSimulationFixture, placeInRange, stableStateJson } from "./fixtures.ts";
import { InMemoryRtsStore } from "./store.ts";

describe("RTS v2 deterministic replay", () => {
  test("same seed, clock, state, and commands produce byte-identical snapshots", async () => {
    const first = makeSimulationFixture({ seed: 77 });
    const second = makeSimulationFixture({ seed: 77 });
    const stores = [new InMemoryRtsStore(), new InMemoryRtsStore()];
    const fixtures = [first, second];
    for (let index = 0; index < fixtures.length; index += 1) {
      const fixture = fixtures[index]!;
      const attacker = firstEntity(fixture.state, "team_a", (entity) => entity.blueprintId === "worker");
      const target = firstEntity(fixture.state, "team_b", (entity) => entity.blueprintId === "worker");
      placeInRange(attacker, target);
      await stores[index]!.create(fixture.state);
      const domain = new RtsDomain({ store: stores[index]!, clock: fixture.clock });
      await domain.executeCommand(fixture.state.matchId, {
        command_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        epoch: 1, actor_id: fixture.actorA, expected_version: 0,
        intent: { type: "attack", entity_ids: [attacker.id], target_id: target.id },
      });
    }
    expect(stableStateJson((await stores[0]!.get(first.state.matchId))!))
      .toBe(stableStateJson((await stores[1]!.get(second.state.matchId))!));
  });
});
