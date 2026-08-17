// Hardcoded RTS v1 blueprints. Tunable. Both sidecar and Lua read costs/HP
// from here (Lua via /rts/blueprints).

export type BuildingKind = "town_hall" | "barracks" | "lumber_mill" | "tower" | "shrine";
export type UnitKind = "worker" | "grunt" | "archer" | "catapult";

export interface BuildingBP {
  cost: { gold: number; wood: number; stone: number };
  build_s: number;
  hp_max: number;
  gobj_entry: number;
  // tower-only:
  attack_range_y?: number;
  attack_dmg?: number;
  // lumber_mill-only:
  wood_income_per_min?: number;
}

export interface UnitBP {
  cost: { gold: number; wood: number; stone: number };
  train_s: number;
  hp_max: number;
  dmg: number;
  range_y: number; // 0 = melee
  food: number;
  creature_entry: number;
}

// Building gameobject entries — visually striking AC structures.
// 2117  = Stormwind Keep (huge, perfect for TH)
// 19003 = Barracks (proper Warcraft barracks)
// 19008 = Lumbermill (windmill)
// 19009 = Mage Tower (proper tower)
// All entries verified type=14 (Building) which spawns reliably.
export const BUILDINGS: Record<BuildingKind, BuildingBP> = {
  // Town Hall is free + instant for the starter one. Expansion TH costs gold+wood+stone, 60s.
  town_hall:   { cost: { gold: 400, wood: 200, stone: 150 }, build_s: 60, hp_max: 1500, gobj_entry: 19006 },  // House
  barracks:    { cost: { gold:  0, wood: 200, stone:   0 }, build_s: 30, hp_max:  800, gobj_entry: 19003 },  // Barracks
  lumber_mill: { cost: { gold: 50, wood: 100, stone:   0 }, build_s: 20, hp_max:  600, gobj_entry: 19008, wood_income_per_min: 12 },  // Lumbermill
  tower:       { cost: { gold: 50, wood:  50, stone: 100 }, build_s: 25, hp_max: 1000, gobj_entry: 19289, attack_range_y: 30, attack_dmg: 35 },  // Tower
  shrine:      { cost: { gold: 100, wood: 0, stone: 150 }, build_s: 35, hp_max:  900, gobj_entry: 19054 },   // Alliance Shrine
};

// Unit creature entries: existing AC creatures used as visual proxies.
//   1308 = Stormwind Citizen        (worker)
//     68 = Stormwind City Guard     (grunt)
//    295 = Stormwind Guard          (archer — approximate)
//  16802 = Stormwind Footman        (catapult — placeholder)
export const UNITS: Record<UnitKind, UnitBP> = {
  worker:   { cost: { gold:  50, wood:   0, stone:   0 }, train_s: 15, hp_max: 100, dmg:  5, range_y:  0, food: 1, creature_entry: 1308 },
  grunt:    { cost: { gold: 100, wood:  50, stone:   0 }, train_s: 25, hp_max: 250, dmg: 25, range_y:  0, food: 2, creature_entry:   68 },
  archer:   { cost: { gold:  75, wood: 100, stone:   0 }, train_s: 25, hp_max: 150, dmg: 20, range_y: 25, food: 2, creature_entry:  295 },
  catapult: { cost: { gold: 200, wood: 100, stone: 100 }, train_s: 60, hp_max: 300, dmg: 80, range_y: 30, food: 4, creature_entry: 16802 },
};

export interface Arena {
  id: number;
  name: string;
  map: number;
  base_a: { x: number; y: number; z: number; o: number };
  base_b: { x: number; y: number; z: number; o: number };
  // Resource node positions; 'kind' decides which gobj entry the spawner picks.
  nodes: Array<{ kind: "wood" | "stone"; x: number; y: number; z: number }>;
}

