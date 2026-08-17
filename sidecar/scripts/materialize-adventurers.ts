// Materialize adventurer souls into the numbered account pool that this exact
// mod-playerbots revision manages: <RandomBotAccountPrefix><number>.
//
// Run after the AzerothCore DB import + ai_mmo migrations, but before the
// first worldserver boot so Playerbots can discover these characters rather
// than filling every account slot with anonymous random bots.

import { createHash, randomBytes } from "node:crypto";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import type { PoolConnection } from "mysql2/promise";
import { pool, closePool } from "../src/db.ts";
import { materializePlayerbotName } from "../src/playerbot-name.ts";

dotenv.config({ path: resolve(dirname(fileURLToPath(import.meta.url)), "../../.env") });

interface SoulRow extends RowDataPacket {
  id: number;
  name: string;
  persona_json: unknown;
  character_guid: number | null;
}

interface AccountSlot {
  id: number;
  username: string;
  characters: number;
}

interface StartLocationRow extends RowDataPacket {
  race: number;
  class: number;
  map: number;
  zone: number;
  position_x: number;
  position_y: number;
  position_z: number;
  orientation: number;
}

const DRY_RUN = Bun.argv.includes("--dry-run");
const ACCOUNT_PREFIX = (process.env.PLAYERBOT_ACCOUNT_PREFIX ?? "aimsouls").toUpperCase();
const ACCOUNT_COUNT = Number(process.env.PLAYERBOT_ACCOUNT_COUNT ?? 5);
const MAX_SOUL_BOTS = Number(process.env.MAX_SOUL_BOTS ?? 50);
const CHARACTERS_PER_ACCOUNT = 10;

const RACE_MAP: Record<string, number> = {
  Human: 1, Orc: 2, Dwarf: 3, NightElf: 4, Undead: 5, Tauren: 6,
  Gnome: 7, Troll: 8, BloodElf: 10, Draenei: 11,
};
const CLASS_NAME_TO_ID: Record<string, number> = {
  warrior: 1, paladin: 2, hunter: 3, rogue: 4, priest: 5,
  deathknight: 6, "death knight": 6, dk: 6, shaman: 7, mage: 8,
  warlock: 9, druid: 11,
};

function classByOccupation(occupation: string): number {
  const value = occupation.toLowerCase();
  if (/(guard|militia|watch|levy|smith|hammer|forge|carter|hauler|loader|teamster|laborer|wheelwright|mason)/.test(value)) return 1;
  if (/(thief|errand|day labor|courier|runner|messenger)/.test(value)) return 4;
  if (/(scout|hunter|ranger|woods)/.test(value)) return 3;
  if (/(priest|temple|chapel|prayer|widow|matron|grandm|herb|pie|baker|cook|brew|ale|laund|wash|seamstress|tail)/.test(value)) return 5;
  if (/(mage|scribe|scholar|clerk|bookkeeper|tally|account)/.test(value)) return 8;
  return 1;
}

function sha1(...parts: Uint8Array[]): Buffer {
  const hash = createHash("sha1");
  for (const part of parts) hash.update(part);
  return hash.digest();
}

function littleEndianToBigInt(bytes: Uint8Array): bigint {
  let value = 0n;
  for (let index = bytes.length - 1; index >= 0; index--) {
    value = (value << 8n) | BigInt(bytes[index]!);
  }
  return value;
}

function bigIntToLittleEndian(value: bigint, length: number): Buffer {
  const output = Buffer.alloc(length);
  let remaining = value;
  for (let index = 0; index < length; index++) {
    output[index] = Number(remaining & 0xffn);
    remaining >>= 8n;
  }
  return output;
}

function modPow(base: bigint, exponent: bigint, modulus: bigint): bigint {
  let result = 1n;
  let factor = base % modulus;
  let power = exponent;
  while (power > 0n) {
    if (power & 1n) result = (result * factor) % modulus;
    factor = (factor * factor) % modulus;
    power >>= 1n;
  }
  return result;
}

// Byte-for-byte equivalent of AzerothCore SRP6::MakeRegistrationData:
// v = 7 ^ H(s || H(USERNAME:PASSWORD)) mod N, all BigNumbers little-endian.
export function makeRegistrationData(username: string, password: string): {
  salt: Buffer;
  verifier: Buffer;
} {
  const upperUser = username.toUpperCase();
  const upperPassword = password.toUpperCase();
  const salt = randomBytes(32);
  const identityHash = sha1(Buffer.from(`${upperUser}:${upperPassword}`, "utf8"));
  const x = littleEndianToBigInt(sha1(salt, identityHash));
  const modulus = BigInt("0x894B645E89E1535BBDAD5B8B290650530801B18EBFBF5E8FAB3C82872A3E9BB7");
  const verifier = bigIntToLittleEndian(modPow(7n, x, modulus), 32);
  return { salt, verifier };
}

