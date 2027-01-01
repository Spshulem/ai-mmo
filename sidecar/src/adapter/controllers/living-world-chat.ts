// Living World Real-Player Chat & Chat-Driven Group Finding Controller.
//
// Brings authentic Classic WoW social gameplay to both autonomous bots and human players:
//   1. Autonomous LFM/LFG recruitment in General / LookingForGroup grounded in real
//      instance names, live group sizes, and real missing roles (tank / healer / dps).
//   2. Chat-driven group joining (bot-to-bot AND human-to-bot): eligible bots reply in
//      chat ("inv 60 priest", "38 warrior tank here inv") and actually join via
//      group.invite; humans replying "inv" / "lfg" / "lfm" in General/LFG/Trade/whisper
//      receive real invites or bot volunteers.
//   3. Grounded Trade chat AH announcements wired from real AuctionLedger listings
//      ("WTS x20 [Runecloth] 3g 50s on AH"), strictly throttled per faction and bot.
//   4. In-group /party and /raid tactical & social callouts grounded in live state
//      ("oom drinking", "ready", "pulling", "care pat", "gz" on boss kill or level-up,
//      "mb run back" on wipe).
//
// Works out of the box with zero external LLM calls ($0 offline) and cleanly alongside
// Living World v3 and optional LLM chatter.

import type { TrackedAuctionListing } from "../../living-world-v3/auction-ledger.ts";
import type { BodyV3State } from "../../living-world-v3/types.ts";
import { WATCHED_MARKET_ITEMS } from "../../living-world-v3/market.ts";
import { acked } from "../chat-observe.ts";
import type { BotState, EventOf, PlayerRef } from "../protocol.ts";
import type { AdapterContext, Controller } from "../runtime.ts";
import { worldView } from "../world-state.ts";

export type ClassicRole = "tank" | "healer" | "dps";

export interface ClassicInstanceDef {
  id: string;
  shortName: string;
  fullName: string;
  aliases: readonly string[];
  map: number;
  activity: number;
  minLevel: number;
  maxLevel: number;
  targetSize: number;
  minRequired: number;
  tanksNeeded: number;
  healersNeeded: number;
  isRaid: boolean;
  /** Optional faction restriction: 0 = Alliance, 1 = Horde, undefined = both. */
  teamOnly?: 0 | 1;
}