// Three arenas, all on verified dry land. Player can pick via .rts map N.
export const ARENAS: Record<number, Arena> = {
  1: {
    id: 1,
    name: "Westfall Plains",
    map: 0,
    base_a: { x: -10612, y: 1181, z:  35, o: 0 },
    base_b: { x: -10292, y: 1151, z:  40, o: Math.PI },
    nodes: [
      { kind: "wood",  x: -10510, y: 1100, z: 38 },
      { kind: "wood",  x: -10510, y: 1230, z: 38 },
      { kind: "wood",  x: -10440, y: 1100, z: 38 },
      { kind: "wood",  x: -10440, y: 1230, z: 38 },
      { kind: "wood",  x: -10370, y: 1100, z: 39 },
      { kind: "wood",  x: -10370, y: 1230, z: 39 },
      { kind: "stone", x: -10470, y: 1165, z: 38 },
      { kind: "stone", x: -10440, y: 1165, z: 38 },
      { kind: "stone", x: -10410, y: 1165, z: 38 },
    ],
  },
  2: {
    id: 2,
    name: "GM Island",
    map: 1,    // Kalimdor — GM island is in NW corner
    base_a: { x: 16124, y: 16266, z: 13.5, o: 0 },
    base_b: { x: 16324, y: 16266, z: 13.5, o: Math.PI },
    nodes: [
      { kind: "wood",  x: 16224, y: 16200, z: 13.5 },
      { kind: "wood",  x: 16224, y: 16330, z: 13.5 },
      { kind: "wood",  x: 16180, y: 16266, z: 13.5 },
      { kind: "wood",  x: 16270, y: 16266, z: 13.5 },
      { kind: "stone", x: 16224, y: 16240, z: 13.5 },
      { kind: "stone", x: 16224, y: 16290, z: 13.5 },
    ],
  },
  3: {
    id: 3,
    name: "Elwynn Crossroads",
    map: 0,
    base_a: { x: -9170, y:  150, z:  72, o: 0 },          // E Elwynn open field
    base_b: { x: -8870, y:  150, z:  76, o: Math.PI },
    nodes: [
      { kind: "wood",  x: -9050, y:   80, z: 72 },
      { kind: "wood",  x: -9050, y:  220, z: 72 },
      { kind: "wood",  x: -8980, y:   80, z: 72 },
      { kind: "wood",  x: -8980, y:  220, z: 72 },
      { kind: "stone", x: -9020, y:  150, z: 72 },
      { kind: "stone", x: -8990, y:  150, z: 72 },
    ],
  },
};

// Resource node gameobject entries (gobj that visually represents a tree
// or stone deposit). Pulled from gameobject_template.
export const NODE_GOBJ_ENTRY = {
  wood: 175566,   // generic tree
  stone: 175557,  // generic boulder/rock
} as const;

// Worker mechanics
export const WORKER_CHOP_S = 5;       // time per chop cycle
export const WORKER_CHOP_QTY = 5;     // resource per cycle
export const WORKER_CARRY_CAP = 10;   // max carried before forced return
export const STARTER_RESOURCES = { gold: 200, wood: 100, stone: 100 };
export const STARTER_FOOD_CAP = 10;
export const STARTER_WORKERS = 3;
export const MATCH_TIMEOUT_MIN = 20;

// RTS v2 uses a versioned catalog instead of mirroring blueprint names into a
// SQL ENUM. Keep the legacy exports above while the Lua prototype is still
// mounted at /rts; the deterministic /rts/v2 domain consumes this catalog.
export const RTS_BLUEPRINT_REVISION = "rts-v2.1" as const;

export type ResourceKind = "gold" | "wood" | "stone";
export type UpgradeKind = "attack" | "armor" | "gathering" | "capacity" | "tower";
export type ResourceNodeKind = "gold_mine" | "tree" | "stone_deposit";

export interface ResourceAmounts {
  gold: number;
  wood: number;
  stone: number;
}

export interface V2UnitBlueprint {
  category: "unit";
  revision: typeof RTS_BLUEPRINT_REVISION;
  kind: UnitKind;
  cost: ResourceAmounts;
  trainMs: number;
  maxHealth: number;
  attackDamage: number;
  attackRange: number;
  attackCooldownMs: number;
  food: number;
  movementSpeed: number;
  trainedAt: readonly BuildingKind[];
}

