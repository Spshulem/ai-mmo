// Multi-core database schema and era dialect adapter.
//
// Default dialect is "acore" (AzerothCore 3.3.5a WotLK + mod-playerbots),
// preserving 100% compatibility with the primary workspace. Setting
// AI_MMO_CORE_DIALECT=forever adapts schema qualifiers, era labels, level caps,
// and race/class pools for WoW Forever (TrinityCore Classic 1.60 + PlayerbotV2).

export const CORE_DIALECTS = ["acore", "forever"] as const;
export type CoreDialect = (typeof CORE_DIALECTS)[number];

const SQL_IDENTIFIER_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

export function validateSqlIdentifier(value: string, label: string): string {
  const trimmed = value.trim();
  if (!SQL_IDENTIFIER_RE.test(trimmed)) {
    throw new Error(
      `invalid SQL schema identifier for ${label}: ${JSON.stringify(value)}`,
    );
  }
  return trimmed;
}

export interface CoreDatabaseSchemas {
  aiMmo: string;
  world: string;
  characters: string;
  auth: string;
  playerbots: string;
}

/**
 * Bag-0 slot layout of character_inventory. Ranges are [start, end).
 * 3.3.5: Player.h EQUIPMENT 0-18, INVENTORY_SLOT_BAG 19-22, ITEM 23-38,
 * keyring 86-117, currency 118-149.
 * Forever (Classic 1.60, TrinityCore master Player.h:753-836): EQUIPMENT 0-18,
 * PROFESSION 19-29, INVENTORY_SLOT_BAG 30-33, REAGENT_BAG 34, ITEM 35-62,
 * child equipment 84-86.
 */
export interface InventoryLayout {
  /** Equipped bag containers (incl. Forever's reagent bag), [start, end). */
  bagSlotStart: number;
  bagSlotEnd: number;
  /** Backpack slots on bag 0, [start, end). */
  backpackStart: number;
  backpackEnd: number;
  /** Bag-0 ranges counted by Player::GetItemCount(item, false). */
  carriedBag0Ranges: readonly (readonly [number, number])[];
}

export interface DungeonIds {
  /** LFGDungeons id used by the dungeon catalog/observation contract. */
  lfgDungeonId: number;
  mapId: number;
}

export interface CoreDialectConfig {
  dialect: CoreDialect;
  schemas: CoreDatabaseSchemas;
  /** Short label used inside prompts, e.g. "an NPC in WoW: WotLK". */
  gameLabel: string;
  /** Long label, e.g. "World of Warcraft: Wrath of the Lich King". */
  gameName: string;
  /** Build-qualified label, e.g. "World of Warcraft 3.3.5a". */
  gameBuildLabel: string;
  botEngineLabel: string;
  maxLevel: number;
  /** Talent points available at maxLevel (3.3.5: 71, Classic: 51). */
  talentCap: number;
  maxRaceId: number;
  maxClassId: number;
  raceNames: Readonly<Record<number, string>>;
  classNames: Readonly<Record<number, string>>;
  /** Compact race/class keys used by soul personas (native-cohort binding). */
  personaRaceKeys: Readonly<Record<number, string>>;
  personaClassKeys: Readonly<Record<number, string>>;
  populationRaces: readonly string[];
  /** Primary profession skill-line ids the era has (incl. gathering). */
  professionSkillIds: readonly number[];
  /** Crafting professions a trainer can teach in the living-world trials. */
  craftingSkillIds: readonly number[];
  inventory: InventoryLayout;
  deadmines: DungeonIds;
}

const ACORE_RACE_NAMES: Readonly<Record<number, string>> = {
  1: "Human",
  2: "Orc",
  3: "Dwarf",
  4: "Night Elf",
  5: "Forsaken",
  6: "Tauren",
  7: "Gnome",
  8: "Troll",
  10: "Blood Elf",
  11: "Draenei",
};

// Classic 1.60 races plus WoW Forever's custom Skyborne races
// (RaceMask.h: RACE_SKYBORNE_ALLIANCE = 95, RACE_SKYBORNE_HORDE = 96).
// Goblin/Blood Elf/Draenei are not playable in Classic 1.60.
const FOREVER_RACE_NAMES: Readonly<Record<number, string>> = {
  1: "Human",
  2: "Orc",
  3: "Dwarf",
  4: "Night Elf",
  5: "Forsaken",
  6: "Tauren",
  7: "Gnome",
  8: "Troll",
  95: "Skyborne",
  96: "Skyborne",
};

