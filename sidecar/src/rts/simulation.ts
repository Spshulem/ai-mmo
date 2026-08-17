import {
  RTS_BLUEPRINT_REVISION,
  RTS_V2_LIMITS,
  RTS_V2_START,
  V2_BUILDINGS,
  V2_RESOURCE_NODES,
  V2_UNITS,
  V2_UPGRADES,
  emptyResources,
  type BuildingKind,
  type ResourceAmounts,
  type ResourceKind,
  type ResourceNodeKind,
  type UnitKind,
  type UpgradeKind,
} from "./blueprints.ts";
import { SeededRng } from "./testing.ts";

export type MatchMode = "solo" | "pvp";
export type MatchStatus =
  | "pending"
  | "provisioning"
  | "active"
  | "finishing"
  | "completed"
  | "expired"
  | "aborted"
  | "recovering";
export type CommanderType = "human" | "rule_bot" | "soul_agent";
export type TeamId = "team_a" | "team_b";

export interface Position {
  x: number;
  y: number;
}

export interface ParticipantState {
  actorId: string;
  teamId: TeamId;
  commanderType: CommanderType;
  soulId?: number | null;
  result: "pending" | "won" | "lost" | "draw";
}

export interface TeamState {
  id: TeamId;
  resources: ResourceAmounts;
  foodUsed: number;
  foodReserved: number;
  foodCap: number;
  upgrades: Record<UpgradeKind, number>;
}

export interface EntityOrder {
  type: "idle" | "move" | "gather" | "attack";
  targetEntityId?: string;
  targetPosition?: Position;
}

export interface SimulationEntity {
  id: string;
  category: "unit" | "building" | "resource_node";
  blueprintId: UnitKind | BuildingKind | ResourceNodeKind;
  blueprintRevision: typeof RTS_BLUEPRINT_REVISION;
  teamId: TeamId | null;
  ownerId: string | null;
  position: Position;
  health: number;
  maxHealth: number;
  state: "constructing" | "active" | "dead" | "depleted";
  primary: boolean;
  group: number | null;
  cooldownUntilMs: number;
  lastActionAtMs: number;
  order: EntityOrder;
  carrying: { resource: ResourceKind | null; amount: number };
  remaining: number | null;
}

export type QueueKind = "build" | "train" | "upgrade";

export interface ProductionQueueItem {
  id: string;
  kind: QueueKind;
  teamId: TeamId;
  actorId: string;
  sourceEntityId: string;
  targetEntityId: string | null;
  blueprintId: UnitKind | BuildingKind | UpgradeKind;
  position: Position | null;
  cost: ResourceAmounts;
  foodReservation: number;
  startedAtMs: number;
  completesAtMs: number;
  status: "pending" | "completed" | "cancelled";
}

export interface SimulationEvent {
  sequence: number;
  type: string;
  atMs: number;
  actorId: string | null;
  entityId: string | null;
  payload: Record<string, unknown>;
}

export interface SimulationState {
  simulationRevision: typeof RTS_BLUEPRINT_REVISION;
  matchId: string;
  mode: MatchMode;
  status: MatchStatus;
  epoch: number;
  stateVersion: number;
  arenaId: number;
  arenaRevision: string;
  difficulty: "easy" | "normal" | "hard";
  seed: number;
  rngState: number;
  createdAtMs: number;
  startedAtMs: number | null;
  timeoutAtMs: number | null;
  finishedAtMs: number | null;
  winnerTeamId: TeamId | null;
  finishReason: string | null;
  participants: Record<string, ParticipantState>;
  teams: Record<TeamId, TeamState>;
  entities: Record<string, SimulationEntity>;
  queues: Record<string, ProductionQueueItem>;
  nextEntityOrdinal: number;
  nextQueueOrdinal: number;
  nextEventSequence: number;
}

export type RtsIntent =
  | { type: "assign_workers"; worker_ids: string[]; resource_node_id: string }
  | { type: "move"; entity_ids: string[]; x: number; y: number }
  | { type: "attack"; entity_ids: string[]; target_id: string }
  | { type: "stop"; entity_ids: string[] }
  | { type: "build"; worker_id: string; building_type: BuildingKind; x: number; y: number }
  | { type: "train"; building_id: string; unit_type: UnitKind }
  | { type: "upgrade"; building_id: string; upgrade_type: UpgradeKind }
  | { type: "cancel"; queue_id: string }
  | { type: "set_group"; entity_ids: string[]; group: number }
  | { type: "surrender" };

export type SimulationErrorCode =
  | "invalid_state"
  | "not_participant"
  | "not_owner"
  | "invalid_target"
  | "out_of_range"
  | "cooldown"
  | "insufficient_resources"
  | "food_cap"
  | "queue_full";

export class SimulationError extends Error {
  constructor(public readonly code: SimulationErrorCode, message: string) {
    super(message);
  }
}