export interface V2BuildingBlueprint {
  category: "building";
  revision: typeof RTS_BLUEPRINT_REVISION;
  kind: BuildingKind;
  cost: ResourceAmounts;
  buildMs: number;
  maxHealth: number;
  attackDamage: number;
  attackRange: number;
  attackCooldownMs: number;
  foodCapBonus: number;
  maxQueue: number;
}

export interface V2UpgradeBlueprint {
  category: "upgrade";
  revision: typeof RTS_BLUEPRINT_REVISION;
  kind: UpgradeKind;
  cost: ResourceAmounts;
  researchMs: number;
  maxLevel: number;
  researchedAt: readonly BuildingKind[];
  effectPerLevel: number;
}

export interface V2ResourceNodeBlueprint {
  category: "resource_node";
  revision: typeof RTS_BLUEPRINT_REVISION;
  kind: ResourceNodeKind;
  resource: ResourceKind;
  capacity: number;
  gatherAmount: number;
  gatherIntervalMs: number;
  carryCapacity: number;
}

export const V2_UNITS = {
  worker: {
    category: "unit", revision: RTS_BLUEPRINT_REVISION, kind: "worker",
    cost: { gold: 50, wood: 0, stone: 0 }, trainMs: 15_000,
    maxHealth: 100, attackDamage: 5, attackRange: 2.5,
    attackCooldownMs: 2_000, food: 1, movementSpeed: 7,
    trainedAt: ["town_hall"],
  },
  grunt: {
    category: "unit", revision: RTS_BLUEPRINT_REVISION, kind: "grunt",
    cost: { gold: 100, wood: 50, stone: 0 }, trainMs: 25_000,
    maxHealth: 250, attackDamage: 25, attackRange: 3,
    attackCooldownMs: 2_000, food: 2, movementSpeed: 6,
    trainedAt: ["barracks"],
  },
  archer: {
    category: "unit", revision: RTS_BLUEPRINT_REVISION, kind: "archer",
    cost: { gold: 75, wood: 100, stone: 0 }, trainMs: 25_000,
    maxHealth: 150, attackDamage: 20, attackRange: 25,
    attackCooldownMs: 2_500, food: 2, movementSpeed: 6.5,
    trainedAt: ["barracks"],
  },
  catapult: {
    category: "unit", revision: RTS_BLUEPRINT_REVISION, kind: "catapult",
    cost: { gold: 200, wood: 100, stone: 100 }, trainMs: 60_000,
    maxHealth: 300, attackDamage: 80, attackRange: 30,
    attackCooldownMs: 5_000, food: 4, movementSpeed: 3.5,
    trainedAt: ["barracks"],
  },
} as const satisfies Record<UnitKind, V2UnitBlueprint>;

export const V2_BUILDINGS = {
  town_hall: {
    category: "building", revision: RTS_BLUEPRINT_REVISION, kind: "town_hall",
    cost: { gold: 400, wood: 200, stone: 150 }, buildMs: 60_000,
    maxHealth: 1_500, attackDamage: 0, attackRange: 0,
    attackCooldownMs: 0, foodCapBonus: 10, maxQueue: 3,
  },
  barracks: {
    category: "building", revision: RTS_BLUEPRINT_REVISION, kind: "barracks",
    cost: { gold: 0, wood: 200, stone: 0 }, buildMs: 30_000,
    maxHealth: 800, attackDamage: 0, attackRange: 0,
    attackCooldownMs: 0, foodCapBonus: 0, maxQueue: 5,
  },
  lumber_mill: {
    category: "building", revision: RTS_BLUEPRINT_REVISION, kind: "lumber_mill",
    cost: { gold: 50, wood: 100, stone: 0 }, buildMs: 20_000,
    maxHealth: 600, attackDamage: 0, attackRange: 0,
    attackCooldownMs: 0, foodCapBonus: 0, maxQueue: 3,
  },
  tower: {
    category: "building", revision: RTS_BLUEPRINT_REVISION, kind: "tower",
    cost: { gold: 50, wood: 50, stone: 100 }, buildMs: 25_000,
    maxHealth: 1_000, attackDamage: 35, attackRange: 30,
    attackCooldownMs: 3_000, foodCapBonus: 0, maxQueue: 0,
  },
  shrine: {
    category: "building", revision: RTS_BLUEPRINT_REVISION, kind: "shrine",
    cost: { gold: 100, wood: 0, stone: 150 }, buildMs: 35_000,
    maxHealth: 900, attackDamage: 0, attackRange: 0,
    attackCooldownMs: 0, foodCapBonus: 0, maxQueue: 3,
  },
} as const satisfies Record<BuildingKind, V2BuildingBlueprint>;

