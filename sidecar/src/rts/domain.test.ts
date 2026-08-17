import { describe, expect, test } from "bun:test";
import { RtsDomain, type RtsCommandEnvelope } from "./domain.ts";
import { firstEntity, makeSimulationFixture } from "./fixtures.ts";
import { InMemoryRtsStore } from "./store.ts";

function command(overrides: Partial<RtsCommandEnvelope> = {}): RtsCommandEnvelope {
  return {
    command_id: "22222222-2222-4222-8222-222222222222",
    epoch: 1,
    actor_id: "player:fixture-a",
    expected_version: 0,
    intent: { type: "surrender" },
    ...overrides,
  };
}

describe("RTS v2 transactional command domain", () => {
  test("returns the original result for an idempotent retry", async () => {
    const fixture = makeSimulationFixture();
    const store = new InMemoryRtsStore();
    await store.create(fixture.state);
    const domain = new RtsDomain({ store, clock: fixture.clock });
    const worker = firstEntity(fixture.state, "team_a", (entity) => entity.blueprintId === "worker");
    const envelope = command({ intent: { type: "stop", entity_ids: [worker.id] } });
    const first = await domain.executeCommand(fixture.state.matchId, envelope);
    const duplicate = await domain.executeCommand(fixture.state.matchId, envelope);
    expect(first).toEqual(duplicate);
    expect(first.status).toBe("accepted");
    expect((await store.events(fixture.state.matchId)).filter((event) => event.type === "units_stopped")).toHaveLength(1);
  });

  test("rejects stale version, wrong epoch, ownership, and out-of-range attacks safely", async () => {
    const fixture = makeSimulationFixture();
    const store = new InMemoryRtsStore();
    await store.create(fixture.state);
    const domain = new RtsDomain({ store, clock: fixture.clock });
    const enemyWorker = firstEntity(fixture.state, "team_b", (entity) => entity.blueprintId === "worker");
    const enemyHall = firstEntity(fixture.state, "team_b", (entity) => entity.primary);

    const wrongEpoch = await domain.executeCommand(fixture.state.matchId, command({
      command_id: "33333333-3333-4333-8333-333333333333", epoch: 2,
    }));
    expect(wrongEpoch.status === "rejected" && wrongEpoch.error).toBe("wrong_epoch");

    const notOwner = await domain.executeCommand(fixture.state.matchId, command({
      command_id: "44444444-4444-4444-8444-444444444444",
      intent: { type: "stop", entity_ids: [enemyWorker.id] },
    }));
    expect(notOwner.status === "rejected" && notOwner.error).toBe("not_owner");

    const ownWorker = firstEntity(fixture.state, "team_a", (entity) => entity.blueprintId === "worker");
    const range = await domain.executeCommand(fixture.state.matchId, command({
      command_id: "55555555-5555-4555-8555-555555555555",
      intent: { type: "attack", entity_ids: [ownWorker.id], target_id: enemyHall.id },
    }));
    expect(range.status === "rejected" && range.error).toBe("out_of_range");

    const accepted = await domain.executeCommand(fixture.state.matchId, command({
      command_id: "66666666-6666-4666-8666-666666666666",
      intent: { type: "stop", entity_ids: [ownWorker.id] },
    }));
    expect(accepted.status).toBe("accepted");
    const stale = await domain.executeCommand(fixture.state.matchId, command({
      command_id: "77777777-7777-4777-8777-777777777777",
      intent: { type: "stop", entity_ids: [ownWorker.id] },
    }));
    expect(stale.status === "rejected" && stale.error).toBe("stale_version");
  });

  test("serializes concurrent commands so only one can commit an expected version", async () => {
    const fixture = makeSimulationFixture();
    const store = new InMemoryRtsStore();
    await store.create(fixture.state);
    const domain = new RtsDomain({ store, clock: fixture.clock });
    const workers = Object.values(fixture.state.entities).filter((entity) => entity.teamId === "team_a" && entity.blueprintId === "worker");
    const results = await Promise.all([
      domain.executeCommand(fixture.state.matchId, command({
        command_id: "88888888-8888-4888-8888-888888888888",
        intent: { type: "stop", entity_ids: [workers[0]!.id] },
      })),
      domain.executeCommand(fixture.state.matchId, command({
        command_id: "99999999-9999-4999-8999-999999999999",
        intent: { type: "stop", entity_ids: [workers[1]!.id] },
      })),
    ]);
    expect(results.filter((result) => result.status === "accepted")).toHaveLength(1);
    expect(results.filter((result) => result.status === "rejected" && result.error === "stale_version")).toHaveLength(1);
    expect((await store.get(fixture.state.matchId))?.stateVersion).toBe(1);
  });
});