export interface CreateSimulationInput {
  matchId: string;
  mode: MatchMode;
  status?: MatchStatus;
  epoch?: number;
  arenaId?: number;
  arenaRevision?: string;
  difficulty?: "easy" | "normal" | "hard";
  seed: number;
  nowMs: number;
  participants: ParticipantState[];
}

const TEAM_IDS: readonly TeamId[] = ["team_a", "team_b"];
const RESOURCE_KINDS: readonly ResourceKind[] = ["gold", "wood", "stone"];

function zeroUpgrades(): Record<UpgradeKind, number> {
  return { attack: 0, armor: 0, gathering: 0, capacity: 0, tower: 0 };
}

function clampCoordinate(value: number): number {
  if (!Number.isFinite(value)) throw new SimulationError("invalid_target", "coordinate must be finite");
  return Math.max(RTS_V2_LIMITS.arenaMin, Math.min(RTS_V2_LIMITS.arenaMax, value));
}

function normalizePosition(position: Position): Position {
  return { x: clampCoordinate(position.x), y: clampCoordinate(position.y) };
}

function distance(a: Position, b: Position): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function actorTeam(state: SimulationState, actorId: string): TeamId {
  const participant = state.participants[actorId];
  if (!participant) throw new SimulationError("not_participant", "actor is not a match participant");
  return participant.teamId;
}

function ownedActiveEntity(
  state: SimulationState,
  actorId: string,
  entityId: string,
): SimulationEntity {
  const entity = state.entities[entityId];
  if (!entity || entity.state === "dead" || entity.state === "depleted") {
    throw new SimulationError("invalid_target", "entity is not active");
  }
  if (entity.teamId !== actorTeam(state, actorId)) {
    throw new SimulationError("not_owner", "entity is not owned by the actor's team");
  }
  return entity;
}

function copyCost(cost: ResourceAmounts): ResourceAmounts {
  return { gold: cost.gold, wood: cost.wood, stone: cost.stone };
}

function canAfford(resources: ResourceAmounts, cost: ResourceAmounts): boolean {
  return RESOURCE_KINDS.every((kind) => resources[kind] >= cost[kind]);
}

function charge(team: TeamState, cost: ResourceAmounts): void {
  if (!canAfford(team.resources, cost)) {
    throw new SimulationError("insufficient_resources", "the team lacks required resources");
  }
  for (const kind of RESOURCE_KINDS) team.resources[kind] -= cost[kind];
}

function refund(team: TeamState, cost: ResourceAmounts): void {
  for (const kind of RESOURCE_KINDS) team.resources[kind] += cost[kind];
}

function entityId(state: SimulationState): string {
  state.nextEntityOrdinal += 1;
  return `${state.matchId}:entity:${state.nextEntityOrdinal}`;
}

function queueId(state: SimulationState): string {
  state.nextQueueOrdinal += 1;
  return `${state.matchId}:queue:${state.nextQueueOrdinal}`;
}

function emit(
  state: SimulationState,
  type: string,
  atMs: number,
  actorId: string | null,
  entityIdValue: string | null,
  payload: Record<string, unknown> = {},
): SimulationEvent {
  state.nextEventSequence += 1;
  return {
    sequence: state.nextEventSequence,
    type,
    atMs,
    actorId,
    entityId: entityIdValue,
    payload,
  };
}

function unitEntity(
  state: SimulationState,
  teamId: TeamId,
  ownerId: string,
  kind: UnitKind,
  position: Position,
  nowMs: number,
): SimulationEntity {
  const blueprint = V2_UNITS[kind];
  return {
    id: entityId(state), category: "unit", blueprintId: kind,
    blueprintRevision: RTS_BLUEPRINT_REVISION, teamId, ownerId,
    position: normalizePosition(position), health: blueprint.maxHealth,
    maxHealth: blueprint.maxHealth, state: "active", primary: false,
    group: null, cooldownUntilMs: 0, lastActionAtMs: nowMs,
    order: { type: "idle" }, carrying: { resource: null, amount: 0 },
    remaining: null,
  };
}

function buildingEntity(
  state: SimulationState,
  teamId: TeamId,
  ownerId: string,
  kind: BuildingKind,
  position: Position,
  nowMs: number,
  active: boolean,
  primary = false,
): SimulationEntity {
  const blueprint = V2_BUILDINGS[kind];
  return {
    id: entityId(state), category: "building", blueprintId: kind,
    blueprintRevision: RTS_BLUEPRINT_REVISION, teamId, ownerId,
    position: normalizePosition(position), health: blueprint.maxHealth,
    maxHealth: blueprint.maxHealth, state: active ? "active" : "constructing",
    primary, group: null, cooldownUntilMs: 0, lastActionAtMs: nowMs,
    order: { type: "idle" }, carrying: { resource: null, amount: 0 },
    remaining: null,
  };
}

