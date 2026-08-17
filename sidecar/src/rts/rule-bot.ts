import {
  RTS_V2_LIMITS,
  V2_BUILDINGS,
  V2_UNITS,
  V2_UPGRADES,
  type BuildingKind,
  type ResourceAmounts,
  type ResourceKind,
  type UnitKind,
  type UpgradeKind,
} from "./blueprints.ts";
import type {
  CommanderContext,
  CommanderDecision,
  StrategicTacticalPolicy,
} from "./commander.ts";
import type { SimulationEntity, TeamId } from "./simulation.ts";
import type { BoundedCommanderPreferences } from "./strategy-plan.ts";
import { systemClock, type Clock } from "./testing.ts";

export const DEFAULT_COMMANDER_PREFERENCES: BoundedCommanderPreferences = Object.freeze({
  resourcePriority: Object.freeze(["wood", "gold", "stone"] as const),
  armyMix: Object.freeze({ grunt: 1, archer: 1, catapult: 1 }),
  attackThreshold: 2,
  retreatThreshold: 0,
  buildPriority: Object.freeze(["barracks"] as const),
  upgradePriority: Object.freeze(["attack"] as const),
  phaseTriggers: Object.freeze([]),
});

function affordable(resources: ResourceAmounts, cost: ResourceAmounts): boolean {
  return resources.gold >= cost.gold && resources.wood >= cost.wood && resources.stone >= cost.stone;
}

function distance(a: SimulationEntity["position"], b: SimulationEntity["position"]): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function liveTeamEntities(context: CommanderContext): SimulationEntity[] {
  return Object.values(context.snapshot.entities)
    .filter((entity) => entity.teamId === context.teamId && entity.state === "active")
    .sort((a, b) => a.id.localeCompare(b.id));
}

function enemyTeam(teamId: TeamId): TeamId {
  return teamId === "team_a" ? "team_b" : "team_a";
}

function pendingBlueprint(context: CommanderContext, blueprintId: string): boolean {
  return Object.values(context.snapshot.queues).some((item) =>
    item.teamId === context.teamId && item.status === "pending" && item.blueprintId === blueprintId);
}

function nearestNode(context: CommanderContext, worker: SimulationEntity, resource: "gold" | "wood" | "stone"): SimulationEntity | null {
  return Object.values(context.snapshot.entities)
    .filter((entity) => entity.category === "resource_node" && entity.state === "active" && entity.remaining && entity.remaining > 0)
    .filter((entity) => {
      if (entity.blueprintId === "gold_mine") return resource === "gold";
      if (entity.blueprintId === "tree") return resource === "wood";
      return resource === "stone";
    })
    .map((entity) => ({ entity, range: distance(worker.position, entity.position) }))
    .filter((candidate) => candidate.range <= RTS_V2_LIMITS.gatherAssignmentRange)
    .sort((a, b) => a.range - b.range || a.entity.id.localeCompare(b.entity.id))[0]?.entity ?? null;
}

function desiredResource(
  context: CommanderContext,
  preferences: BoundedCommanderPreferences,
): ResourceKind {
  const resources = context.snapshot.teams[context.teamId].resources;
  const target: Record<ResourceKind, number> = { gold: 250, wood: 250, stone: 150 };
  return preferences.resourcePriority.find((resource) => resources[resource] < target[resource])
    ?? preferences.resourcePriority[0]
    ?? "gold";
}

function desiredUnit(
  combatUnits: SimulationEntity[],
  preferences: BoundedCommanderPreferences,
): Exclude<UnitKind, "worker"> {
  const kinds = ["grunt", "archer", "catapult"] as const;
  const totalWeight = kinds.reduce((sum, kind) => sum + preferences.armyMix[kind], 0);
  if (totalWeight <= 0) return "grunt";
  const totalUnits = combatUnits.length;
  return kinds
    .map((kind) => {
      const current = combatUnits.filter((unit) => unit.blueprintId === kind).length;
      const desired = ((totalUnits + 1) * preferences.armyMix[kind]) / totalWeight;
      return { kind, deficit: desired - current };
    })
    .sort((a, b) => b.deficit - a.deficit || a.kind.localeCompare(b.kind))[0]!.kind;
}

function researchBuilding(
  buildings: SimulationEntity[],
  upgrade: UpgradeKind,
): SimulationEntity | null {
  const allowed = V2_UPGRADES[upgrade].researchedAt as readonly BuildingKind[];
  return buildings.find((building) => allowed.includes(building.blueprintId as BuildingKind)) ?? null;
}

export class DeterministicRuleBot implements StrategicTacticalPolicy {
  readonly kind = "rule_bot" as const;

  constructor(private readonly clock: Clock = systemClock) {}

  decide(context: CommanderContext): CommanderDecision | null {
    return this.decideWithPreferences(context, DEFAULT_COMMANDER_PREFERENCES);
  }