export const CLASSIC_INSTANCES: readonly ClassicInstanceDef[] = [
  { id: "rfc", shortName: "RFC", fullName: "Ragefire Chasm", aliases: ["rfc", "ragefire", "ragefire chasm"], map: 389, activity: 800, minLevel: 13, maxLevel: 19, targetSize: 5, minRequired: 4, tanksNeeded: 1, healersNeeded: 1, isRaid: false, teamOnly: 1 },
  { id: "dm", shortName: "DM", fullName: "Deadmines", aliases: ["dm", "vc", "deadmines", "vancleef"], map: 36, activity: 799, minLevel: 17, maxLevel: 24, targetSize: 5, minRequired: 4, tanksNeeded: 1, healersNeeded: 1, isRaid: false, teamOnly: 0 },
  { id: "wc", shortName: "WC", fullName: "Wailing Caverns", aliases: ["wc", "wailing caverns"], map: 43, activity: 796, minLevel: 17, maxLevel: 25, targetSize: 5, minRequired: 4, tanksNeeded: 1, healersNeeded: 1, isRaid: false },
  { id: "sfk", shortName: "SFK", fullName: "Shadowfang Keep", aliases: ["sfk", "shadowfang", "shadowfang keep"], map: 33, activity: 801, minLevel: 22, maxLevel: 30, targetSize: 5, minRequired: 4, tanksNeeded: 1, healersNeeded: 1, isRaid: false },
  { id: "bfd", shortName: "BFD", fullName: "Blackfathom Deeps", aliases: ["bfd", "blackfathom", "blackfathom deeps"], map: 48, activity: 802, minLevel: 23, maxLevel: 32, targetSize: 5, minRequired: 4, tanksNeeded: 1, healersNeeded: 1, isRaid: false },
  { id: "stocks", shortName: "Stocks", fullName: "The Stockade", aliases: ["stocks", "stockade", "stockades"], map: 34, activity: 803, minLevel: 23, maxLevel: 30, targetSize: 5, minRequired: 4, tanksNeeded: 1, healersNeeded: 1, isRaid: false, teamOnly: 0 },
  { id: "gnomer", shortName: "Gnomer", fullName: "Gnomeregan", aliases: ["gnomer", "gnomeregan"], map: 90, activity: 804, minLevel: 28, maxLevel: 36, targetSize: 5, minRequired: 4, tanksNeeded: 1, healersNeeded: 1, isRaid: false },
  { id: "rfk", shortName: "RFK", fullName: "Razorfen Kraul", aliases: ["rfk", "kraul", "razorfen kraul"], map: 47, activity: 805, minLevel: 29, maxLevel: 37, targetSize: 5, minRequired: 4, tanksNeeded: 1, healersNeeded: 1, isRaid: false },
  { id: "sm_gy", shortName: "SM GY", fullName: "Scarlet Monastery Graveyard", aliases: ["sm gy", "smgy", "graveyard"], map: 189, activity: 806, minLevel: 30, maxLevel: 37, targetSize: 5, minRequired: 4, tanksNeeded: 1, healersNeeded: 1, isRaid: false },
  { id: "sm_lib", shortName: "SM Lib", fullName: "Scarlet Monastery Library", aliases: ["sm lib", "smlib", "library"], map: 189, activity: 807, minLevel: 33, maxLevel: 40, targetSize: 5, minRequired: 4, tanksNeeded: 1, healersNeeded: 1, isRaid: false },
  { id: "sm_arm", shortName: "SM Arm", fullName: "Scarlet Monastery Armory", aliases: ["sm arm", "smarm", "armory"], map: 189, activity: 808, minLevel: 35, maxLevel: 43, targetSize: 5, minRequired: 4, tanksNeeded: 1, healersNeeded: 1, isRaid: false },
  { id: "sm_cath", shortName: "SM Cath", fullName: "Scarlet Monastery Cathedral", aliases: ["sm cath", "smcath", "cathedral", "sm"], map: 189, activity: 809, minLevel: 37, maxLevel: 45, targetSize: 5, minRequired: 4, tanksNeeded: 1, healersNeeded: 1, isRaid: false },
  { id: "rfd", shortName: "RFD", fullName: "Razorfen Downs", aliases: ["rfd", "downs", "razorfen downs"], map: 129, activity: 810, minLevel: 37, maxLevel: 46, targetSize: 5, minRequired: 4, tanksNeeded: 1, healersNeeded: 1, isRaid: false },
  { id: "ulda", shortName: "Ulda", fullName: "Uldaman", aliases: ["ulda", "uldaman"], map: 70, activity: 811, minLevel: 41, maxLevel: 50, targetSize: 5, minRequired: 4, tanksNeeded: 1, healersNeeded: 1, isRaid: false },
  { id: "zf", shortName: "ZF", fullName: "Zul'Farrak", aliases: ["zf", "zulfarrak", "zul'farrak"], map: 209, activity: 812, minLevel: 44, maxLevel: 52, targetSize: 5, minRequired: 4, tanksNeeded: 1, healersNeeded: 1, isRaid: false },
  { id: "mara", shortName: "Mara", fullName: "Maraudon", aliases: ["mara", "maraudon"], map: 349, activity: 813, minLevel: 46, maxLevel: 55, targetSize: 5, minRequired: 4, tanksNeeded: 1, healersNeeded: 1, isRaid: false },
  { id: "st", shortName: "ST", fullName: "Sunken Temple", aliases: ["st", "sunken temple", "atal'hakkar"], map: 109, activity: 814, minLevel: 49, maxLevel: 57, targetSize: 5, minRequired: 4, tanksNeeded: 1, healersNeeded: 1, isRaid: false },
  { id: "brd", shortName: "BRD", fullName: "Blackrock Depths", aliases: ["brd", "blackrock depths"], map: 230, activity: 815, minLevel: 52, maxLevel: 60, targetSize: 5, minRequired: 4, tanksNeeded: 1, healersNeeded: 1, isRaid: false },
  { id: "lbrs", shortName: "LBRS", fullName: "Lower Blackrock Spire", aliases: ["lbrs", "lower blackrock"], map: 229, activity: 816, minLevel: 55, maxLevel: 60, targetSize: 5, minRequired: 4, tanksNeeded: 1, healersNeeded: 1, isRaid: false },
  { id: "strat", shortName: "Strat", fullName: "Stratholme", aliases: ["strat", "stratholme", "strat ud", "strat live"], map: 329, activity: 817, minLevel: 56, maxLevel: 60, targetSize: 5, minRequired: 4, tanksNeeded: 1, healersNeeded: 1, isRaid: false },
  { id: "scholo", shortName: "Scholo", fullName: "Scholomance", aliases: ["scholo", "scholomance"], map: 289, activity: 818, minLevel: 56, maxLevel: 60, targetSize: 5, minRequired: 4, tanksNeeded: 1, healersNeeded: 1, isRaid: false },
  { id: "dm_e", shortName: "DM East", fullName: "Dire Maul East", aliases: ["dm east", "dme", "dire maul"], map: 429, activity: 819, minLevel: 55, maxLevel: 60, targetSize: 5, minRequired: 4, tanksNeeded: 1, healersNeeded: 1, isRaid: false },
  { id: "ubrs", shortName: "UBRS", fullName: "Upper Blackrock Spire", aliases: ["ubrs", "upper blackrock"], map: 229, activity: 214272, minLevel: 58, maxLevel: 60, targetSize: 10, minRequired: 6, tanksNeeded: 2, healersNeeded: 2, isRaid: true },
  { id: "zg", shortName: "ZG", fullName: "Zul'Gurub", aliases: ["zg", "zulgurub", "zul'gurub"], map: 309, activity: 836, minLevel: 60, maxLevel: 60, targetSize: 20, minRequired: 12, tanksNeeded: 2, healersNeeded: 4, isRaid: true },
  { id: "aq20", shortName: "AQ20", fullName: "Ruins of Ahn'Qiraj", aliases: ["aq20", "ruins of aq", "ruins of ahn'qiraj"], map: 509, activity: 837, minLevel: 60, maxLevel: 60, targetSize: 20, minRequired: 12, tanksNeeded: 2, healersNeeded: 4, isRaid: true },
  { id: "ony", shortName: "Onyxia", fullName: "Onyxia's Lair", aliases: ["ony", "onyxia", "onyxia's lair"], map: 249, activity: 838, minLevel: 60, maxLevel: 60, targetSize: 20, minRequired: 12, tanksNeeded: 2, healersNeeded: 4, isRaid: true },
  { id: "mc", shortName: "MC", fullName: "Molten Core", aliases: ["mc", "molten core"], map: 409, activity: 839, minLevel: 60, maxLevel: 60, targetSize: 20, minRequired: 12, tanksNeeded: 2, healersNeeded: 4, isRaid: true },
  { id: "bwl", shortName: "BWL", fullName: "Blackwing Lair", aliases: ["bwl", "blackwing lair"], map: 469, activity: 840, minLevel: 60, maxLevel: 60, targetSize: 20, minRequired: 12, tanksNeeded: 2, healersNeeded: 4, isRaid: true },
];

const CLASSIC_RAID_MAPS = new Set([229, 249, 309, 409, 469, 509, 531, 533]);
const CAPITAL_ZONES = new Set([1519, 1537, 1657, 1637, 1638, 1497]);

const CLASS_NAMES: Record<number, string> = {
  1: "warrior",
  2: "paladin",
  3: "hunter",
  4: "rogue",
  5: "priest",
  7: "shaman",
  8: "mage",
  9: "warlock",
  11: "druid",
};

const CASTER_CLASSES = new Set([2, 5, 7, 8, 9, 11]);