function resourceEntity(
  state: SimulationState,
  kind: ResourceNodeKind,
  position: Position,
  nowMs: number,
): SimulationEntity {
  const blueprint = V2_RESOURCE_NODES[kind];
  return {
    id: entityId(state), category: "resource_node", blueprintId: kind,
    blueprintRevision: RTS_BLUEPRINT_REVISION, teamId: null, ownerId: null,
    position: normalizePosition(position), health: 1, maxHealth: 1,
    state: "active", primary: false, group: null, cooldownUntilMs: 0,
    lastActionAtMs: nowMs, order: { type: "idle" },
    carrying: { resource: null, amount: 0 }, remaining: blueprint.capacity,
  };
}

function teamOwner(state: SimulationState, teamId: TeamId): string {
  const participant = Object.values(state.participants)
    .filter((candidate) => candidate.teamId === teamId)
    .sort((a, b) => a.actorId.localeCompare(b.actorId))[0];
  if (!participant) throw new Error(`missing participant for ${teamId}`);
  return participant.actorId;
}

function seedWorld(state: SimulationState, nowMs: number): void {
  if (Object.keys(state.entities).length > 0) return;
  for (const teamId of TEAM_IDS) {
    const ownerId = teamOwner(state, teamId);
    const baseX = teamId === "team_a" ? -80 : 80;
    const direction = teamId === "team_a" ? 1 : -1;
    const hall = buildingEntity(state, teamId, ownerId, "town_hall", { x: baseX, y: 0 }, nowMs, true, true);
    state.entities[hall.id] = hall;
    for (let index = 0; index < RTS_V2_START.workers; index += 1) {
      const worker = unitEntity(
        state, teamId, ownerId, "worker",
        { x: baseX + direction * 5, y: (index - 1) * 4 }, nowMs,
      );
      state.entities[worker.id] = worker;
    }
  }

  const nodes: Array<[ResourceNodeKind, Position]> = [
    ["gold_mine", { x: -45, y: -25 }], ["tree", { x: -45, y: 0 }],
    ["stone_deposit", { x: -45, y: 25 }], ["gold_mine", { x: 45, y: 25 }],
    ["tree", { x: 45, y: 0 }], ["stone_deposit", { x: 45, y: -25 }],
  ];
  for (const [kind, position] of nodes) {
    const node = resourceEntity(state, kind, position, nowMs);
    state.entities[node.id] = node;
  }
}

export function createSimulation(input: CreateSimulationInput): SimulationState {
  const participants = Object.fromEntries(input.participants.map((participant) => [
    participant.actorId,
    { ...participant },
  ]));
  const state: SimulationState = {
    simulationRevision: RTS_BLUEPRINT_REVISION,
    matchId: input.matchId,
    mode: input.mode,
    status: input.status ?? "active",
    epoch: input.epoch ?? 1,
    stateVersion: 0,
    arenaId: input.arenaId ?? 1,
    arenaRevision: input.arenaRevision ?? "arena-v1",
    difficulty: input.difficulty ?? "normal",
    seed: input.seed,
    rngState: (input.seed >>> 0) || 0x6d2b79f5,
    createdAtMs: input.nowMs,
    startedAtMs: null,
    timeoutAtMs: null,
    finishedAtMs: null,
    winnerTeamId: null,
    finishReason: null,
    participants,
    teams: {
      team_a: {
        id: "team_a", resources: copyCost(RTS_V2_START.resources),
        foodUsed: RTS_V2_START.workers, foodReserved: 0,
        foodCap: RTS_V2_START.foodCap, upgrades: zeroUpgrades(),
      },
      team_b: {
        id: "team_b", resources: copyCost(RTS_V2_START.resources),
        foodUsed: RTS_V2_START.workers, foodReserved: 0,
        foodCap: RTS_V2_START.foodCap, upgrades: zeroUpgrades(),
      },
    },
    entities: {}, queues: {}, nextEntityOrdinal: 0, nextQueueOrdinal: 0,
    nextEventSequence: 0,
  };
  if (state.status === "active") activateSimulation(state, input.nowMs);
  return state;
}

export function activateSimulation(state: SimulationState, nowMs: number): SimulationEvent[] {
  if (state.status !== "pending" && state.status !== "provisioning" && state.status !== "active") {
    throw new SimulationError("invalid_state", "match cannot be activated from its current state");
  }
  const wasActive = state.status === "active" && state.startedAtMs !== null;
  if (wasActive) return [];
  state.status = "active";
  state.startedAtMs = nowMs;
  state.timeoutAtMs = nowMs + RTS_V2_LIMITS.maxMatchDurationMs;
  // Seed once. A Playerbots runtime may have already materialized the logical
  // entities before a recovering/provisioning match receives its active lease.
  if (Object.keys(state.entities).length === 0) seedWorld(state, nowMs);
  return [emit(state, "match_started", nowMs, null, null, { epoch: state.epoch })];
}

