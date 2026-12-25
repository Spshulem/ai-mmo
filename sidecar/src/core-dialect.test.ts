import { describe, expect, test } from "bun:test";
import {
  ACORE_POPULATION_RACES,
  FOREVER_POPULATION_RACES,
  parseCoreDialect,
  resolveCoreDialect,
  validateSqlIdentifier,
} from "./core-dialect.ts";
import {
  NEARBY_SOUL_OBSERVERS_SQL,
  buildNearbySoulObserversSql,
} from "./routes/soul-observe.ts";
import { buildEavesdropSql } from "./conversation.ts";
import { scaledSoulName, scaledSoulPersona } from "../scripts/scale-living-population.ts";
import {
  botFactionForRace,
  matchForeverBotsToSouls,
} from "../scripts/bind-forever-bots.ts";

describe("core-dialect", () => {
  test("defaults strictly to acore with exact AzerothCore schemas and WotLK era metadata", () => {
    const cfg = resolveCoreDialect({});
    expect(cfg.dialect).toBe("acore");
    expect(cfg.schemas).toEqual({
      aiMmo: "ai_mmo",
      world: "acore_world",
      characters: "acore_characters",
      auth: "acore_auth",
      playerbots: "acore_playerbots",
    });
    expect(cfg.gameLabel).toBe("WoW: WotLK");
    expect(cfg.botEngineLabel).toBe("mod-playerbots");
    expect(cfg.maxLevel).toBe(80);
    expect(cfg.populationRaces).toEqual(ACORE_POPULATION_RACES);
  });

  test("resolves forever dialect with TrinityCore / PlayerbotV2 schemas and Classic 1.60 metadata", () => {
    const cfg = resolveCoreDialect({
      AI_MMO_CORE_DIALECT: "forever",
      MYSQL_DATABASE: "ai_mmo_forever",
    });
    expect(cfg.dialect).toBe("forever");
    expect(cfg.schemas).toEqual({
      aiMmo: "ai_mmo_forever",
      world: "world",
      characters: "characters",
      auth: "auth",
      playerbots: "playerbot",
    });
    expect(cfg.gameLabel).toBe("WoW Classic (Forever)");
    expect(cfg.botEngineLabel).toBe("PlayerbotV2");
    expect(cfg.maxLevel).toBe(60);
    expect(cfg.raceNames[95]).toBe("Skyborne"); // RACE_SKYBORNE_ALLIANCE
    expect(cfg.raceNames[96]).toBe("Skyborne"); // RACE_SKYBORNE_HORDE
    expect(cfg.maxRaceId).toBe(96);
    expect(cfg.classNames[6]).toBeUndefined(); // No Death Knight in Classic 1.60
    expect(cfg.populationRaces).toEqual(FOREVER_POPULATION_RACES);
  });

  test("allows explicit validated schema overrides and rejects SQL injection payloads", () => {
    const cfg = resolveCoreDialect({
      AI_MMO_CORE_DIALECT: "forever",
      AI_MMO_WORLD_DB: "forever_world_v1",
      AI_MMO_CHARACTERS_DB: "forever_chars",
    });
    expect(cfg.schemas.world).toBe("forever_world_v1");
    expect(cfg.schemas.characters).toBe("forever_chars");

    expect(() => parseCoreDialect("mangos")).toThrow(/AI_MMO_CORE_DIALECT/);
    expect(() => validateSqlIdentifier("characters; DROP TABLE soul--", "AI_MMO_CHARACTERS_DB")).toThrow(
      /invalid SQL schema identifier/,
    );
    expect(() => validateSqlIdentifier("1bad", "AI_MMO_WORLD_DB")).toThrow(
      /invalid SQL schema identifier/,
    );
  });

  test("adapts observer and eavesdrop SQL joins across acore and forever without breaking baseline export", () => {
    expect(NEARBY_SOUL_OBSERVERS_SQL).toContain("acore_world.creature");
    expect(NEARBY_SOUL_OBSERVERS_SQL).toContain("acore_characters.characters");

    const foreverSchemas = resolveCoreDialect({ AI_MMO_CORE_DIALECT: "forever" }).schemas;
    const foreverObserveSql = buildNearbySoulObserversSql(foreverSchemas);
    expect(foreverObserveSql).toContain("LEFT JOIN world.creature c");
    expect(foreverObserveSql).toContain("LEFT JOIN characters.characters ch");
    expect(foreverObserveSql).not.toContain("acore_");

    const foreverEavesdropSql = buildEavesdropSql(foreverSchemas);
    expect(foreverEavesdropSql).toContain("LEFT JOIN world.creature self_cr");
    expect(foreverEavesdropSql).toContain("LEFT JOIN characters.characters self_ch");
    expect(foreverEavesdropSql).not.toContain("acore_");
  });

  test("keeps Classic population scaling free of TBC races when dialect is forever", () => {
    for (let i = 0; i < 40; i++) {
      const persona = scaledSoulPersona(scaledSoulName(i), i, "forever");
      expect(persona.race).not.toBe("Draenei");
      expect(persona.race).not.toBe("BloodElf");
    }
  });

  test("matches existing Forever PlayerbotV2 characters to unmapped souls by faction and class", () => {
    expect(botFactionForRace(1)).toBe("alliance");
    expect(botFactionForRace(12)).toBe("alliance"); // Skyborne
    expect(botFactionForRace(2)).toBe("horde");

    const matches = matchForeverBotsToSouls(
      [
        { guid: 501, account: 9001, name: "Kaelen", race: 1, class: 8 },
        { guid: 502, account: 9002, name: "Gorath", race: 2, class: 1 },
        { guid: 503, account: 9003, name: "Thora", race: 3, class: 5 },
      ],
      [
        { id: 10, name: "Mirabel Vance", faction: "alliance", preferredClass: 5 },
        { id: 11, name: "Durok Ironhide", faction: "horde", preferredClass: 1 },
      ],
      10,
    );
    expect(matches).toEqual([
      {
        soul_id: 10,
        soul_name: "Mirabel Vance",
        character_guid: 503,
        account_id: 9003,
        character_name: "Thora",
        race: 3,
        class: 5,
        level: 1,
      },
      {
        soul_id: 11,
        soul_name: "Durok Ironhide",
        character_guid: 502,
        account_id: 9002,
        character_name: "Gorath",
        race: 2,
        class: 1,
        level: 1,
      },
    ]);
  });
});