// Notable Classic WoW item names for Trade chat AH announcements (supplements WATCHED_MARKET_ITEMS).
const NOTABLE_ITEM_NAMES = new Map<number, string>([
  ...WATCHED_MARKET_ITEMS.map((item) => [item.entry, item.name] as [number, string]),
  [12363, "Arcane Crystal"],
  [12360, "Arcanite Bar"],
  [12811, "Righteous Orb"],
  [14342, "Mooncloth"],
  [15417, "Devilsaur Leather"],
  [13452, "Elixir of the Mongoose"],
  [13510, "Flask of the Titans"],
  [13511, "Flask of Distilled Wisdom"],
  [13512, "Flask of Supreme Power"],
  [13457, "Greater Fire Protection Potion"],
  [13458, "Greater Nature Protection Potion"],
  [13459, "Greater Shadow Protection Potion"],
  [14344, "Large Brilliant Shard"],
  [16203, "Greater Eternal Essence"],
  [7076, "Essence of Earth"],
  [7078, "Essence of Fire"],
  [7080, "Essence of Water"],
  [7082, "Essence of Air"],
  [12808, "Essence of Undeath"],
  [12644, "Dense Grinding Stone"],
  [8170, "Rugged Leather"],
  [14048, "Bolt of Runecloth"],
  [12359, "Thorium Bar"],
  [3860, "Mithril Bar"],
  [3859, "Steel Bar"],
  [13464, "Golden Sansam"],
  [13463, "Dreamfoil"],
  [13465, "Mountain Silversage"],
  [13466, "Plaguebloom"],
  [13467, "Icecap"],
  [12640, "Lionheart Helm"],
  [15062, "Devilsaur Leggings"],
  [15063, "Devilsaur Gauntlets"],
]);

export interface LivingWorldChatConfig {
  enabled: boolean;
  lfmGlobalCooldownMs: number;
  tradeGlobalCooldownMs: number;
  groupCalloutCooldownMs: number;
  perBotCooldownMs: number;
  recruitmentTickMs: number;
  recruitmentMaxAgeMs: number;
  maxOpenListingsPerTeam: number;
}

function parseMs(val: string | undefined, fallback: number, min: number): number {
  if (!val) return fallback;
  const n = Number.parseInt(val, 10);
  return Number.isFinite(n) && n >= min ? n : fallback;
}

export function livingWorldChatConfig(env: Record<string, string | undefined> = process.env): LivingWorldChatConfig {
  const explicit = env.AI_MMO_LIVING_WORLD_CHAT;
  const enabled = explicit === "1" || (explicit !== "0" && env.AI_MMO_LIVING_WORLD_V3 === "1");
  return {
    enabled,
    lfmGlobalCooldownMs: parseMs(env.AI_MMO_LFM_COOLDOWN_MS, 45_000, 1_000),
    tradeGlobalCooldownMs: parseMs(env.AI_MMO_TRADE_COOLDOWN_MS, 90_000, 1_000),
    groupCalloutCooldownMs: parseMs(env.AI_MMO_GROUP_CALLOUT_COOLDOWN_MS, 25_000, 1_000),
    perBotCooldownMs: parseMs(env.AI_MMO_CHAT_BOT_COOLDOWN_MS, 180_000, 5_000),
    recruitmentTickMs: parseMs(env.AI_MMO_LFM_TICK_MS, 20_000, 1_000),
    recruitmentMaxAgeMs: 180_000,
    maxOpenListingsPerTeam: 2,
  };
}

export function isCapitalZone(zoneId: number): boolean {
  return CAPITAL_ZONES.has(zoneId);
}

export function inferBotRole(bot: Pick<BotState, "role" | "class">): ClassicRole {
  if (bot.role === "tank") return "tank";
  if (bot.role === "healer") return "healer";
  if (bot.role === "damage") return "dps";
  // Fallback when native role hasn't been stamped yet.
  if (bot.class === 1) return "tank";
  if (bot.class === 5) return "healer";
  return "dps";
}

export function canFillRole(bot: Pick<BotState, "role" | "class">, wanted: ClassicRole): boolean {
  const primary = inferBotRole(bot);
  if (primary === wanted) return true;
  if (wanted === "tank") return bot.class === 1 || bot.class === 2 || bot.class === 11;
  if (wanted === "healer") return bot.class === 5 || bot.class === 2 || bot.class === 7 || bot.class === 11;
  return true;
}

export interface RosterMember {
  guid: number;
  name: string;
  role: ClassicRole;
  isBot: boolean;
}

export interface RecruitingListing {
  leaderGuid: number;
  leaderName: string;
  team: 0 | 1;
  instance: ClassicInstanceDef;
  members: RosterMember[];
  createdAtMs: number;
  lastAnnouncedMs: number;
  lastJoinMs: number;
  announceCount: number;
  launched: boolean;
}

export interface MissingRoles {
  tanks: number;
  healers: number;
  dps: number;
  totalNeeded: number;
}

export function computeMissingRoles(instance: ClassicInstanceDef, members: readonly RosterMember[]): MissingRoles {
  let tanks = 0;
  let healers = 0;
  for (const m of members) {
    if (m.role === "tank") tanks += 1;
    else if (m.role === "healer") healers += 1;
  }
  const totalNeeded = Math.max(0, instance.targetSize - members.length);
  const needTanks = Math.min(totalNeeded, Math.max(0, instance.tanksNeeded - tanks));
  const remAfterTanks = Math.max(0, totalNeeded - needTanks);
  const needHealers = Math.min(remAfterTanks, Math.max(0, instance.healersNeeded - healers));
  const needDps = Math.max(0, totalNeeded - needTanks - needHealers);
  return { tanks: needTanks, healers: needHealers, dps: needDps, totalNeeded };
}

export function formatLfmCall(listing: RecruitingListing, missing: MissingRoles, seed: number): string {
  const cur = listing.members.length;
  const target = listing.instance.targetSize;
  const name = listing.instance.shortName;
  const parts: string[] = [];
  if (missing.tanks > 0) parts.push(missing.tanks === 1 ? "tank" : `${missing.tanks} tanks`);
  if (missing.healers > 0) parts.push(missing.healers === 1 ? "healer" : `${missing.healers} healers`);
  if (missing.dps > 0) parts.push(missing.dps === 1 ? "1 dps" : `${missing.dps} dps`);

  const roleClause =
    parts.length === 0
      ? "almost ready"
      : parts.length === 2
        ? `need ${parts[0]} + ${parts[1]}`
        : `need ${parts.join(", ")}`;

  const variants = [
    `LFM ${name} ${cur}/${target} ${roleClause}`,
    `LF${missing.totalNeeded}M ${name} (${cur}/${target}) - ${roleClause}`,
    `LFM ${name} ${cur}/${target} ${roleClause}, pst or reply inv`,
  ];
  return variants[Math.abs(seed) % variants.length]!;
}