export function prepareSimulation(state: SimulationState, nowMs: number): SimulationEvent[] {
  if (state.status !== "pending" && state.status !== "provisioning") {
    throw new SimulationError("invalid_state", "only pending or provisioning matches can be prepared");
  }
  if (Object.keys(state.entities).length > 0) return [];
  seedWorld(state, nowMs);
  return [emit(state, "match_prepared", nowMs, null, null, { epoch: state.epoch })];
}

function activeTeamEntities(state: SimulationState, teamId: TeamId, category?: SimulationEntity["category"]): SimulationEntity[] {
  return Object.values(state.entities).filter((entity) =>
    entity.teamId === teamId && entity.state === "active" && (!category || entity.category === category));
}

function assertActive(state: SimulationState): void {
  if (state.status !== "active") throw new SimulationError("invalid_state", "match is not active");
}

function queueDepth(state: SimulationState, sourceEntityId: string): number {
  return Object.values(state.queues).filter((item) =>
    item.sourceEntityId === sourceEntityId && item.status === "pending").length;
}

function queueItem(
  state: SimulationState,
  input: Omit<ProductionQueueItem, "id" | "status">,
): ProductionQueueItem {
  return { ...input, id: queueId(state), status: "pending" };
}

function depositCarried(state: SimulationState, worker: SimulationEntity): number {
  if (!worker.teamId || !worker.carrying.resource || worker.carrying.amount <= 0) return 0;
  const amount = worker.carrying.amount;
  state.teams[worker.teamId].resources[worker.carrying.resource] += amount;
  worker.carrying = { resource: null, amount: 0 };
  return amount;
}

function completeQueues(state: SimulationState, nowMs: number): SimulationEvent[] {
  const events: SimulationEvent[] = [];
  const pending = Object.values(state.queues)
    .filter((item) => item.status === "pending" && item.completesAtMs <= nowMs)
    .sort((a, b) => a.completesAtMs - b.completesAtMs || a.id.localeCompare(b.id));
  for (const item of pending) {
    const team = state.teams[item.teamId];
    const source = state.entities[item.sourceEntityId];
    if (!source || source.state === "dead") {
      item.status = "cancelled";
      refund(team, item.cost);
      team.foodReserved = Math.max(0, team.foodReserved - item.foodReservation);
      if (item.kind === "build" && item.targetEntityId && state.entities[item.targetEntityId]) {
        state.entities[item.targetEntityId].state = "dead";
      }
      events.push(emit(state, "queue_cancelled", nowMs, item.actorId, item.sourceEntityId, { queue_id: item.id, reason: "source_destroyed" }));
      continue;
    }
    item.status = "completed";
    if (item.kind === "build") {
      const building = item.targetEntityId ? state.entities[item.targetEntityId] : undefined;
      if (!building || building.state !== "constructing") continue;
      building.state = "active";
      building.lastActionAtMs = nowMs;
      const bp = V2_BUILDINGS[building.blueprintId as BuildingKind];
      team.foodCap += bp.foodCapBonus;
      events.push(emit(state, "building_completed", nowMs, item.actorId, building.id, { building_type: building.blueprintId }));
    } else if (item.kind === "train") {
      const kind = item.blueprintId as UnitKind;
      const sourcePosition = source.position;
      const unit = unitEntity(state, item.teamId, item.actorId, kind, {
        x: sourcePosition.x + (item.teamId === "team_a" ? 3 : -3),
        y: sourcePosition.y,
      }, nowMs);
      state.entities[unit.id] = unit;
      team.foodReserved = Math.max(0, team.foodReserved - item.foodReservation);
      team.foodUsed += item.foodReservation;
      events.push(emit(state, "unit_trained", nowMs, item.actorId, unit.id, { unit_type: kind, queue_id: item.id }));
    } else {
      const kind = item.blueprintId as UpgradeKind;
      team.upgrades[kind] += 1;
      if (kind === "capacity") team.foodCap += V2_UPGRADES.capacity.effectPerLevel;
      events.push(emit(state, "upgrade_completed", nowMs, item.actorId, source.id, { upgrade_type: kind, level: team.upgrades[kind] }));
    }
  }
  return events;
}

