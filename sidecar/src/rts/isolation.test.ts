import { describe, expect, test } from "bun:test";
import { RtsDomain } from "./domain.ts";
import { makeSimulationFixture } from "./fixtures.ts";
import { InMemoryRtsStore } from "./store.ts";

describe("RTS ten-match isolation", () => {
  test("a command and snapshot advance mutate exactly one aggregate", async () => {
    const stores: InMemoryRtsStore[] = [];
    const domains: RtsDomain[] = [];
    const fixtures = Array.from({ length: 10 }, (_, index) =>
      makeSimulationFixture({ matchId: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`, seed: index + 1 }));
    for (const fixture of fixtures) {
      const store = new InMemoryRtsStore();
      await store.create(fixture.state);
      stores.push(store);
      domains.push(new RtsDomain({ store, clock: fixture.clock }));
    }
    const target = fixtures[4]!;
    const worker = Object.values(target.state.entities)
      .find((entity) => entity.ownerId === target.actorA && entity.blueprintId === "worker")!;
    const node = Object.values(target.state.entities)
      .find((entity) => entity.category === "resource_node" && entity.state === "active")!;
    const result = await domains[4]!.executeCommand(target.state.matchId, {
      command_id: "11111111-1111-4111-8111-111111111111",
      actor_id: target.actorA,
      epoch: target.state.epoch,
      expected_version: target.state.stateVersion,
      intent: { type: "assign_workers", worker_ids: [worker.id], resource_node_id: node.id },
    });
    expect(result.status).toBe("accepted");
    const snapshots = await Promise.all(domains.map((domain, index) => domain.snapshot(fixtures[index]!.state.matchId)));
    expect(snapshots[4]!.stateVersion).toBeGreaterThan(target.state.stateVersion);
    for (let index = 0; index < snapshots.length; index += 1) {
      expect(snapshots[index]!.matchId).toBe(fixtures[index]!.state.matchId);
      if (index !== 4) expect(snapshots[index]!.stateVersion).toBe(fixtures[index]!.state.stateVersion);
    }
  });
});