export function formatBotJoinReply(bot: Pick<BotState, "level" | "class">, role: ClassicRole, seed: number): string {
  const cls = CLASS_NAMES[bot.class] ?? "dps";
  const lvl = Math.max(1, bot.level || 1);
  if (role === "tank") {
    const lines = [`${lvl} ${cls} tank here inv`, `inv ${lvl} ${cls} tank`, `can tank, ${lvl} ${cls} inv`];
    return lines[Math.abs(seed) % lines.length]!;
  }
  if (role === "healer") {
    const lines = [`inv ${lvl} ${cls}`, `${lvl} ${cls} healer here inv`, `can heal, ${lvl} ${cls} inv`];
    return lines[Math.abs(seed) % lines.length]!;
  }
  const lines = [`inv ${lvl} ${cls}`, `${lvl} ${cls} dps inv`, `inv ${lvl} ${cls} dps`];
  return lines[Math.abs(seed) % lines.length]!;
}

export function formatCopperPrice(copper: number): string {
  const total = Math.max(0, Math.floor(copper));
  const g = Math.floor(total / 10_000);
  const s = Math.floor((total % 10_000) / 100);
  const c = total % 100;
  if (g > 0 && s > 0) return `${g}g ${s}s`;
  if (g > 0) return `${g}g`;
  if (s > 0) return `${s}s`;
  return `${Math.max(1, c)}c`;
}

export function itemNameForEntry(itemEntry: number): string | null {
  return NOTABLE_ITEM_NAMES.get(itemEntry) ?? null;
}

export function formatTradeAnnouncement(listing: TrackedAuctionListing, itemName: string, seed: number): string {
  const totalPrice = listing.unitPriceCopper * Math.max(1, listing.totalQty);
  const priceStr = formatCopperPrice(totalPrice);
  const qtyPrefix = listing.totalQty > 1 ? `x${listing.totalQty} ` : "";
  const variants = [
    `WTS ${qtyPrefix}[${itemName}] ${priceStr} on AH`,
    `WTS ${qtyPrefix}[${itemName}] listed on AH for ${priceStr}`,
    `WTS ${qtyPrefix}[${itemName}] - up on AH (${priceStr})`,
  ];
  return variants[Math.abs(seed) % variants.length]!;
}

export function findInstanceInText(text: string): ClassicInstanceDef | null {
  const lower = ` ${text.toLowerCase().replace(/[^a-z0-9'\s]/g, " ").replace(/\s+/g, " ").trim()} `;
  // Match longest alias first so "sm cath" matches before "sm", "dm east" before "dm".
  let best: { def: ClassicInstanceDef; len: number } | null = null;
  for (const def of CLASSIC_INSTANCES) {
    for (const alias of def.aliases) {
      if (lower.includes(` ${alias} `)) {
        if (!best || alias.length > best.len) {
          best = { def, len: alias.length };
        }
      }
    }
  }
  return best?.def ?? null;
}

export function extractRolesFromText(text: string): ClassicRole[] {
  const lower = text.toLowerCase();
  const roles: ClassicRole[] = [];
  if (/\b(tank|tanks|mt|ot|prot|bear)\b/.test(lower)) roles.push("tank");
  if (/\b(heal|heals|healer|healers|resto|holy|priest)\b/.test(lower)) roles.push("healer");
  if (/\b(dps|dd|mage|rogue|hunter|lock|warlock|fury|arms)\b/.test(lower)) roles.push("dps");
  return roles;
}

export type ParsedGroupChat =
  | { kind: "lfm"; instance: ClassicInstanceDef; neededRoles: ClassicRole[] }
  | { kind: "lfg"; instance: ClassicInstanceDef | null; role: ClassicRole | null }
  | { kind: "join_reply"; instance: ClassicInstanceDef | null; role: ClassicRole | null };

export function parsePlayerGroupChat(text: string): ParsedGroupChat | null {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 260) return null;
  const lower = trimmed.toLowerCase();
  const instance = findInstanceInText(lower);
  const roles = extractRolesFromText(lower);

  if (/\blf\d*m\b/.test(lower) || /\bneed\s+(\d+\s+)?(tank|heal|healer|dps|more)\b/.test(lower)) {
    if (!instance) return null;
    return { kind: "lfm", instance, neededRoles: roles.length > 0 ? roles : ["tank", "healer", "dps"] };
  }
  if (/\blfg\b/.test(lower) || /\blooking for group\b/.test(lower)) {
    return { kind: "lfg", instance, role: roles[0] ?? null };
  }
  if (
    /^inv\b/.test(lower) ||
    /\binv\s*me\b/.test(lower) ||
    /\binvite\b/.test(lower) ||
    /\bhere\s+inv\b/.test(lower) ||
    /\bcount me in\b/.test(lower) ||
    lower === "me" ||
    (roles.length > 0 && /\binv\b/.test(lower))
  ) {
    return { kind: "join_reply", instance, role: roles[0] ?? null };
  }
  return null;
}

interface BotCalloutMemory {
  wasOom: boolean;
  wasInCombat: boolean;
  wasAlive: boolean;
  map: number;
  instance: number;
}

interface LivingWorldChatState {
  listings: Map<number, RecruitingListing>; // keyed by leaderGuid
  lastLfmByTeam: Map<number, number>;
  lastTradeByTeam: Map<number, number>;
  lastBotChatAt: Map<number, number>;
  lastGroupCalloutAt: Map<string, number>;
  lastWipeCalloutAt: Map<string, number>;
  lastRecruitmentTickMs: number;
  botMem: Map<number, BotCalloutMemory>;
  pendingTradeListings: TrackedAuctionListing[];
  seq: number;
}