  decideWithPreferences(
    context: CommanderContext,
    preferences: BoundedCommanderPreferences,
  ): CommanderDecision | null {
    if (context.snapshot.status !== "active") return null;
    const entities = liveTeamEntities(context);
    const workers = entities.filter((entity) => entity.category === "unit" && entity.blueprintId === "worker");
    const combatUnits = entities.filter((entity) => entity.category === "unit" && entity.blueprintId !== "worker");
    const buildings = entities.filter((entity) => entity.category === "building");
    const team = context.snapshot.teams[context.teamId];
    const primaryEnemy = Object.values(context.snapshot.entities)
      .find((entity) => entity.teamId === enemyTeam(context.teamId) && entity.category === "building" && entity.primary && entity.state === "active");

    const ownPrimary = buildings.find((entity) => entity.primary);
    const averageHealth = combatUnits.length === 0
      ? 1
      : combatUnits.reduce((sum, unit) => sum + unit.health / unit.maxHealth, 0) / combatUnits.length;
    if (ownPrimary && combatUnits.length > 0 && averageHealth <= preferences.retreatThreshold) {
      return {
        intent: {
          type: "move",
          entity_ids: combatUnits.map((unit) => unit.id),
          x: ownPrimary.position.x,
          y: ownPrimary.position.y,
        },
        reason: "retreat the wounded army to its primary town hall",
      };
    }

    if (primaryEnemy && combatUnits.length >= preferences.attackThreshold) {
      const readyInRange = combatUnits.filter((unit) => {
        const bp = V2_UNITS[unit.blueprintId as UnitKind];
        return distance(unit.position, primaryEnemy.position) <= bp.attackRange
          && unit.cooldownUntilMs <= this.clock.now();
      });
      const outOfRange = combatUnits.filter((unit) => {
        const bp = V2_UNITS[unit.blueprintId as UnitKind];
        return distance(unit.position, primaryEnemy.position) > bp.attackRange;
      });
      if (outOfRange.length > 0) {
        const minimumRange = Math.min(...outOfRange.map((unit) => V2_UNITS[unit.blueprintId as UnitKind].attackRange));
        const direction = context.teamId === "team_a" ? -1 : 1;
        return {
          intent: {
            type: "move",
            entity_ids: outOfRange.map((unit) => unit.id),
            x: primaryEnemy.position.x + direction * Math.max(1, minimumRange - 0.5),
            y: primaryEnemy.position.y,
          },
          reason: "close to attack range of the enemy primary town hall",
        };
      }
      if (readyInRange.length > 0) {
        return {
          intent: { type: "attack", entity_ids: readyInRange.map((unit) => unit.id), target_id: primaryEnemy.id },
          reason: "focus the enemy primary town hall with the ready army",
        };
      }
    }

    const barracks = buildings.find((entity) => entity.blueprintId === "barracks");
    const nextBuilding = preferences.buildPriority.find((kind) =>
      !buildings.some((building) => building.blueprintId === kind)
      && !pendingBlueprint(context, kind)
      && affordable(team.resources, V2_BUILDINGS[kind].cost));
    if (nextBuilding && workers[0]) {
      const direction = context.teamId === "team_a" ? 1 : -1;
      return {
        intent: {
          type: "build", worker_id: workers[0].id, building_type: nextBuilding,
          x: workers[0].position.x + direction * 8, y: workers[0].position.y + 8,
        },
        reason: `build the next bounded strategic priority: ${nextBuilding}`,
      };
    }

    const idleWorkers = workers.filter((worker) => worker.order.type !== "gather");
    if (idleWorkers.length > 0) {
      const resource = desiredResource(context, preferences);
      const node = nearestNode(context, idleWorkers[0], resource);
      if (node) {
        return {
          intent: { type: "assign_workers", worker_ids: idleWorkers.map((worker) => worker.id), resource_node_id: node.id },
          reason: `gather ${resource} required by the next deterministic build step`,
        };
      }
    }

    if (barracks && combatUnits.length < 3) {
      const nextKind = desiredUnit(combatUnits, preferences);
      const bp = V2_UNITS[nextKind];
      if (!pendingBlueprint(context, nextKind)
        && team.foodUsed + team.foodReserved + bp.food <= team.foodCap
        && affordable(team.resources, bp.cost)) {
        return {
          intent: { type: "train", building_id: barracks.id, unit_type: nextKind },
          reason: `train the next ${nextKind} in the fixed army mix`,
        };
      }
    }

    for (const upgrade of preferences.upgradePriority) {
      const source = researchBuilding(buildings, upgrade);
      const bp = V2_UPGRADES[upgrade];
      if (source && team.upgrades[upgrade] < bp.maxLevel
        && !pendingBlueprint(context, upgrade) && affordable(team.resources, bp.cost)) {
        return {
          intent: { type: "upgrade", building_id: source.id, upgrade_type: upgrade },
          reason: `research the next bounded strategic priority: ${upgrade}`,
        };
      }
    }

    return null;
  }
}