async function ensureAccounts(connection: PoolConnection): Promise<AccountSlot[]> {
  const accounts: AccountSlot[] = [];
  for (let index = 0; index < ACCOUNT_COUNT; index++) {
    const username = `${ACCOUNT_PREFIX}${index}`;
    const [rows] = await connection.execute<RowDataPacket[]>(
      `SELECT a.id, COUNT(c.guid) AS character_count
       FROM acore_auth.account a
       LEFT JOIN acore_characters.characters c ON c.account = a.id
       WHERE a.username = ? GROUP BY a.id LIMIT 1`,
      [username],
    );
    if (rows[0]) {
      accounts.push({ id: Number(rows[0].id), username, characters: Number(rows[0].character_count) });
      continue;
    }

    if (DRY_RUN) {
      console.log(`[dry-run] create account ${username}`);
      accounts.push({ id: -(index + 1), username, characters: 0 });
      continue;
    }

    const { salt, verifier } = makeRegistrationData(username, username);
    const [created] = await connection.execute<ResultSetHeader>(
      `INSERT INTO acore_auth.account (username, salt, verifier, expansion, locked)
       VALUES (?, ?, ?, 2, 0)`,
      [username, salt, verifier],
    );
    await connection.execute(
      `INSERT IGNORE INTO acore_auth.realmcharacters (realmid, acctid, numchars)
       SELECT id, ?, 0 FROM acore_auth.realmlist`,
      [created.insertId],
    );
    accounts.push({ id: created.insertId, username, characters: 0 });
  }
  return accounts;
}