function getState(ctx: AdapterContext): LivingWorldChatState {
  return ctx.state<LivingWorldChatState>("living-world-chat", () => ({
    listings: new Map(),
    lastLfmByTeam: new Map(),
    lastTradeByTeam: new Map(),
    lastBotChatAt: new Map(),
    lastGroupCalloutAt: new Map(),
    lastWipeCalloutAt: new Map(),
    lastRecruitmentTickMs: 0,
    botMem: new Map(),
    pendingTradeListings: [],
    seq: 1,
  }));
}

function nextSeed(st: LivingWorldChatState): number {
  st.seq += 1;
  return st.seq;
}

function botAlive(b: BotState): boolean {
  return b.alive !== false && b.hp_pct > 0;
}

function botTeam(b: Pick<PlayerRef, "team" | "race">): 0 | 1 {
  if (b.team === 0 || b.team === 1) return b.team;
  // Classic race fallback: 1 Human, 3 Dwarf, 4 Night Elf, 7 Gnome = Alliance (0); 2 Orc, 5 Undead, 6 Tauren, 8 Troll = Horde (1)
  if (b.race === 2 || b.race === 5 || b.race === 6 || b.race === 8) return 1;
  return 0;
}

function isBotFreeForLfm(b: BotState): boolean {
  return (
    botAlive(b) &&
    !b.in_combat &&
    !b.in_group &&
    !b.in_dungeon &&
    !b.in_instance &&
    !b.in_battleground &&
    !b.in_bg_queue &&
    !b.bg_queued &&
    !CLASSIC_RAID_MAPS.has(b.map)
  );
}

function chooseInstanceForBot(bot: BotState, team: 0 | 1, seed: number): ClassicInstanceDef | null {
  const lvl = bot.level || 1;
  const eligible = CLASSIC_INSTANCES.filter(
    (d) => lvl >= d.minLevel && lvl <= d.maxLevel && (d.teamOnly === undefined || d.teamOnly === team),
  );
  if (eligible.length === 0) return null;
  // At level 60, give raids ~45% weight so both 5-man endgame dungeons and 20-man Classic raids form naturally.
  if (lvl >= 60) {
    const raids = eligible.filter((d) => d.isRaid);
    const dungeons = eligible.filter((d) => !d.isRaid);
    if (raids.length > 0 && (dungeons.length === 0 || seed % 10 < 5)) {
      return raids[seed % raids.length]!;
    }
    if (dungeons.length > 0) {
      return dungeons[seed % dungeons.length]!;
    }
  }
  return eligible[seed % eligible.length]!;
}

async function sendChannel(
  ctx: AdapterContext,
  st: LivingWorldChatState,
  botGuid: number,
  channel: "general" | "trade" | "lfg",
  text: string,
  now: number,
): Promise<boolean> {
  const res = await acked(ctx, { kind: "bot.channel", bot: botGuid, channel, text });
  if (res?.ok) {
    st.lastBotChatAt.set(botGuid, now);
    return true;
  }
  // Fallback from lfg -> general if LFG channel isn't joined yet.
  if (channel === "lfg") {
    const fb = await acked(ctx, { kind: "bot.channel", bot: botGuid, channel: "general", text });
    if (fb?.ok) {
      st.lastBotChatAt.set(botGuid, now);
      return true;
    }
  }
  return false;
}

async function sendGroupCallout(
  ctx: AdapterContext,
  st: LivingWorldChatState,
  groupKey: string,
  botGuid: number,
  isRaid: boolean,
  text: string,
  now: number,
  cooldownMs: number,
): Promise<boolean> {
  const last = st.lastGroupCalloutAt.get(groupKey) ?? 0;
  if (now - last < cooldownMs) return false;
  const res = await acked(ctx, {
    kind: "bot.group_chat",
    bot: botGuid,
    channel: isRaid ? "raid" : "party",
    text,
  });
  if (res?.ok) {
    st.lastGroupCalloutAt.set(groupKey, now);
    return true;
  }
  return false;
}

/** Public hook called by living-world-v3 when AuctionLedger sees a new real bot listing. */
export function enqueueAuctionTradeAnnouncement(ctx: AdapterContext, listing: TrackedAuctionListing): void {
  const cfg = livingWorldChatConfig();
  if (!cfg.enabled) return;
  if (!itemNameForEntry(listing.itemEntry)) return;
  if (listing.unitPriceCopper <= 0) return;
  const st = getState(ctx);
  if (st.pendingTradeListings.length >= 24) st.pendingTradeListings.shift();
  st.pendingTradeListings.push(listing);
}

/** Public hook called by living-world-v3 when a bot records a real boss kill in an instance. */
export async function notifyBossKillCallout(ctx: AdapterContext, body: BodyV3State): Promise<boolean> {
  const cfg = livingWorldChatConfig();
  if (!cfg.enabled) return false;
  if (!body.grouped || (!body.in_dungeon && !body.in_raid && !CLASSIC_RAID_MAPS.has(body.map))) return false;
  const st = getState(ctx);
  const now = ctx.now();
  const groupKey = `boss:${body.map}:${body.group_leader || body.guid}`;
  const lines = ["gz!", "nice kill!", "clean!", "gg!", "gz everyone"];
  const line = lines[nextSeed(st) % lines.length]!;
  return sendGroupCallout(
    ctx,
    st,
    groupKey,
    body.guid,
    body.in_raid || body.group_size > 5 || CLASSIC_RAID_MAPS.has(body.map),
    line,
    now,
    cfg.groupCalloutCooldownMs,
  );
}

