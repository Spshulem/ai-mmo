import { resolveCoreDialect, type CoreDialect } from "./core-dialect.ts";

const MAX_PLAYERBOT_NAME_LENGTH = 12;

/**
 * Materialize a soul display name into the exact canonical form used by
 * AzerothCore's normalizePlayerName(): one leading capital, lowercase tail.
 * Numeric suffixes remain deterministic for direct-DB collision handling.
 */
export function materializePlayerbotName(soulName: string, suffix = 0): string {
  if (!Number.isSafeInteger(suffix) || suffix < 0) {
    throw new Error("playerbot name suffix must be a non-negative safe integer");
  }

  let letters = soulName.replace(/[^A-Za-z]/g, "").toLowerCase();
  if (letters.length < 3) letters = `soul${letters}`;

  const tail = suffix === 0 ? "" : String(suffix);
  if (tail.length >= MAX_PLAYERBOT_NAME_LENGTH) {
    throw new Error("playerbot name suffix leaves no room for a name");
  }
  const stem = letters.slice(0, MAX_PLAYERBOT_NAME_LENGTH - tail.length);
  const candidate = `${stem}${tail}`;
  return candidate.charAt(0).toUpperCase() + candidate.slice(1);
}

export function isCanonicalPlayerbotName(name: string): boolean {
  return /^[A-Z][a-z0-9]{1,11}$/.test(name);
}

// TrinityCore master (Forever) normalizePlayerName trims blanks (incl. NBSP and
// zero-width) and keeps only the first word, because the Classic 1.60 client
// sends "Name Surname" (ObjectMgr.cpp:157-185). AzerothCore does neither.
const FOREVER_NAME_BLANKS = /[ \t\u00A0\u200B-\u200F\uFEFF]/;

/** Mirrors the core's normalizePlayerName for an existing database name. */
export function canonicalizePlayerbotLookupName(name: string, dialect: CoreDialect = resolveCoreDialect().dialect): string {
  if (dialect === "forever") {
    const blanks = new RegExp(`^${FOREVER_NAME_BLANKS.source}+|${FOREVER_NAME_BLANKS.source}+$`, "g");
    name = name.replace(blanks, "").split(FOREVER_NAME_BLANKS)[0] ?? "";
  }
  const lowered = name.toLowerCase();
  return lowered.charAt(0).toUpperCase() + lowered.slice(1);
}
