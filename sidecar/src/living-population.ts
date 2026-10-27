import { createHash } from "node:crypto";
import { z } from "zod";
import {repairChatPunctuation} from './chat-encoding.ts';

export const ProfileModeSchema = z.enum(["player_like", "mixed", "character_rp"]);
export const PopulationTierSchema = z.enum(["simulated", "embodied", "hot"]);
export const PublicChannelSchema = z.enum(["general", "lfg", "trade"]);

const PlayWindowSchema = z.object({
  days: z.array(z.number().int().min(0).max(6)).min(1).max(7),
  start_hour: z.number().int().min(0).max(23),
  duration_hours: z.number().int().min(1).max(12),
});

export const SyntheticPlayerProfileSchema = z.object({
  profile_mode: ProfileModeSchema,
  fictional_region: z.string().min(2).max(64),
  timezone_name: z.string().min(3).max(64),
  age_band: z.enum(["18_24", "25_34", "35_44", "45_54", "55_plus"]),
  fictional_occupation: z.string().min(2).max(96),
  life_context: z.string().min(4).max(240),
  play_schedule: z.array(PlayWindowSchema).min(1).max(4),
  preferred_content: z.array(z.enum(["questing", "dungeons", "professions", "auction_house", "pvp", "exploration", "social"])).min(1).max(5),
  preferred_roles: z.array(z.enum(["tank", "healer", "melee_dps", "ranged_dps"])).min(1).max(3),
  skill_level: z.enum(["new", "casual", "experienced", "expert"]),
  chat_style: z.string().min(2).max(64),
  chat_cadence: z.enum(["quiet", "occasional", "social"]),
  rp_intensity: z.number().int().min(0).max(100),
  social_openness: z.number().int().min(0).max(100),
  helpfulness: z.number().int().min(0).max(100),
  competitiveness: z.number().int().min(0).max(100),
  disclosure_label: z.literal("AI-controlled synthetic player"),
  generator_version: z.literal("living-player-v1"),
  generation_seed: z.string().min(1).max(128),
});
export type SyntheticPlayerProfile = z.infer<typeof SyntheticPlayerProfileSchema>;

const REGIONS = [
  ["US Midwest", "America/Chicago"], ["US Northeast", "America/New_York"],
  ["US West Coast", "America/Los_Angeles"], ["US Mountain West", "America/Denver"],
  ["Eastern Canada", "America/Toronto"], ["United Kingdom", "Europe/London"],
] as const;
const OCCUPATIONS = ["warehouse shift lead", "middle-school teacher", "IT support specialist", "paramedic", "barista and student", "accountant", "electrician apprentice", "freelance designer", "night-shift nurse", "stay-at-home parent"];
const LIFE_CONTEXTS = ["plays after work to unwind", "usually logs in after the kids are asleep", "fits short sessions around classes", "plays longer on weekends with old friends", "returns to the game between rotating shifts", "likes helping newer players after finishing daily goals"];
const CHAT_STYLES = ["brief and practical", "dry humor, mostly lowercase", "friendly and question-oriented", "quiet until somebody needs help", "competitive but not hostile", "chatty during travel and downtime"];
const CONTENT = ["questing", "dungeons", "professions", "auction_house", "pvp", "exploration", "social"] as const;
const ROLES = ["tank", "healer", "melee_dps", "ranged_dps"] as const;

function u32(seed: string, field: string): number {
  return createHash("sha256").update(`${seed}:${field}`).digest().readUInt32BE(0);
}
function pick<T>(values: readonly T[], seed: string, field: string): T {
  return values[u32(seed, field) % values.length]!;
}
function score(seed: string, field: string, min = 0, width = 101): number {
  return min + (u32(seed, field) % width);
}

export function generateSyntheticPlayerProfile(soulId: number, populationSeed: string): SyntheticPlayerProfile {
  const seed = `${populationSeed}:${soulId}`;
  const modeRoll = score(seed, "mode");
  const profile_mode = modeRoll < 70 ? "player_like" : modeRoll < 92 ? "mixed" : "character_rp";
  const region = pick(REGIONS, seed, "region");
  const contentStart = u32(seed, "content") % CONTENT.length;
  const roleStart = u32(seed, "role") % ROLES.length;
  const rpBase = profile_mode === "player_like" ? score(seed, "rp", 0, 26)
    : profile_mode === "mixed" ? score(seed, "rp", 25, 51) : score(seed, "rp", 76, 25);
  return SyntheticPlayerProfileSchema.parse({
    profile_mode,
    fictional_region: region[0], timezone_name: region[1],
    age_band: pick(["18_24", "25_34", "35_44", "45_54", "55_plus"] as const, seed, "age"),
    fictional_occupation: pick(OCCUPATIONS, seed, "job"),
    life_context: pick(LIFE_CONTEXTS, seed, "life"),
    play_schedule: [{
      days: score(seed, "weekend") < 45 ? [0, 5, 6] : [1, 2, 3, 4, 5],
      start_hour: score(seed, "start", 17, 7), duration_hours: score(seed, "duration", 1, 5),
    }],
    preferred_content: [CONTENT[contentStart]!, CONTENT[(contentStart + 2) % CONTENT.length]!],
    preferred_roles: [ROLES[roleStart]!],
    skill_level: pick(["new", "casual", "experienced", "expert"] as const, seed, "skill"),
    chat_style: pick(CHAT_STYLES, seed, "chat"),
    chat_cadence: pick(["quiet", "occasional", "social"] as const, seed, "cadence"),
    rp_intensity: rpBase, social_openness: score(seed, "social", 25, 76),
    helpfulness: score(seed, "helpful", 20, 81), competitiveness: score(seed, "competitive", 10, 81),
    disclosure_label: "AI-controlled synthetic player",
    generator_version: "living-player-v1", generation_seed: seed,
  });
}