/** Process one pending real AH listing into a throttled Trade chat callout. */
export async function processTradeAnnouncements(ctx: AdapterContext): Promise<boolean> {
  const cfg = livingWorldChatConfig();
  if (!cfg.enabled) return false;
  const st = getState(ctx);
  if (st.pendingTradeListings.length === 0) return false;
  const now = ctx.now();
  const botsByGuid = new Map(worldView(ctx).current.bots.map((b) => [b.guid, b]));

  while (st.pendingTradeListings.length > 0) {
    const listing = st.pendingTradeListings.shift()!;
    const itemName = itemNameForEntry(listing.itemEntry);
    if (!itemName) continue;
    const bot = botsByGuid.get(listing.sellerGuid);
    if (!bot || !botAlive(bot) || bot.in_combat || bot.in_dungeon || bot.in_instance) continue;
    // Prefer sellers currently in a capital city where Trade chat lives.
    if (bot.zone !== 0 && !isCapitalZone(bot.zone)) continue;
    const team = botTeam(bot);
    if (now - (st.lastTradeByTeam.get(team) ?? 0) < cfg.tradeGlobalCooldownMs) continue;
    if (now - (st.lastBotChatAt.get(bot.guid) ?? 0) < cfg.perBotCooldownMs) continue;

    const line = formatTradeAnnouncement(listing, itemName, nextSeed(st));
    const ok = await sendChannel(ctx, st, bot.guid, "trade", line, now);
    if (ok) {
      st.lastTradeByTeam.set(team, now);
      return true;
    }
  }
  return false;
}

/** Drive autonomous LFM creation, bot-to-bot chat joins, and instance launch. */
export async function tickLfmRecruitment(ctx: AdapterContext): Promise<void> {
  const cfg = livingWorldChatConfig();
  if (!cfg.enabled) return;
  const st = getState(ctx);
  const now = ctx.now();
  const bots = worldView(ctx).current.bots;
  if (bots.length === 0) return;
  const botsByGuid = new Map(bots.map((b) => [b.guid, b]));

  // 1. Prune expired, offline, or already-in-instance listings.
  for (const [leaderGuid, listing] of st.listings) {
    const leader = botsByGuid.get(leaderGuid);
    if (
      !leader ||
      !botAlive(leader) ||
      leader.in_dungeon ||
      leader.in_instance ||
      CLASSIC_RAID_MAPS.has(leader.map) ||
      listing.launched ||
      now - listing.createdAtMs > cfg.recruitmentMaxAgeMs
    ) {
      st.listings.delete(leaderGuid);
    }
  }

  // 2. Advance existing listings: let an eligible ungrouped bot reply in chat and join via group.invite, or launch when ready.
  for (const listing of [...st.listings.values()]) {
    const missing = computeMissingRoles(listing.instance, listing.members);
    const readyToLaunch =
      missing.totalNeeded === 0 ||
      (listing.members.length >= listing.instance.minRequired && now - listing.lastJoinMs >= 20_000);

    if (readyToLaunch) {
      listing.launched = true;
      const launchRes = await acked(ctx, {
        kind: "v3.instance_launch",
        bot: listing.leaderGuid,
        activity: listing.instance.activity,
      });
      if (launchRes?.ok) {
        await acked(ctx, {
          kind: "bot.group_chat",
          bot: listing.leaderGuid,
          channel: listing.instance.isRaid ? "raid" : "party",
          text: `full for ${listing.instance.shortName}, heading in!`,
        });
      }
      st.listings.delete(listing.leaderGuid);
      continue;
    }

    // Find one eligible ungrouped same-faction bot to answer this LFM in chat and join.
    const memberGuids = new Set(listing.members.map((m) => m.guid));
    const wantedRoles: ClassicRole[] = [];
    if (missing.tanks > 0) wantedRoles.push("tank");
    if (missing.healers > 0) wantedRoles.push("healer");
    if (missing.dps > 0) wantedRoles.push("dps");

    let candidate: { bot: BotState; role: ClassicRole } | null = null;
    for (const role of wantedRoles) {
      for (const b of bots) {
        if (memberGuids.has(b.guid) || !isBotFreeForLfm(b)) continue;
        if (botTeam(b) !== listing.team) continue;
        if (b.level < listing.instance.minLevel || b.level > listing.instance.maxLevel) continue;
        if (!canFillRole(b, role)) continue;
        candidate = { bot: b, role };
        break;
      }
      if (candidate) break;
    }

    if (candidate) {
      const reply = formatBotJoinReply(candidate.bot, candidate.role, nextSeed(st));
      const ch: "lfg" | "general" = listing.announceCount % 2 === 0 ? "lfg" : "general";
      await sendChannel(ctx, st, candidate.bot.guid, ch, reply, now);
      const inv = await acked(ctx, {
        kind: "group.invite",
        leader: listing.leaderGuid,
        member: candidate.bot.guid,
      });
      if (inv?.ok) {
        listing.members.push({
          guid: candidate.bot.guid,
          name: candidate.bot.name,
          role: candidate.role,
          isBot: true,
        });
        listing.lastJoinMs = now;
      }
      continue;
    }

    // Re-announce periodically if still short on roles and team LFM cooldown allows.
    if (
      now - listing.lastAnnouncedMs >= 60_000 &&
      now - (st.lastLfmByTeam.get(listing.team) ?? 0) >= cfg.lfmGlobalCooldownMs
    ) {
      const text = formatLfmCall(listing, missing, nextSeed(st));
      const ch: "lfg" | "general" = listing.announceCount % 2 === 0 ? "lfg" : "general";
      if (await sendChannel(ctx, st, listing.leaderGuid, ch, text, now)) {
        listing.lastAnnouncedMs = now;
        listing.announceCount += 1;
        st.lastLfmByTeam.set(listing.team, now);
      }
    }
  }

  // 3. Open a new recruitment listing if a faction has free capacity and level-eligible peers exist.
  for (const team of [0, 1] as const) {
    const openForTeam = [...st.listings.values()].filter((l) => l.team === team).length;
    if (openForTeam >= cfg.maxOpenListingsPerTeam) continue;
    if (now - (st.lastLfmByTeam.get(team) ?? 0) < cfg.lfmGlobalCooldownMs) continue;

    const freeBots = bots.filter(
      (b) =>
        botTeam(b) === team &&
        isBotFreeForLfm(b) &&
        b.level >= 13 &&
        now - (st.lastBotChatAt.get(b.guid) ?? 0) >= cfg.perBotCooldownMs,
    );
    if (freeBots.length < 2) continue;

    // Prefer bots in capitals/towns, fallback to any eligible free bot.
    const sorted = [...freeBots].sort((a, b) => Number(isCapitalZone(b.zone)) - Number(isCapitalZone(a.zone)));
    const leader = sorted[nextSeed(st) % Math.min(sorted.length, 8)]!;
    const inst = chooseInstanceForBot(leader, team, nextSeed(st));
    if (!inst) continue;

    // Ensure at least 1 other eligible peer exists before recruiting so we don't post dead LFMs.
    const peers = freeBots.filter((b) => b.guid !== leader.guid && b.level >= inst.minLevel && b.level <= inst.maxLevel);
    if (peers.length === 0) continue;

    const listing: RecruitingListing = {
      leaderGuid: leader.guid,
      leaderName: leader.name,
      team,
      instance: inst,
      members: [{ guid: leader.guid, name: leader.name, role: inferBotRole(leader), isBot: true }],
      createdAtMs: now,
      lastAnnouncedMs: now,
      lastJoinMs: now,
      announceCount: 1,
      launched: false,
    };
    const missing = computeMissingRoles(inst, listing.members);
    const text = formatLfmCall(listing, missing, nextSeed(st));
    const ch: "lfg" | "general" = inst.isRaid || nextSeed(st) % 2 === 0 ? "lfg" : "general";
    if (await sendChannel(ctx, st, leader.guid, ch, text, now)) {
      st.listings.set(leader.guid, listing);
      st.lastLfmByTeam.set(team, now);
    }
  }
}

