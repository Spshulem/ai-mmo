// Deterministically bind existing WoW Forever PlayerbotV2 characters
// (`characters.playerbot_v2_character` + `characters.characters`) to unmapped
// AI MMO souls (`ai_mmo.soul_playerbot`) and upsert their compiled
// `characters.playerbot_v2_personality` rows without calling an LLM.
//
// Dry-run by default; pass `--apply` to write bindings.

import { config } from "dotenv";
import { resolve } from "node:path";
import type { RowDataPacket } from "mysql2/promise";
import { resolveCoreDialect } from "../src/core-dialect.ts";
import { SoulBehaviorProgramSchema } from "../src/types.ts";
import {
  translateProgramForV2,
  type PlayerbotV2Personality,
} from "../src/playerbot-v2-strategy.ts";

config({ path: resolve(import.meta.dir, "../../.env") });
const { pool, closePool } = await import("../src/db.ts");

interface CandidateBotRow extends RowDataPacket {
  guid: number;
  account: number;
  name: string;
  race: number;
  class: number;
  level: number;
}

interface UnmappedSoulRow extends RowDataPacket {
  id: number;
  name: string;
  faction: string | null;
  persona_json: unknown;
  program_json: unknown;
}

export interface ForeverBotCandidate {
  guid: number;
  account: number;
  name: string;
  race: number;
  class: number;
  level?: number;
}

export interface UnmappedSoulCandidate {
  id: number;
  name: string;
  faction: "alliance" | "horde";
  preferredClass: number | null;
}

export interface ForeverBotBindingMatch {
  soul_id: number;
  soul_name: string;
  character_guid: number;
  account_id: number;
  character_name: string;
  race: number;
  class: number;
  level: number;
}

// 95 = RACE_SKYBORNE_ALLIANCE (High Order); 96 = RACE_SKYBORNE_HORDE (Windshaper).
const ALLIANCE_RACES = new Set([1, 3, 4, 7, 11, 12, 95]);
const CLASS_NAME_TO_ID: Readonly<Record<string, number>> = {
  warrior: 1,
  paladin: 2,
  hunter: 3,
  rogue: 4,
  priest: 5,
  deathknight: 6,
  shaman: 7,
  mage: 8,
  warlock: 9,
  druid: 11,
};

export function botFactionForRace(raceId: number): "alliance" | "horde" {
  return ALLIANCE_RACES.has(raceId) ? "alliance" : "horde";
}

export function matchForeverBotsToSouls(
  bots: readonly ForeverBotCandidate[],
  souls: readonly UnmappedSoulCandidate[],
  limit: number,
): ForeverBotBindingMatch[] {
  const usedBots = new Set<number>();
  const matches: ForeverBotBindingMatch[] = [];

  for (const soul of souls) {
    if (matches.length >= limit) break;
    // Prefer exact faction + class match, then fall back to same-faction bot.
    const exact = bots.find(
      (b) =>
        !usedBots.has(b.guid) &&
        botFactionForRace(b.race) === soul.faction &&
        soul.preferredClass != null &&
        b.class === soul.preferredClass,
    );
    const chosen =
      exact ??
      bots.find(
        (b) => !usedBots.has(b.guid) && botFactionForRace(b.race) === soul.faction,
      );
    if (!chosen) continue;
    usedBots.add(chosen.guid);
    matches.push({
      soul_id: soul.id,
      soul_name: soul.name,
      character_guid: chosen.guid,
      account_id: chosen.account,
      character_name: chosen.name,
      race: chosen.race,
      class: chosen.class,
      level: chosen.level ?? 1,
    });
  }
  return matches;
}

function parseLimit(): number {
  const flag = Bun.argv.find((arg) => arg.startsWith("--limit="));
  const raw = Number(flag?.split("=", 2)[1] ?? process.env.MAX_SOUL_BOTS ?? 50);
  if (!Number.isInteger(raw) || raw < 1 || raw > 2000) {
    throw new Error("--limit must be an integer between 1 and 2000");
  }
  return raw;
}

function personaClassId(personaRaw: unknown): number | null {
  let obj: Record<string, unknown> = {};
  if (personaRaw && typeof personaRaw === "object" && !Array.isArray(personaRaw)) {
    obj = personaRaw as Record<string, unknown>;
  } else if (typeof personaRaw === "string") {
    try {
      const parsed = JSON.parse(personaRaw);
      if (parsed && typeof parsed === "object") obj = parsed as Record<string, unknown>;
    } catch {}
  }
  const cls = typeof obj.class === "string" ? obj.class.toLowerCase().replace(/\s+/g, "") : "";
  return CLASS_NAME_TO_ID[cls] ?? null;
}