function processGathering(state: SimulationState, nowMs: number): SimulationEvent[] {
  const events: SimulationEvent[] = [];
  const workers = Object.values(state.entities)
    .filter((entity) => entity.category === "unit" && entity.blueprintId === "worker" && entity.state === "active" && entity.order.type === "gather")
    .sort((a, b) => a.id.localeCompare(b.id));
  for (const worker of workers) {
    const targetId = worker.order.targetEntityId;
    const node = targetId ? state.entities[targetId] : undefined;
    if (!node || node.category !== "resource_node" || node.state !== "active" || node.remaining === null || node.remaining <= 0) {
      worker.order = { type: "idle" };
      continue;
    }
    const bp = V2_RESOURCE_NODES[node.blueprintId as ResourceNodeKind];
    const cycles = Math.min(240, Math.floor((nowMs - worker.lastActionAtMs) / bp.gatherIntervalMs));
    if (cycles <= 0) continue;
    const team = state.teams[worker.teamId as TeamId];
    const multiplier = 1 + team.upgrades.gathering * V2_UPGRADES.gathering.effectPerLevel;
    const perCycle = Math.max(1, Math.floor(bp.gatherAmount * multiplier));
    let deposited = 0;
    let harvested = 0;
    for (let cycle = 0; cycle < cycles && node.remaining > 0; cycle += 1) {
      if (worker.carrying.amount >= bp.carryCapacity) deposited += depositCarried(state, worker);
      const availableCarry = bp.carryCapacity - worker.carrying.amount;
      const amount = Math.min(perCycle, availableCarry, node.remaining);
      if (amount <= 0) continue;
      worker.carrying.resource = bp.resource;
      worker.carrying.amount += amount;
      node.remaining -= amount;
      harvested += amount;
      if (worker.carrying.amount >= bp.carryCapacity || node.remaining === 0) {
        deposited += depositCarried(state, worker);
      }
    }
    worker.lastActionAtMs += cycles * bp.gatherIntervalMs;
    if (node.remaining <= 0) {
      node.remaining = 0;
      node.state = "depleted";
      worker.order = { type: "idle" };
      events.push(emit(state, "resource_depleted", nowMs, worker.ownerId, node.id, { resource: bp.resource }));
    }
    if (harvested > 0) events.push(emit(state, "resources_gathered", nowMs, worker.ownerId, worker.id, {
      resource: bp.resource, harvested, deposited, node_id: node.id,
    }));
  }
  return events;
}

function nextDamage(state: SimulationState, baseDamage: number): number {
  const rng = new SeededRng(state.rngState);
  const factor = 0.9 + rng.next() * 0.2;
  state.rngState = rng.state;
  return Math.max(1, Math.floor(baseDamage * factor));
}

function finishMatch(
  state: SimulationState,
  winnerTeamId: TeamId | null,
  reason: string,
  nowMs: number,
): SimulationEvent {
  state.status = "completed";
  state.finishedAtMs = nowMs;
  state.winnerTeamId = winnerTeamId;
  state.finishReason = reason;
  for (const participant of Object.values(state.participants)) {
    participant.result = winnerTeamId === null ? "draw" : participant.teamId === winnerTeamId ? "won" : "lost";
  }
  return emit(state, "match_completed", nowMs, null, null, { winner_team_id: winnerTeamId, reason });
}

function damageEntity(
  state: SimulationState,
  attacker: SimulationEntity,
  target: SimulationEntity,
  baseDamage: number,
  nowMs: number,
): SimulationEvent[] {
  if (!attacker.teamId || !target.teamId) return [];
  const attackLevel = state.teams[attacker.teamId].upgrades[attacker.category === "building" ? "tower" : "attack"];
  const attackEffect = attacker.category === "building" ? V2_UPGRADES.tower.effectPerLevel : V2_UPGRADES.attack.effectPerLevel;
  const armorLevel = state.teams[target.teamId].upgrades.armor;
  const raw = nextDamage(state, baseDamage * (1 + attackLevel * attackEffect));
  const damage = Math.max(1, Math.floor(raw * (1 - armorLevel * V2_UPGRADES.armor.effectPerLevel)));
  target.health = Math.max(0, target.health - damage);
  const events = [emit(state, "entity_damaged", nowMs, attacker.ownerId, target.id, {
    attacker_id: attacker.id, damage, health: target.health,
  })];
  if (target.health > 0) return events;

  target.state = "dead";
  target.order = { type: "idle" };
  if (target.category === "unit") {
    const bp = V2_UNITS[target.blueprintId as UnitKind];
    state.teams[target.teamId].foodUsed = Math.max(0, state.teams[target.teamId].foodUsed - bp.food);
  } else if (target.category === "building" && !target.primary) {
    const bp = V2_BUILDINGS[target.blueprintId as BuildingKind];
    const targetTeam = state.teams[target.teamId];
    targetTeam.foodCap = Math.max(
      targetTeam.foodUsed + targetTeam.foodReserved,
      targetTeam.foodCap - bp.foodCapBonus,
    );
  }
  events.push(emit(state, "entity_destroyed", nowMs, attacker.ownerId, target.id, { attacker_id: attacker.id }));
  if (target.category === "building" && target.primary) {
    events.push(finishMatch(state, attacker.teamId, "primary_town_hall_destroyed", nowMs));
  }
  return events;
}

