import { ARENAS, RTS_BLUEPRINT_REVISION, STARTER_FOOD_CAP, STARTER_RESOURCES } from "./blueprints.ts";
import { DeterministicIdFactory, ManualClock, SeededRng } from "./testing.ts";
import {
  createSimulation,
  type ParticipantState,
  type SimulationEntity,
  type SimulationState,
  type TeamId,
} from "./simulation.ts";

export interface RtsMatchFixture {
  matchId: string;
  epoch: number;
  version: number;
  status: "provisioning" | "active" | "ending" | "completed";
  simulationRevision: string;
  arenaId: number;
  clock: ManualClock;
  rng: SeededRng;
  participants: Array<{
    playerGuid: number;
    team: "a" | "b";
    commander: "human" | "rule_bot" | "soul";
    resources: { gold: number; wood: number; stone: number };
    foodUsed: number;
    foodCap: number;
  }>;
}

export function makeRtsMatchFixture(overrides: Partial<Omit<RtsMatchFixture, "clock" | "rng">> & {
  nowMs?: number;
  seed?: number;
} = {}): RtsMatchFixture {
  const ids = new DeterministicIdFactory("00000000-0000-4000-8000");
  return {
    matchId: overrides.matchId ?? ids.next(),
    epoch: overrides.epoch ?? 1,
    version: overrides.version ?? 0,
    status: overrides.status ?? "active",
    simulationRevision: overrides.simulationRevision ?? RTS_BLUEPRINT_REVISION,
    arenaId: overrides.arenaId ?? ARENAS[1]!.id,
    clock: new ManualClock(overrides.nowMs ?? 1_000_000),
    rng: new SeededRng(overrides.seed ?? 0xA1_4D_4D_4F),
    participants: overrides.participants ?? [
      {
        playerGuid: 42,
        team: "a",
        commander: "human",
        resources: { ...STARTER_RESOURCES },
        foodUsed: 3,
        foodCap: STARTER_FOOD_CAP,
      },
      {
        playerGuid: 84,
        team: "b",
        commander: "rule_bot",
        resources: { ...STARTER_RESOURCES },
        foodUsed: 3,
        foodCap: STARTER_FOOD_CAP,
      },
    ],
  };
}

export function makeRtsCommandFixture(overrides: Partial<{
  commandId: string;
  matchId: string;
  epoch: number;
  expectedVersion: number;
  actorGuid: number;
  type: string;
  payload: Record<string, unknown>;
}> = {}) {
  return {
    commandId: overrides.commandId ?? "00000000-0000-4000-8000-000000000099",
    matchId: overrides.matchId ?? "00000000-0000-4000-8000-000000000001",
    epoch: overrides.epoch ?? 1,
    expectedVersion: overrides.expectedVersion ?? 0,
    actorGuid: overrides.actorGuid ?? 42,
    type: overrides.type ?? "train",
    payload: overrides.payload ?? { buildingId: "town-hall-a", unit: "worker" },
  };
}

export const FIXTURE_MATCH_ID = "11111111-1111-4111-8111-111111111111";
export const FIXTURE_ACTOR_A = "player:fixture-a";
export const FIXTURE_ACTOR_B = "player:fixture-b";

export interface SimulationFixture {
  clock: ManualClock;
  state: SimulationState;
  actorA: string;
  actorB: string;
}

export function makeSimulationFixture(overrides: {
  matchId?: string;
  seed?: number;
  nowMs?: number;
  actorA?: string;
  actorB?: string;
  solo?: boolean;
} = {}): SimulationFixture {
  const nowMs = overrides.nowMs ?? 1_700_000_000_000;
  const actorA = overrides.actorA ?? FIXTURE_ACTOR_A;
  const actorB = overrides.actorB ?? (overrides.solo ? "rule:fixture-b" : FIXTURE_ACTOR_B);
  const participants: ParticipantState[] = [
    { actorId: actorA, teamId: "team_a", commanderType: "human", result: "pending" },
    {
      actorId: actorB,
      teamId: "team_b",
      commanderType: overrides.solo ? "rule_bot" : "human",
      result: "pending",
    },
  ];
  const clock = new ManualClock(nowMs);
  return {
    clock,
    actorA,
    actorB,
    state: createSimulation({
      matchId: overrides.matchId ?? FIXTURE_MATCH_ID,
      mode: overrides.solo ? "solo" : "pvp",
      seed: overrides.seed ?? 0x5eed,
      nowMs,
      participants,
    }),
  };
}

export function entitiesFor(
  state: SimulationState,
  teamId: TeamId,
  predicate: (entity: SimulationEntity) => boolean = () => true,
): SimulationEntity[] {
  return Object.values(state.entities)
    .filter((entity) => entity.teamId === teamId && predicate(entity))
    .sort((a, b) => a.id.localeCompare(b.id));
}

export function firstEntity(
  state: SimulationState,
  teamId: TeamId,
  predicate: (entity: SimulationEntity) => boolean,
): SimulationEntity {
  const entity = entitiesFor(state, teamId, predicate)[0];
  if (!entity) throw new Error(`fixture entity not found for ${teamId}`);
  return entity;
}

export function fundTeam(state: SimulationState, teamId: TeamId, amount = 10_000): void {
  state.teams[teamId].resources = { gold: amount, wood: amount, stone: amount };
}

export function placeInRange(attacker: SimulationEntity, target: SimulationEntity, range = 1): void {
  attacker.position = { x: target.position.x - range, y: target.position.y };
}

export function stableStateJson(state: SimulationState): string {
  return JSON.stringify(state);
}