export const V2_UPGRADES = {
  attack: {
    category: "upgrade", revision: RTS_BLUEPRINT_REVISION, kind: "attack",
    cost: { gold: 150, wood: 100, stone: 0 }, researchMs: 30_000,
    maxLevel: 3, researchedAt: ["barracks"], effectPerLevel: 0.1,
  },
  armor: {
    category: "upgrade", revision: RTS_BLUEPRINT_REVISION, kind: "armor",
    cost: { gold: 125, wood: 75, stone: 50 }, researchMs: 30_000,
    maxLevel: 3, researchedAt: ["barracks"], effectPerLevel: 0.08,
  },
  gathering: {
    category: "upgrade", revision: RTS_BLUEPRINT_REVISION, kind: "gathering",
    cost: { gold: 100, wood: 100, stone: 0 }, researchMs: 25_000,
    maxLevel: 3, researchedAt: ["lumber_mill"], effectPerLevel: 0.2,
  },
  capacity: {
    category: "upgrade", revision: RTS_BLUEPRINT_REVISION, kind: "capacity",
    cost: { gold: 100, wood: 150, stone: 50 }, researchMs: 25_000,
    maxLevel: 3, researchedAt: ["town_hall"], effectPerLevel: 5,
  },
  tower: {
    category: "upgrade", revision: RTS_BLUEPRINT_REVISION, kind: "tower",
    cost: { gold: 150, wood: 50, stone: 100 }, researchMs: 35_000,
    maxLevel: 3, researchedAt: ["tower"], effectPerLevel: 0.12,
  },
} as const satisfies Record<UpgradeKind, V2UpgradeBlueprint>;

export const V2_RESOURCE_NODES = {
  gold_mine: {
    category: "resource_node", revision: RTS_BLUEPRINT_REVISION,
    kind: "gold_mine", resource: "gold", capacity: 2_000,
    gatherAmount: 10, gatherIntervalMs: 5_000, carryCapacity: 20,
  },
  tree: {
    category: "resource_node", revision: RTS_BLUEPRINT_REVISION,
    kind: "tree", resource: "wood", capacity: 1_200,
    gatherAmount: 5, gatherIntervalMs: 5_000, carryCapacity: 10,
  },
  stone_deposit: {
    category: "resource_node", revision: RTS_BLUEPRINT_REVISION,
    kind: "stone_deposit", resource: "stone", capacity: 1_000,
    gatherAmount: 5, gatherIntervalMs: 6_000, carryCapacity: 10,
  },
} as const satisfies Record<ResourceNodeKind, V2ResourceNodeBlueprint>;

export const RTS_V2_LIMITS = Object.freeze({
  maxUnitsPerTeam: 50,
  maxBuildingsPerTeam: 20,
  maxMatchDurationMs: MATCH_TIMEOUT_MIN * 60_000,
  arenaMin: -150,
  arenaMax: 150,
  buildRange: 20,
  gatherAssignmentRange: 80,
});

export const RTS_V2_START = Object.freeze({
  resources: { ...STARTER_RESOURCES },
  foodCap: STARTER_FOOD_CAP,
  workers: STARTER_WORKERS,
});

export function emptyResources(): ResourceAmounts {
  return { gold: 0, wood: 0, stone: 0 };
}
