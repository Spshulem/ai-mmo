import { describe, expect, test } from "bun:test";
import { V2_BUILDINGS, V2_RESOURCE_NODES, V2_UNITS, V2_UPGRADES } from "./blueprints.ts";
import { firstEntity, fundTeam, makeSimulationFixture, placeInRange } from "./fixtures.ts";
import { advanceSimulation, applyIntent, resourcesInvariant } from "./simulation.ts";

describe("RTS v2 deterministic simulation invariants", () => {
  test("catalog covers every advertised unit, building, upgrade, and resource", () => {
    expect(Object.keys(V2_UNITS).sort()).toEqual(["archer", "catapult", "grunt", "worker"]);
    expect(Object.keys(V2_BUILDINGS).sort()).toEqual(["barracks", "lumber_mill", "shrine", "tower", "town_hall"]);
    expect(Object.keys(V2_UPGRADES).sort()).toEqual(["armor", "attack", "capacity", "gathering", "tower"]);
    expect(Object.keys(V2_RESOURCE_NODES).sort()).toEqual(["gold_mine", "stone_deposit", "tree"]);
  });

  test("reserves food, enforces the training timer, and completes once", () => {
    const { state, clock, actorA } = makeSimulationFixture();
    fundTeam(state, "team_a");
    const worker = firstEntity(state, "team_a", (entity) => entity.blueprintId === "worker");
    const buildEvents = applyIntent(state, actorA, {
      type: "build", worker_id: worker.id, building_type: "barracks",
      x: worker.position.x + 1, y: worker.position.y,
    }, clock.now());
    const barracksId = buildEvents[0]?.entityId;
    expect(barracksId).toBeTruthy();
    expect(state.entities[barracksId!].state).toBe("constructing");
    expect(advanceSimulation(state, clock.advance(V2_BUILDINGS.barracks.buildMs - 1))).toHaveLength(0);
    expect(state.entities[barracksId!].state).toBe("constructing");
    expect(advanceSimulation(state, clock.advance(1)).some((event) => event.type === "building_completed")).toBeTrue();

    applyIntent(state, actorA, { type: "train", building_id: barracksId!, unit_type: "catapult" }, clock.now());
    expect(state.teams.team_a.foodReserved).toBe(V2_UNITS.catapult.food);
    expect(advanceSimulation(state, clock.advance(V2_UNITS.catapult.trainMs - 1)).some((event) => event.type === "unit_trained")).toBeFalse();
    expect(advanceSimulation(state, clock.advance(1)).filter((event) => event.type === "unit_trained")).toHaveLength(1);
    expect(state.teams.team_a.foodReserved).toBe(0);
    expect(state.teams.team_a.foodUsed).toBe(3 + V2_UNITS.catapult.food);
    expect(advanceSimulation(state, clock.now()).filter((event) => event.type === "unit_trained")).toHaveLength(0);
    expect(resourcesInvariant(state)).toBeTrue();
  });

  test("depletes nodes without caller-supplied quantities or negative resources", () => {
    const { state, clock, actorA } = makeSimulationFixture();
    const workers = Object.values(state.entities).filter((entity) => entity.teamId === "team_a" && entity.blueprintId === "worker");
    const tree = Object.values(state.entities).find((entity) => entity.blueprintId === "tree")!;
    tree.remaining = 15;
    applyIntent(state, actorA, {
      type: "assign_workers", worker_ids: workers.map((worker) => worker.id), resource_node_id: tree.id,
    }, clock.now());
    advanceSimulation(state, clock.advance(60_000));
    expect(tree.remaining).toBe(0);
    expect(tree.state).toBe("depleted");
    expect(state.teams.team_a.resources.wood).toBeGreaterThan(100);
    expect(resourcesInvariant(state)).toBeTrue();
  });

  test("only destroying the primary town hall completes the match", () => {
    const { state, clock, actorA } = makeSimulationFixture();
    const attacker = firstEntity(state, "team_a", (entity) => entity.blueprintId === "worker");
    const enemyHall = firstEntity(state, "team_b", (entity) => entity.primary);
    placeInRange(attacker, enemyHall);
    enemyHall.health = 1;
    const events = applyIntent(state, actorA, {
      type: "attack", entity_ids: [attacker.id], target_id: enemyHall.id,
    }, clock.now());
    expect(events.some((event) => event.type === "match_completed")).toBeTrue();
    expect(state.status).toBe("completed");
    expect(state.winnerTeamId).toBe("team_a");
  });

  test("timeout tie-breaking is seeded and reproducible", () => {
    const first = makeSimulationFixture({ seed: 123 });
    const second = makeSimulationFixture({ seed: 123 });
    first.clock.set(first.state.timeoutAtMs!);
    second.clock.set(second.state.timeoutAtMs!);
    advanceSimulation(first.state, first.clock.now());
    advanceSimulation(second.state, second.clock.now());
    expect(first.state.winnerTeamId).toBe(second.state.winnerTeamId);
    expect(first.state.rngState).toBe(second.state.rngState);
    expect(first.state.finishReason).toBe("timeout_tiebreak");
  });
});