const ACORE_PERSONA_RACE_KEYS: Readonly<Record<number, string>> = {
  1: "Human", 2: "Orc", 3: "Dwarf", 4: "NightElf", 5: "Undead", 6: "Tauren",
  7: "Gnome", 8: "Troll", 10: "BloodElf", 11: "Draenei",
};
const FOREVER_PERSONA_RACE_KEYS: Readonly<Record<number, string>> = {
  1: "Human", 2: "Orc", 3: "Dwarf", 4: "NightElf", 5: "Undead", 6: "Tauren",
  7: "Gnome", 8: "Troll", 95: "Skyborne", 96: "Skyborne",
};
const ACORE_PERSONA_CLASS_KEYS: Readonly<Record<number, string>> = {
  1: "warrior", 2: "paladin", 3: "hunter", 4: "rogue", 5: "priest", 6: "deathknight",
  7: "shaman", 8: "mage", 9: "warlock", 11: "druid",
};
const FOREVER_PERSONA_CLASS_KEYS: Readonly<Record<number, string>> = {
  1: "warrior", 2: "paladin", 3: "hunter", 4: "rogue", 5: "priest",
  7: "shaman", 8: "mage", 9: "warlock", 11: "druid",
};

// 164 Blacksmithing, 165 Leatherworking, 171 Alchemy, 182 Herbalism,
// 186 Mining, 197 Tailoring, 202 Engineering, 333 Enchanting, 393 Skinning,
// 755 Jewelcrafting (TBC+), 773 Inscription (WotLK+).
const ACORE_PROFESSION_SKILL_IDS = [164, 165, 171, 182, 186, 197, 202, 333, 393, 755, 773] as const;
const FOREVER_PROFESSION_SKILL_IDS = [164, 165, 171, 182, 186, 197, 202, 333, 393] as const;
const ACORE_CRAFTING_SKILL_IDS = [164, 165, 171, 197, 202, 755, 773] as const;
const FOREVER_CRAFTING_SKILL_IDS = [164, 165, 171, 197, 202] as const;

export const ACORE_INVENTORY_LAYOUT: InventoryLayout = Object.freeze({
  bagSlotStart: 19, bagSlotEnd: 23, backpackStart: 23, backpackEnd: 39,
  carriedBag0Ranges: Object.freeze([[0, 39], [86, 150]] as const),
});
export const FOREVER_INVENTORY_LAYOUT: InventoryLayout = Object.freeze({
  bagSlotStart: 30, bagSlotEnd: 35, backpackStart: 35, backpackEnd: 63,
  carriedBag0Ranges: Object.freeze([[0, 63], [84, 87]] as const),
});

const ACORE_CLASS_NAMES: Readonly<Record<number, string>> = {
  1: "Warrior",
  2: "Paladin",
  3: "Hunter",
  4: "Rogue",
  5: "Priest",
  6: "Death Knight",
  7: "Shaman",
  8: "Mage",
  9: "Warlock",
  11: "Druid",
};

const FOREVER_CLASS_NAMES: Readonly<Record<number, string>> = {
  1: "Warrior",
  2: "Paladin",
  3: "Hunter",
  4: "Rogue",
  5: "Priest",
  7: "Shaman",
  8: "Mage",
  9: "Warlock",
  11: "Druid",
};

export const ACORE_POPULATION_RACES = [
  "Human",
  "Dwarf",
  "NightElf",
  "Gnome",
  "Draenei",
  "Orc",
  "Troll",
  "Tauren",
  "Undead",
  "BloodElf",
] as const;

export const FOREVER_POPULATION_RACES = [
  "Human",
  "Dwarf",
  "NightElf",
  "Gnome",
  "Orc",
  "Troll",
  "Tauren",
  "Undead",
] as const;

export function parseCoreDialect(
  raw: string | undefined,
  fallback: CoreDialect = "acore",
): CoreDialect {
  if (raw == null || raw.trim() === "") return fallback;
  const normalized = raw.trim().toLowerCase();
  if ((CORE_DIALECTS as readonly string[]).includes(normalized)) {
    return normalized as CoreDialect;
  }
  throw new Error(
    `AI_MMO_CORE_DIALECT must be one of: ${CORE_DIALECTS.join(", ")} (got ${JSON.stringify(raw)})`,
  );
}