/** Handle human General / LFG / Trade / Whisper chat for group joining and LFM/LFG responses. */
export async function handleHumanGroupChat(ctx: AdapterContext, event: EventOf<"player.chat">): Promise<boolean> {
  const cfg = livingWorldChatConfig();
  if (!cfg.enabled) return false;
  if (event.player.is_bot) return false;
  if (event.channel !== "general" && event.channel !== "lfg" && event.channel !== "trade" && event.channel !== "whisper") {
    return false;
  }

  const parsed = parsePlayerGroupChat(event.text);
  if (!parsed) return false;

  const st = getState(ctx);
  const now = ctx.now();
  const team = botTeam(event.player);
  const humanLevel = event.player.level || 60;
  const bots = worldView(ctx).current.bots;

  // Case 1: Human replies "inv" / "inv 60 priest" / "LFG <dungeon>" and a matching open bot listing exists.
  if (parsed.kind === "join_reply" || parsed.kind === "lfg") {
    const matchingListings = [...st.listings.values()].filter((l) => {
      if (l.team !== team || l.launched) return false;
      if (l.members.some((m) => m.guid === event.player.guid)) return false;
      if (l.members.length >= l.instance.targetSize) return false;
      if (event.channel === "whisper" && event.target && l.leaderGuid !== event.target.guid) return false;
      if (parsed.instance && l.instance.id !== parsed.instance.id) return false;
      // Generous +/- 4 level window for humans joining bot groups.
      return humanLevel >= Math.max(1, l.instance.minLevel - 4) && humanLevel <= Math.min(60, l.instance.maxLevel + 5);
    });

    const targetListing = matchingListings[0];
    if (targetListing) {
      const inv = await acked(ctx, {
        kind: "group.invite",
        leader: targetListing.leaderGuid,
        member: event.player.guid,
      });
      if (inv?.ok) {
        const humanRole: ClassicRole =
          parsed.role ?? (event.player.class === 1 ? "tank" : event.player.class === 5 ? "healer" : "dps");
        targetListing.members.push({
          guid: event.player.guid,
          name: event.player.name,
          role: humanRole,
          isBot: false,
        });
        targetListing.lastJoinMs = now;
        await acked(ctx, {
          kind: "bot.whisper",
          bot: targetListing.leaderGuid,
          to: event.player.guid,
          text: `inv sent! forming ${targetListing.instance.shortName} (${targetListing.members.length}/${targetListing.instance.targetSize})`,
        });
        return true;
      }
    }

    // If human typed "LFG <instance>" with no open bot listing, an eligible bot offers to group up.
    if (parsed.kind === "lfg" && parsed.instance) {
      const inst = parsed.instance;
      const volunteer = bots.find(
        (b) =>
          botTeam(b) === team &&
          isBotFreeForLfm(b) &&
          b.level >= inst.minLevel &&
          b.level <= inst.maxLevel,
      );
      if (volunteer) {
        const ch: "general" | "trade" | "lfg" = event.channel === "whisper" ? "lfg" : event.channel;
        await sendChannel(
          ctx,
          st,
          volunteer.guid,
          ch,
          `down for ${inst.shortName}, ${volunteer.level} ${CLASS_NAMES[volunteer.class] ?? "dps"} here - inv`,
          now,
        );
        return true;
      }
    }
    return false;
  }

  // Case 2: Human posts "LFM <instance> need <roles>" -> eligible same-faction bot replies in channel!
  if (parsed.kind === "lfm") {
    const inst = parsed.instance;
    const ch: "general" | "trade" | "lfg" = event.channel === "whisper" ? "lfg" : event.channel;
    for (const wanted of parsed.neededRoles) {
      const candidate = bots.find(
        (b) =>
          botTeam(b) === team &&
          isBotFreeForLfm(b) &&
          b.level >= Math.max(1, inst.minLevel - 2) &&
          b.level <= Math.min(60, inst.maxLevel + 3) &&
          canFillRole(b, wanted) &&
          now - (st.lastBotChatAt.get(b.guid) ?? 0) >= 30_000,
      );
      if (candidate) {
        const reply = formatBotJoinReply(candidate, wanted, nextSeed(st));
        if (await sendChannel(ctx, st, candidate.guid, ch, reply, now)) {
          return true;
        }
      }
    }
  }
  return false;
}