export interface AdmissionSignals {
  nearHuman?: boolean; inCombat?: boolean; inGroup?: boolean; inLfg?: boolean;
  inInstance?: boolean; scheduledNow?: boolean; recentRelationship?: boolean;
}
export function populationAdmission(signals: AdmissionSignals): { tier: z.infer<typeof PopulationTierSchema>; reason: string; priority: number } {
  if (signals.inCombat) return { tier: "hot", reason: "combat", priority: 1000 };
  if (signals.inInstance) return { tier: "hot", reason: "instance", priority: 950 };
  if (signals.inGroup) return { tier: "hot", reason: "group", priority: 900 };
  if (signals.inLfg) return { tier: "hot", reason: "lfg", priority: 850 };
  if (signals.nearHuman) return { tier: "hot", reason: "near_human", priority: 800 };
  if (signals.scheduledNow) return { tier: "embodied", reason: "scheduled_play", priority: signals.recentRelationship ? 650 : 500 };
  return { tier: "simulated", reason: "background_rotation", priority: signals.recentRelationship ? 250 : 100 };
}

export interface ChatEligibilityInput {
  nowMs: number; humansOnline: number; overnightSimulation: boolean;
  lastSoulPublicMs?: number; lastZonePublicMs?: number; lastGlobalPublicMs?: number;
  recentMessageHashes?: string[]; candidateMessage?: string;
  isReply?: boolean;
}
export function publicChatEligibility(input: ChatEligibilityInput): { allowed: boolean; reason: string } {
  if (input.humansOnline < 1 && !input.overnightSimulation) return { allowed: false, reason: "no_humans" };
  if (input.lastGlobalPublicMs && input.nowMs - input.lastGlobalPublicMs < 5_000) return { allowed: false, reason: "global_cooldown" };
  if (input.lastZonePublicMs && input.nowMs - input.lastZonePublicMs < 20_000) return { allowed: false, reason: "zone_cooldown" };
  if (input.lastSoulPublicMs && input.nowMs - input.lastSoulPublicMs < (input.isReply ? 40_000 : 5 * 60_000)) return { allowed: false, reason: "soul_cooldown" };
  if (input.candidateMessage) {
    const hash = messageHash(input.candidateMessage);
    if (input.recentMessageHashes?.includes(hash)) return { allowed: false, reason: "duplicate" };
  }
  return { allowed: true, reason: "eligible" };
}

export function messageHash(message: string): string {
  return createHash("sha256").update(message.trim().toLowerCase().replace(/\s+/g, " ")).digest("hex");
}

const CLIENT_TEXT_REPLACEMENTS = new Map<string, string>([
  ["‘", "'"], ["’", "'"], ["“", '"'], ["”", '"'],
  ["–", "-"], ["—", "-"], ["…", "..."], ["\u00a0", " "],
  ["•", "*"], ["�", "?"],
]);

export function normalizeClientText(value: string): string {
  return Array.from(repairChatPunctuation(value), (character) => {
    const replacement = CLIENT_TEXT_REPLACEMENTS.get(character);
    if (replacement != null) return replacement;
    const codePoint = character.codePointAt(0) ?? 0;
    if (codePoint > 0x7f) return "?";
    if (character === "\r" || character === "\n" || character === "\t") return " ";
    return character;
  }).join("");
}

export function profilePrompt(profile: SyntheticPlayerProfile): string {
  const mode = profile.profile_mode === "player_like"
    ? "Speak like the person behind a game character; use ordinary modern MMO chat, not fantasy tavern dialogue."
    : profile.profile_mode === "mixed"
      ? "Mostly use ordinary MMO chat, with occasional light in-world phrasing."
      : "You enjoy character roleplay, but remain concise and understandable to non-RP players.";
  return [
    mode,
    `You are a disclosed synthetic player profile (${profile.disclosure_label}), never an actual human.`,
    `Your fictional background is: ${profile.fictional_region}; ${profile.age_band}; ${profile.fictional_occupation}; ${profile.life_context}.`,
    `Timezone: ${profile.timezone_name}. Typical play schedule: ${JSON.stringify(profile.play_schedule)}.`,
    `Preferred content: ${profile.preferred_content.join(", ")}. Preferred roles: ${profile.preferred_roles.join(", ")}. Skill level: ${profile.skill_level}.`,
    `Chat style: ${profile.chat_style}. RP intensity ${profile.rp_intensity}/100.`,
    "Never invent a precise address, real employer, phone number, account, or claim to be a real identifiable person.",
  ].join("\n");
}