async function main(): Promise<void> {
  if (!Number.isInteger(ACCOUNT_COUNT) || ACCOUNT_COUNT < 1) throw new Error("PLAYERBOT_ACCOUNT_COUNT must be a positive integer");
  if (!Number.isInteger(MAX_SOUL_BOTS) || MAX_SOUL_BOTS < 1) throw new Error("MAX_SOUL_BOTS must be a positive integer");
  if (MAX_SOUL_BOTS > ACCOUNT_COUNT * CHARACTERS_PER_ACCOUNT) {
    throw new Error(`MAX_SOUL_BOTS=${MAX_SOUL_BOTS} exceeds the ${ACCOUNT_COUNT * CHARACTERS_PER_ACCOUNT} configured account slots`);
  }

  const db = pool();
  const connection = await db.getConnection();
  try {
    const [souls] = await connection.execute<SoulRow[]>(
      `SELECT s.id, s.name, s.persona_json, sp.character_guid
       FROM ai_mmo.soul s
       LEFT JOIN ai_mmo.soul_playerbot sp ON sp.soul_id = s.id
       WHERE s.is_adventurer = TRUE
       ORDER BY s.id LIMIT ${MAX_SOUL_BOTS}`,
    );
    const [countRows] = await connection.execute<RowDataPacket[]>(
      `SELECT COUNT(*) AS total FROM ai_mmo.soul WHERE is_adventurer = TRUE`,
    );
    const totalAdventurers = Number(countRows[0]?.total ?? 0);
    if (totalAdventurers > MAX_SOUL_BOTS) {
      console.warn(`materializing the first ${MAX_SOUL_BOTS} of ${totalAdventurers} adventurer souls (deterministic id order)`);
    }

    const accounts = await ensureAccounts(connection);
    const [startLocations] = await connection.execute<StartLocationRow[]>(
      `SELECT race, class, map, zone, position_x, position_y, position_z, orientation
       FROM acore_world.playercreateinfo ORDER BY race, class`,
    );
    const startsByRace = new Map<number, StartLocationRow[]>();
    for (const location of startLocations) {
      const entries = startsByRace.get(Number(location.race)) ?? [];
      entries.push(location);
      startsByRace.set(Number(location.race), entries);
    }
    const [maxRows] = await connection.execute<RowDataPacket[]>(
      `SELECT COALESCE(MAX(guid), 99999) AS max_guid FROM acore_characters.characters`,
    );
    let nextGuid = Math.max(100000, Number(maxRows[0]!.max_guid) + 1);
    let made = 0;
    let backfilled = 0;
    let existing = 0;
    let skipped = 0;

    for (const soul of souls) {
      if (soul.character_guid != null) {
        const [character] = await connection.execute<RowDataPacket[]>(
          `SELECT 1 FROM acore_characters.characters WHERE guid = ? LIMIT 1`,
          [soul.character_guid],
        );
        if (character[0]) { existing++; continue; }
        console.warn(`soul ${soul.id} has orphaned mapping to character ${soul.character_guid}; skipped`);
        skipped++;
        continue;
      }

      const persona = (typeof soul.persona_json === "string"
        ? JSON.parse(soul.persona_json)
        : soul.persona_json) as Record<string, unknown>;
      const race = RACE_MAP[String(persona.race ?? "Human")] ?? 1;
      const classHint = String(persona.class ?? "").toLowerCase().trim();
      let cls = CLASS_NAME_TO_ID[classHint] ?? classByOccupation(String(persona.occupation ?? ""));
      const gender = persona.gender === "F" ? 1 : 0;
      const raceStarts = startsByRace.get(race) ?? [];
      const exactStart = raceStarts.find((candidate) => Number(candidate.class) === cls);
      const start = exactStart ?? raceStarts[0];
      if (!start) {
        console.warn(`no playercreateinfo for race=${race}; soul ${soul.id} skipped`);
        skipped++;
        continue;
      }
      if (!exactStart) {
        console.warn(`race=${race} cannot be class=${cls}; soul ${soul.id} uses valid fallback class=${start.class}`);
        cls = Number(start.class);
      }

      let name = "";
      let backfill: { guid: number; account: number } | undefined;
      for (let attempt = 0; attempt < 100; attempt++) {
        const candidate = materializePlayerbotName(soul.name, attempt);
        const [matches] = await connection.execute<RowDataPacket[]>(
          `SELECT c.guid, c.account, a.username
           FROM acore_characters.characters c
           JOIN acore_auth.account a ON a.id = c.account
           WHERE c.name = ? LIMIT 1`,
          [candidate],
        );
        if (!matches[0]) { name = candidate; break; }
        if (String(matches[0].username).startsWith(ACCOUNT_PREFIX)) {
          const [mapped] = await connection.execute<RowDataPacket[]>(
            `SELECT 1 FROM ai_mmo.soul_playerbot WHERE character_guid = ? LIMIT 1`,
            [matches[0].guid],
          );
          if (!mapped[0]) {
            name = candidate;
            backfill = { guid: Number(matches[0].guid), account: Number(matches[0].account) };
            break;
          }
        }
      }
      if (!name) { console.warn(`no unique name for soul ${soul.id}`); skipped++; continue; }

      if (DRY_RUN) {
        console.log(`[dry-run] ${backfill ? "backfill" : "create"} ${name} for soul ${soul.id}`);
        if (backfill) backfilled++; else made++;
        continue;
      }

      if (backfill) {
        await connection.execute(
          `INSERT INTO ai_mmo.soul_playerbot (soul_id, character_guid, account_id, race, class, level)
           SELECT ?, c.guid, c.account, c.race, c.class, c.level
           FROM acore_characters.characters c WHERE c.guid = ?`,
          [soul.id, backfill.guid],
        );
        backfilled++;
        continue;
      }

      const account = accounts.find((candidate) => candidate.characters < CHARACTERS_PER_ACCOUNT);
      if (!account) { console.warn(`no account slot for soul ${soul.id}`); skipped++; continue; }

      await connection.beginTransaction();
      try {
        const guid = nextGuid++;
        await connection.execute(
          `INSERT INTO acore_characters.characters
            (guid, account, name, race, class, gender, level, xp, money, map,
             zone, position_x, position_y, position_z, orientation, taximask,
             health, power1, innTriggerId)
           VALUES (?, ?, ?, ?, ?, ?, 1, 0, 100, ?, ?, ?, ?, ?, ?,
             '0 0 0 0 0 0 0 0', 100, 100, 0)`,
          [
            guid, account.id, name, race, cls, gender,
            start.map, start.zone, start.position_x, start.position_y,
            start.position_z, start.orientation,
          ],
        );
        await connection.execute(
          `INSERT INTO acore_characters.character_homebind
            (guid, mapId, zoneId, posX, posY, posZ)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [guid, start.map, start.zone, start.position_x, start.position_y, start.position_z],
        );
        await connection.execute(
          `INSERT INTO ai_mmo.soul_playerbot (soul_id, character_guid, account_id, race, class, level)
           VALUES (?, ?, ?, ?, ?, 1)`,
          [soul.id, guid, account.id, race, cls],
        );
        await connection.commit();
        account.characters++;
        made++;
      } catch (error) {
        await connection.rollback();
        throw error;
      }
    }

    if (!DRY_RUN) {
      // Repair any direct-SQL character created by an earlier interrupted run
      // before this script began creating the required homebind row.
      await connection.execute(
        `INSERT IGNORE INTO acore_characters.character_homebind
          (guid, mapId, zoneId, posX, posY, posZ)
         SELECT c.guid, pci.map, pci.zone, pci.position_x, pci.position_y, pci.position_z
         FROM ai_mmo.soul_playerbot sp
         JOIN acore_characters.characters c ON c.guid = sp.character_guid
         JOIN acore_world.playercreateinfo pci ON pci.race = c.race AND pci.class = c.class`,
      );
      for (const account of accounts) {
        await connection.execute(
          `UPDATE acore_auth.realmcharacters rc
           SET numchars = (SELECT COUNT(*) FROM acore_characters.characters c WHERE c.account = ?)
           WHERE rc.acctid = ?`,
          [account.id, account.id],
        );
      }
    }

    console.log(`materialized=${made} backfilled=${backfilled} existing=${existing} skipped=${skipped}${DRY_RUN ? " (dry-run)" : ""}`);
  } finally {
    connection.release();
    await closePool();
  }
}

if (import.meta.main) {
  main().catch((error) => {
    console.error("FAILED:", error);
    process.exitCode = 1;
  });
}