/** Observe in-instance bot snapshots and emit grounded /party & /raid tactical callouts. */
export async function tickGroupCallouts(ctx: AdapterContext): Promise<void> {
  const cfg = livingWorldChatConfig();
  if (!cfg.enabled) return;
  const st = getState(ctx);
  const now = ctx.now();
  const bots = worldView(ctx).current.bots;

  // Group bots by (map, instance) for wipe detection and callout throttling.
  const instanceBuckets = new Map<string, BotState[]>();

  for (const bot of bots) {
    const inInstance = Boolean(bot.in_dungeon || bot.in_instance || CLASSIC_RAID_MAPS.has(bot.map));
    const prev = st.botMem.get(bot.guid);
    const alive = botAlive(bot);
    const isRaid = CLASSIC_RAID_MAPS.has(bot.map);
    const groupKey = `${bot.map}:${bot.instance ?? 0}`;

    if (inInstance && bot.in_group) {
      const list = instanceBuckets.get(groupKey) ?? [];
      list.push(bot);
      instanceBuckets.set(groupKey, list);
    }

    const nextMem: BotCalloutMemory = {
      wasOom: prev?.wasOom ?? false,
      wasInCombat: bot.in_combat,
      wasAlive: alive,
      map: bot.map,
      instance: bot.instance ?? 0,
    };

    if (inInstance && bot.in_group && alive) {
      const role = inferBotRole(bot);
      const isManaUser = CASTER_CLASSES.has(bot.class);

      // 1. OOM drinking callout (healer/caster OOC under 35% mana)
      if (!bot.in_combat && isManaUser && bot.mana_pct < 35 && !nextMem.wasOom) {
        nextMem.wasOom = true;
        if (role === "healer" || bot.mana_pct < 25) {
          const lines = ["oom drinking", "sec drinking", "mana break"];
          await sendGroupCallout(
            ctx,
            st,
            `oom:${groupKey}`,
            bot.guid,
            isRaid,
            lines[nextSeed(st) % lines.length]!,
            now,
            cfg.groupCalloutCooldownMs,
          );
        }
      } else if (!bot.in_combat && nextMem.wasOom && bot.mana_pct >= 85) {
        // 2. Ready after drinking
        nextMem.wasOom = false;
        const lines = ["ready", "g2g", "mana good, ready"];
        await sendGroupCallout(
          ctx,
          st,
          `ready:${groupKey}`,
          bot.guid,
          isRaid,
          lines[nextSeed(st) % lines.length]!,
          now,
          cfg.groupCalloutCooldownMs,
        );
      } else if (prev && !prev.wasInCombat && bot.in_combat && role === "tank") {
        // 3. Tank pull callout (throttled generously so only occasional pulls call out)
        const lines = ["pulling", "inc", "care pat"];
        await sendGroupCallout(
          ctx,
          st,
          `pull:${groupKey}`,
          bot.guid,
          isRaid,
          lines[nextSeed(st) % lines.length]!,
          now,
          cfg.groupCalloutCooldownMs * 3,
        );
      }
    } else if (!inInstance) {
      nextMem.wasOom = false;
    }

    st.botMem.set(bot.guid, nextMem);
  }

  // 4. Wipe detection: >= 3 bots in an instance bucket and >= 65% dead.
  for (const [groupKey, members] of instanceBuckets) {
    if (members.length < 3) continue;
    const deadCount = members.filter((m) => !botAlive(m)).length;
    if (deadCount / members.length < 0.65) continue;
    const lastWipe = st.lastWipeCalloutAt.get(groupKey) ?? 0;
    if (now - lastWipe < 90_000) continue;
    st.lastWipeCalloutAt.set(groupKey, now);
    const speaker = members[0]!;
    const isRaid = CLASSIC_RAID_MAPS.has(speaker.map) || members.length > 5;
    const lines = ["mb run back", "oof wipe, releasing", "run back and rebuff"];
    await acked(ctx, {
      kind: "bot.group_chat",
      bot: speaker.guid,
      channel: isRaid ? "raid" : "party",
      text: lines[nextSeed(st) % lines.length]!,
    });
  }
}

/** Congratulate a grouped player/bot on level-up in /party or /raid. */
async function handleGroupLevelUp(ctx: AdapterContext, event: EventOf<"player.level">): Promise<void> {
  const cfg = livingWorldChatConfig();
  if (!cfg.enabled) return;
  const st = getState(ctx);
  const now = ctx.now();
  const team = botTeam(event.player);
  const peers = worldView(ctx).current.bots.filter(
    (b) =>
      b.guid !== event.player.guid &&
      b.in_group &&
      botAlive(b) &&
      botTeam(b) === team &&
      b.map === event.player.map &&
      (b.instance ?? 0) === (event.player.instance ?? 0),
  );
  if (peers.length === 0) return;
  const speaker = peers[nextSeed(st) % peers.length]!;
  const isRaid = CLASSIC_RAID_MAPS.has(speaker.map) || peers.length >= 5;
  const lines = ["gz!", "grats!", `gz ${event.player.name}!`];
  await sendGroupCallout(
    ctx,
    st,
    `ding:${speaker.map}:${speaker.instance ?? 0}`,
    speaker.guid,
    isRaid,
    lines[nextSeed(st) % lines.length]!,
    now,
    cfg.groupCalloutCooldownMs,
  );
}

export const livingWorldChatController: Controller<"world.snapshot" | "player.chat" | "player.level"> = {
  name: "living-world-chat",
  kinds: ["world.snapshot", "player.chat", "player.level"],
  handle(ctx, event) {
    const cfg = livingWorldChatConfig();
    if (!cfg.enabled) return;

    if (event.kind === "player.chat") {
      ctx.background("living-world-chat-human", async (bg) => {
        await handleHumanGroupChat(bg, event);
      });
      return;
    }

    if (event.kind === "player.level") {
      ctx.background("living-world-chat-ding", async (bg) => {
        await handleGroupLevelUp(bg, event);
      });
      return;
    }

    const st = getState(ctx);
    const now = ctx.now();
    ctx.background("living-world-chat-group", async (bg) => {
      await tickGroupCallouts(bg);
      await processTradeAnnouncements(bg);
    });

    if (now - st.lastRecruitmentTickMs >= cfg.recruitmentTickMs) {
      st.lastRecruitmentTickMs = now;
      ctx.background("living-world-chat-lfm", async (bg) => {
        await tickLfmRecruitment(bg);
      });
    }
  },
};
