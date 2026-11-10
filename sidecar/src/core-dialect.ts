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

export interface CoreDialectConfig {
  dialect: CoreDialect;
  schemas: CoreDatabaseSchemas;
  gameLabel: string;
  botEngineLabel: string;
  maxLevel: number;
  maxRaceId: number;
  raceNames: Readonly<Record<number, string>>;
  classNames: Readonly<Record<number, string>>;
  populationRaces: readonly string[];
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

// Classic 1.60 races plus WoW Forever's custom Skyborne race IDs if present.
const FOREVER_RACE_NAMES: Readonly<Record<number, string>> = {
  1: "Human",
  2: "Orc",
  3: "Dwarf",
  4: "Night Elf",
  5: "Forsaken",
  6: "Tauren",
  7: "Gnome",
  8: "Troll",
  9: "Goblin",
  10: "Blood Elf",
  11: "Draenei",
  12: "Skyborne",
};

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
      botEngineLabel: "PlayerbotV2",
      maxLevel: 60,
      maxRaceId: 32,
      raceNames: FOREVER_RACE_NAMES,
      classNames: FOREVER_CLASS_NAMES,
      populationRaces: FOREVER_POPULATION_RACES,
    };
  }

  return {
    dialect,
    schemas,
    gameLabel: "WoW: WotLK",
    botEngineLabel: "mod-playerbots",
    maxLevel: 80,
    maxRaceId: 11,
    raceNames: ACORE_RACE_NAMES,
    classNames: ACORE_CLASS_NAMES,
    populationRaces: ACORE_POPULATION_RACES,
  };
}