function processDefensiveBuildings(state: SimulationState, nowMs: number): SimulationEvent[] {
  const events: SimulationEvent[] = [];
  const buildings = Object.values(state.entities)
    .filter((entity) => entity.category === "building" && entity.state === "active")
    .sort((a, b) => a.id.localeCompare(b.id));
  for (const building of buildings) {
    if (state.status !== "active" || !building.teamId) break;
    const kind = building.blueprintId as BuildingKind;
    if (kind === "tower") {
      const bp = V2_BUILDINGS.tower;
      if (building.cooldownUntilMs > nowMs) continue;
      const target = Object.values(state.entities)
        .filter((entity) => entity.teamId && entity.teamId !== building.teamId && entity.state === "active" && entity.category !== "resource_node")
        .map((entity) => ({ entity, range: distance(building.position, entity.position) }))
        .filter((candidate) => candidate.range <= bp.attackRange)
        .sort((a, b) => a.range - b.range || a.entity.id.localeCompare(b.entity.id))[0]?.entity;
      if (target) {
        building.cooldownUntilMs = nowMs + bp.attackCooldownMs;
        events.push(...damageEntity(state, building, target, bp.attackDamage, nowMs));
      }
    } else if (kind === "shrine" && nowMs - building.lastActionAtMs >= 5_000) {
      building.lastActionAtMs = nowMs;
      for (const entity of activeTeamEntities(state, building.teamId, "unit")) {
        if (distance(building.position, entity.position) <= 20 && entity.health < entity.maxHealth) {
          const healed = Math.min(8, entity.maxHealth - entity.health);
          entity.health += healed;
          events.push(emit(state, "entity_healed", nowMs, building.ownerId, entity.id, { shrine_id: building.id, healed }));
        }
      }
    }
  }
  return events;
}

function timeoutWinner(state: SimulationState): TeamId {
  const score = (teamId: TeamId): number => {
    const health = activeTeamEntities(state, teamId).reduce((sum, entity) => sum + entity.health, 0);
    const resources = Object.values(state.teams[teamId].resources).reduce((sum, value) => sum + value, 0);
    const upgrades = Object.values(state.teams[teamId].upgrades).reduce((sum, value) => sum + value, 0);
    return health * 100 + resources * 10 + upgrades;
  };
  const a = score("team_a");
  const b = score("team_b");
  if (a !== b) return a > b ? "team_a" : "team_b";
  const rng = new SeededRng(state.rngState);
  const winner = rng.next() < 0.5 ? "team_a" : "team_b";
  state.rngState = rng.state;
  return winner;
}

export function advanceSimulation(state: SimulationState, nowMs: number): SimulationEvent[] {
  if (state.status !== "active") return [];
  if (state.startedAtMs !== null && nowMs < state.startedAtMs) {
    throw new Error("simulation clock moved backwards");
  }
  const events = [
    ...completeQueues(state, nowMs),
    ...processGathering(state, nowMs),
    ...processDefensiveBuildings(state, nowMs),
  ];
  if (state.status === "active" && state.timeoutAtMs !== null && nowMs >= state.timeoutAtMs) {
    events.push(finishMatch(state, timeoutWinner(state), "timeout_tiebreak", nowMs));
  }
  return events;
}

function ensureEntityList(entityIds: string[]): void {
  if (entityIds.length < 1 || entityIds.length > RTS_V2_LIMITS.maxUnitsPerTeam || new Set(entityIds).size !== entityIds.length) {
    throw new SimulationError("invalid_target", "entity list must be unique and bounded");
  }
}