export function resolveCoreDialect(
  envMap: Record<string, string | undefined> = process.env,
): CoreDialectConfig {
  const dialect = parseCoreDialect(envMap.AI_MMO_CORE_DIALECT, "acore");
  const defaults: Omit<CoreDatabaseSchemas, "aiMmo"> =
    dialect === "forever"
      ? {
          world: "world",
          characters: "characters",
          auth: "auth",
          playerbots: "playerbot",
        }
      : {
          world: "acore_world",
          characters: "acore_characters",
          auth: "acore_auth",
          playerbots: "acore_playerbots",
        };

  const schemas: CoreDatabaseSchemas = {
    aiMmo: validateSqlIdentifier(
      envMap.MYSQL_DATABASE || "ai_mmo",
      "MYSQL_DATABASE",
    ),
    world: validateSqlIdentifier(
      envMap.AI_MMO_WORLD_DB || defaults.world,
      "AI_MMO_WORLD_DB",
    ),
    characters: validateSqlIdentifier(
      envMap.AI_MMO_CHARACTERS_DB || defaults.characters,
      "AI_MMO_CHARACTERS_DB",
    ),
    auth: validateSqlIdentifier(
      envMap.AI_MMO_AUTH_DB || defaults.auth,
      "AI_MMO_AUTH_DB",
    ),
    playerbots: validateSqlIdentifier(
      envMap.AI_MMO_PLAYERBOTS_DB || defaults.playerbots,
      "AI_MMO_PLAYERBOTS_DB",
    ),
  };

  if (dialect === "forever") {
    return {
      dialect,
      schemas,
      gameLabel: "WoW Classic (Forever)",
      gameName: "World of Warcraft Classic",
      gameBuildLabel: "World of Warcraft Classic 1.60",
      botEngineLabel: "PlayerbotV2",
      maxLevel: 60,
      talentCap: 51,
      maxRaceId: 96,
      maxClassId: 11,
      raceNames: FOREVER_RACE_NAMES,
      classNames: FOREVER_CLASS_NAMES,
      personaRaceKeys: FOREVER_PERSONA_RACE_KEYS,
      personaClassKeys: FOREVER_PERSONA_CLASS_KEYS,
      populationRaces: FOREVER_POPULATION_RACES,
      professionSkillIds: FOREVER_PROFESSION_SKILL_IDS,
      craftingSkillIds: FOREVER_CRAFTING_SKILL_IDS,
      inventory: FOREVER_INVENTORY_LAYOUT,
      // Classic LFGDungeons numbering (Gnomeregan 14, SM Graveyard 18 match
      // world.lfg_dungeon_template). Deadmines is LFGDungeons id 5 on map 36 in
      // Forever's data (hotfixes.lfg_dungeons ID 5 'Deadmines' MapID 36), not 3.3.5's 6.
      deadmines: { lfgDungeonId: 5, mapId: 36 },
    };
  }

  return {
    dialect,
    schemas,
    gameLabel: "WoW: WotLK",
    gameName: "World of Warcraft: Wrath of the Lich King",
    gameBuildLabel: "World of Warcraft 3.3.5a",
    botEngineLabel: "mod-playerbots",
    maxLevel: 80,
    talentCap: 71,
    maxRaceId: 11,
    maxClassId: 11,
    raceNames: ACORE_RACE_NAMES,
    classNames: ACORE_CLASS_NAMES,
    personaRaceKeys: ACORE_PERSONA_RACE_KEYS,
    personaClassKeys: ACORE_PERSONA_CLASS_KEYS,
    populationRaces: ACORE_POPULATION_RACES,
    professionSkillIds: ACORE_PROFESSION_SKILL_IDS,
    craftingSkillIds: ACORE_CRAFTING_SKILL_IDS,
    inventory: ACORE_INVENTORY_LAYOUT,
    deadmines: { lfgDungeonId: 6, mapId: 36 },
  };
}

/** Game schemas for the process dialect, resolved at call time. */
export function coreSchemas(
  envMap: Record<string, string | undefined> = process.env,
): CoreDatabaseSchemas {
  return resolveCoreDialect(envMap).schemas;
}

/** Explicit Forever/acore configs for tests and dialect-parameterised builders. */
export const ACORE_DIALECT: CoreDialectConfig = resolveCoreDialect({});
export const FOREVER_DIALECT: CoreDialectConfig = resolveCoreDialect({ AI_MMO_CORE_DIALECT: "forever" });

/** SQL predicate over bag-0 slots counted by Player::GetItemCount(item,false). */
export function carriedBag0SlotSql(layout: InventoryLayout, column: string): string {
  return layout.carriedBag0Ranges.map(([start, end]) => start === 0
    ? `${column}<${end}` : `(${column}>=${start} AND ${column}<${end})`).join(" OR ");
}