async function main(): Promise<void> {
  const apply = Bun.argv.includes("--apply");
  const limit = parseLimit();
  const dialectCfg = resolveCoreDialect({
    ...process.env,
    AI_MMO_CORE_DIALECT: process.env.AI_MMO_CORE_DIALECT || "forever",
  });
  const db = pool();

  const [botRows] = await db.execute<CandidateBotRow[]>(
    `SELECT ch.guid, ch.account, ch.name, ch.race, ch.class, ch.level
     FROM ${dialectCfg.schemas.characters}.playerbot_v2_character v2
     JOIN ${dialectCfg.schemas.characters}.characters ch ON ch.guid = v2.character_guid_low
     LEFT JOIN ${dialectCfg.schemas.aiMmo}.soul_playerbot sp ON sp.character_guid = ch.guid
     WHERE sp.character_guid IS NULL
     ORDER BY ch.guid ASC
     LIMIT 2000`,
  );

  const [soulRows] = await db.execute<UnmappedSoulRow[]>(
    `SELECT s.id, s.name, s.faction, s.persona_json, spg.program_json
     FROM ${dialectCfg.schemas.aiMmo}.soul s
     LEFT JOIN ${dialectCfg.schemas.aiMmo}.soul_playerbot sp ON sp.soul_id = s.id
     LEFT JOIN ${dialectCfg.schemas.aiMmo}.soul_program spg ON spg.soul_id = s.id
     WHERE sp.soul_id IS NULL AND s.creature_guid IS NULL
     ORDER BY s.id ASC
     LIMIT 2000`,
  );

  const souls: UnmappedSoulCandidate[] = soulRows.map((row) => ({
    id: row.id,
    name: row.name,
    faction: row.faction === "horde" ? "horde" : "alliance",
    preferredClass: personaClassId(row.persona_json),
  }));

  const matches = matchForeverBotsToSouls(botRows, souls, limit);

  if (!apply) {
    console.log(
      JSON.stringify(
        {
          mode: "dry_run",
          dialect: dialectCfg.dialect,
          available_unmapped_bots: botRows.length,
          available_unmapped_souls: souls.length,
          planned_bindings: matches.length,
          sample: matches.slice(0, 10),
        },
        null,
        2,
      ),
    );
    return;
  }

  const programBySoul = new Map<number, unknown>(
    soulRows.map((r) => [r.id, r.program_json]),
  );
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    for (const m of matches) {
      await conn.execute(
        `INSERT INTO ${dialectCfg.schemas.aiMmo}.soul_playerbot (soul_id, character_guid, account_id, race, class, level)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [m.soul_id, m.character_guid, m.account_id, m.race, m.class, m.level],
      );
      await conn.execute(
        `UPDATE ${dialectCfg.schemas.aiMmo}.soul
         SET is_playerbot = 1, is_adventurer = 1
         WHERE id = ?`,
        [m.soul_id],
      );

      let personality: PlayerbotV2Personality = {
        skill_tier: 1,
        verbosity: 0,
        aggression: 2,
        risk_tolerance: 2,
        politeness: 1,
        loyalty: 1,
        activity_pref: 0x1b,
        response_delay_ms: 300,
        response_jitter_ms: 100,
        mistake_rate: 2,
      };
      const rawProg = programBySoul.get(m.soul_id);
      if (rawProg) {
        try {
          const parsedProg = SoulBehaviorProgramSchema.parse(
            typeof rawProg === "string" ? JSON.parse(rawProg) : rawProg,
          );
          personality = translateProgramForV2(parsedProg).personality;
        } catch {}
      }
      await conn.execute(
        `INSERT INTO ${dialectCfg.schemas.characters}.playerbot_v2_personality
          (character_guid_low, skill_tier, verbosity, aggression, risk_tolerance,
           politeness, loyalty, activity_pref, response_delay_ms, response_jitter_ms, mistake_rate)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           skill_tier = VALUES(skill_tier),
           verbosity = VALUES(verbosity),
           aggression = VALUES(aggression),
           risk_tolerance = VALUES(risk_tolerance),
           politeness = VALUES(politeness),
           loyalty = VALUES(loyalty),
           activity_pref = VALUES(activity_pref),
           response_delay_ms = VALUES(response_delay_ms),
           response_jitter_ms = VALUES(response_jitter_ms),
           mistake_rate = VALUES(mistake_rate)`,
        [
          m.character_guid,
          personality.skill_tier,
          personality.verbosity,
          personality.aggression,
          personality.risk_tolerance,
          personality.politeness,
          personality.loyalty,
          personality.activity_pref,
          personality.response_delay_ms,
          personality.response_jitter_ms,
          personality.mistake_rate,
        ],
      );
    }
    await conn.commit();
    console.log(
      JSON.stringify(
        {
          mode: "apply",
          bound: matches.length,
          dialect: dialectCfg.dialect,
        },
        null,
        2,
      ),
    );
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

if (import.meta.main) {
  main()
    .catch((err) => {
      console.error("FAILED:", err instanceof Error ? err.message : err);
      process.exitCode = 1;
    })
    .finally(closePool);
}