export function applyIntent(
  state: SimulationState,
  actorId: string,
  intent: RtsIntent,
  nowMs: number,
): SimulationEvent[] {
  assertActive(state);
  const teamId = actorTeam(state, actorId);
  const team = state.teams[teamId];
  const events: SimulationEvent[] = [];

  if (intent.type === "assign_workers") {
    ensureEntityList(intent.worker_ids);
    const node = state.entities[intent.resource_node_id];
    if (!node || node.category !== "resource_node" || node.state !== "active" || node.remaining === null || node.remaining <= 0) {
      throw new SimulationError("invalid_target", "resource node is unavailable");
    }
    for (const id of intent.worker_ids) {
      const worker = ownedActiveEntity(state, actorId, id);
      if (worker.category !== "unit" || worker.blueprintId !== "worker") {
        throw new SimulationError("invalid_target", "only workers can gather");
      }
      if (distance(worker.position, node.position) > RTS_V2_LIMITS.gatherAssignmentRange) {
        throw new SimulationError("out_of_range", "resource node is outside assignment range");
      }
      depositCarried(state, worker);
      worker.order = { type: "gather", targetEntityId: node.id };
      worker.lastActionAtMs = nowMs;
    }
    events.push(emit(state, "workers_assigned", nowMs, actorId, node.id, { worker_ids: intent.worker_ids }));
  } else if (intent.type === "move") {
    ensureEntityList(intent.entity_ids);
    const target = normalizePosition({ x: intent.x, y: intent.y });
    for (const id of intent.entity_ids) {
      const entity = ownedActiveEntity(state, actorId, id);
      if (entity.category !== "unit") throw new SimulationError("invalid_target", "only units can move");
      entity.position = { ...target };
      entity.order = { type: "move", targetPosition: { ...target } };
    }
    events.push(emit(state, "units_moved", nowMs, actorId, null, { entity_ids: intent.entity_ids, target }));
  } else if (intent.type === "attack") {
    ensureEntityList(intent.entity_ids);
    const target = state.entities[intent.target_id];
    if (!target || !target.teamId || target.teamId === teamId || target.state !== "active" || target.category === "resource_node") {
      throw new SimulationError("invalid_target", "attack target must be a live enemy entity");
    }
    for (const id of [...intent.entity_ids].sort()) {
      if (state.status !== "active" || target.state !== "active") break;
      const attacker = ownedActiveEntity(state, actorId, id);
      if (attacker.category !== "unit") throw new SimulationError("invalid_target", "only units can receive attack commands");
      const bp = V2_UNITS[attacker.blueprintId as UnitKind];
      if (distance(attacker.position, target.position) > bp.attackRange) {
        throw new SimulationError("out_of_range", "target is outside attack range");
      }
      if (attacker.cooldownUntilMs > nowMs) throw new SimulationError("cooldown", "attacker is on cooldown");
      attacker.order = { type: "attack", targetEntityId: target.id };
      attacker.cooldownUntilMs = nowMs + bp.attackCooldownMs;
      events.push(...damageEntity(state, attacker, target, bp.attackDamage, nowMs));
    }
  } else if (intent.type === "stop") {
    ensureEntityList(intent.entity_ids);
    for (const id of intent.entity_ids) ownedActiveEntity(state, actorId, id).order = { type: "idle" };
    events.push(emit(state, "units_stopped", nowMs, actorId, null, { entity_ids: intent.entity_ids }));
  } else if (intent.type === "build") {
    const worker = ownedActiveEntity(state, actorId, intent.worker_id);
    if (worker.category !== "unit" || worker.blueprintId !== "worker") {
      throw new SimulationError("invalid_target", "a worker is required to build");
    }
    const position = normalizePosition({ x: intent.x, y: intent.y });
    if (distance(worker.position, position) > RTS_V2_LIMITS.buildRange) {
      throw new SimulationError("out_of_range", "build position is outside worker range");
    }
    const buildingCount = Object.values(state.entities).filter((entity) =>
      entity.teamId === teamId && entity.category === "building" && entity.state !== "dead").length;
    if (buildingCount >= RTS_V2_LIMITS.maxBuildingsPerTeam) throw new SimulationError("queue_full", "building limit reached");
    if (!activeTeamEntities(state, teamId, "building").some((entity) => entity.blueprintId === "town_hall")) {
      throw new SimulationError("invalid_state", "an active town hall is required");
    }
    const bp = V2_BUILDINGS[intent.building_type];
    charge(team, bp.cost);
    const building = buildingEntity(state, teamId, actorId, intent.building_type, position, nowMs, false);
    state.entities[building.id] = building;
    const item = queueItem(state, {
      kind: "build", teamId, actorId, sourceEntityId: worker.id,
      targetEntityId: building.id, blueprintId: intent.building_type,
      position, cost: copyCost(bp.cost), foodReservation: 0,
      startedAtMs: nowMs, completesAtMs: nowMs + bp.buildMs,
    });
    state.queues[item.id] = item;
    worker.order = { type: "idle" };
    events.push(emit(state, "building_queued", nowMs, actorId, building.id, { queue_id: item.id, building_type: intent.building_type, completes_at_ms: item.completesAtMs }));
  } else if (intent.type === "train") {
    const building = ownedActiveEntity(state, actorId, intent.building_id);
    if (building.category !== "building") throw new SimulationError("invalid_target", "training requires a building");
    const bp = V2_UNITS[intent.unit_type];
    if (!(bp.trainedAt as readonly BuildingKind[]).includes(building.blueprintId as BuildingKind)) {
      throw new SimulationError("invalid_target", "unit cannot be trained at this building");
    }
    const sourceBp = V2_BUILDINGS[building.blueprintId as BuildingKind];
    if (queueDepth(state, building.id) >= sourceBp.maxQueue) throw new SimulationError("queue_full", "production queue is full");
    const unitCount = Object.values(state.entities).filter((entity) =>
      entity.teamId === teamId && entity.category === "unit" && entity.state !== "dead").length;
    const pendingUnits = Object.values(state.queues).filter((item) => item.teamId === teamId && item.kind === "train" && item.status === "pending").length;
    if (unitCount + pendingUnits >= RTS_V2_LIMITS.maxUnitsPerTeam) throw new SimulationError("queue_full", "unit limit reached");
    if (team.foodUsed + team.foodReserved + bp.food > team.foodCap) throw new SimulationError("food_cap", "not enough food capacity");
    charge(team, bp.cost);
    team.foodReserved += bp.food;
    const item = queueItem(state, {
      kind: "train", teamId, actorId, sourceEntityId: building.id,
      targetEntityId: null, blueprintId: intent.unit_type, position: null,
      cost: copyCost(bp.cost), foodReservation: bp.food,
      startedAtMs: nowMs, completesAtMs: nowMs + bp.trainMs,
    });
    state.queues[item.id] = item;
    events.push(emit(state, "unit_queued", nowMs, actorId, building.id, { queue_id: item.id, unit_type: intent.unit_type, completes_at_ms: item.completesAtMs }));
  } else if (intent.type === "upgrade") {
    const building = ownedActiveEntity(state, actorId, intent.building_id);
    if (building.category !== "building") throw new SimulationError("invalid_target", "research requires a building");
    const bp = V2_UPGRADES[intent.upgrade_type];
    if (!(bp.researchedAt as readonly BuildingKind[]).includes(building.blueprintId as BuildingKind)) {
      throw new SimulationError("invalid_target", "upgrade cannot be researched at this building");
    }
    if (team.upgrades[intent.upgrade_type] >= bp.maxLevel) throw new SimulationError("invalid_state", "upgrade is already at maximum level");
    const pendingSame = Object.values(state.queues).some((item) => item.teamId === teamId && item.kind === "upgrade" && item.blueprintId === intent.upgrade_type && item.status === "pending");
    if (pendingSame) throw new SimulationError("queue_full", "upgrade is already queued");
    const sourceBp = V2_BUILDINGS[building.blueprintId as BuildingKind];
    if (queueDepth(state, building.id) >= sourceBp.maxQueue) throw new SimulationError("queue_full", "research queue is full");
    charge(team, bp.cost);
    const item = queueItem(state, {
      kind: "upgrade", teamId, actorId, sourceEntityId: building.id,
      targetEntityId: null, blueprintId: intent.upgrade_type, position: null,
      cost: copyCost(bp.cost), foodReservation: 0,
      startedAtMs: nowMs, completesAtMs: nowMs + bp.researchMs,
    });
    state.queues[item.id] = item;
    events.push(emit(state, "upgrade_queued", nowMs, actorId, building.id, { queue_id: item.id, upgrade_type: intent.upgrade_type, completes_at_ms: item.completesAtMs }));
  } else if (intent.type === "cancel") {
    const item = state.queues[intent.queue_id];
    if (!item || item.status !== "pending") throw new SimulationError("invalid_target", "queue item is not cancellable");
    if (item.teamId !== teamId) throw new SimulationError("not_owner", "queue item belongs to another team");
    item.status = "cancelled";
    refund(team, item.cost);
    team.foodReserved = Math.max(0, team.foodReserved - item.foodReservation);
    if (item.kind === "build" && item.targetEntityId) state.entities[item.targetEntityId].state = "dead";
    events.push(emit(state, "queue_cancelled", nowMs, actorId, item.sourceEntityId, { queue_id: item.id, reason: "requested" }));
  } else if (intent.type === "set_group") {
    ensureEntityList(intent.entity_ids);
    if (!Number.isInteger(intent.group) || intent.group < 1 || intent.group > 10) {
      throw new SimulationError("invalid_target", "group must be between 1 and 10");
    }
    for (const id of intent.entity_ids) {
      const entity = ownedActiveEntity(state, actorId, id);
      if (entity.category !== "unit") throw new SimulationError("invalid_target", "only units can join control groups");
      entity.group = intent.group;
    }
    events.push(emit(state, "group_set", nowMs, actorId, null, { entity_ids: intent.entity_ids, group: intent.group }));
  } else {
    const losingTeam = teamId;
    const winnerTeam = losingTeam === "team_a" ? "team_b" : "team_a";
    events.push(finishMatch(state, winnerTeam, "surrender", nowMs));
  }
  return events;
}

export function resourcesInvariant(state: SimulationState): boolean {
  return TEAM_IDS.every((teamId) => {
    const team = state.teams[teamId];
    return RESOURCE_KINDS.every((kind) => Number.isInteger(team.resources[kind]) && team.resources[kind] >= 0)
      && team.foodUsed >= 0
      && team.foodReserved >= 0
      && team.foodUsed + team.foodReserved <= team.foodCap;
  });
}

export function publicSnapshot(state: SimulationState): SimulationState {
  return structuredClone(state);
}

export function resourceDelta(a: ResourceAmounts, b: ResourceAmounts): ResourceAmounts {
  const result = emptyResources();
  for (const kind of RESOURCE_KINDS) result[kind] = b[kind] - a[kind];
  return result;
}
