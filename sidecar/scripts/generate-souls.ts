// Generate AI souls for a zone: communities first, then souls per community,
// then resolve cross-references.
//
// Usage:
//   bun run scripts/generate-souls.ts                         (default: Goldshire, 50 souls)
//   bun run scripts/generate-souls.ts --zone "Stormwind City" --count 200
//   bun run scripts/generate-souls.ts --out /tmp/my-souls.json
//
// Writes a single JSON file with the full batch. No DB writes — review the
// output, then we'll wire persistence in the next step.

import { z } from "zod";
import { writeFileSync } from "node:fs";
import type { RowDataPacket } from "mysql2";
import { completeStructured } from "../src/llm.ts";
import { env } from "../src/env.ts";
import { pool, closePool } from "../src/db.ts";

async function fetchExistingSoulNames(): Promise<string[]> {
  try {
    const [rows] = await pool().execute<Array<RowDataPacket & { name: string }>>(
      "SELECT name FROM soul",
    );
    return rows.map((r) => r.name);
  } catch {
    // DB unavailable / first run — fine, just return empty.
    return [];
  }
}

// ---------- CLI args ---------------------------------------------------------

function arg(name: string, fallback?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  if (i >= 0 && process.argv[i + 1]) return process.argv[i + 1];
  return fallback;
}

const zone = arg("zone", "Goldshire")!;
const totalCount = Number(arg("count", "50"));
const outPath = arg("out", `/tmp/souls-${zone.replace(/\s+/g, "-").toLowerCase()}.json`)!;
const factionHint = arg("faction", "alliance")!;

// ---------- LLM schemas ------------------------------------------------------

const CommunityKind = z.enum([
  "family",
  "work_crew",
  "guild",
  "neighborhood",
  "drinking_circle",
  "cult",
  "militia",
]);

const CommunitiesGenSchema = z.object({
  communities: z.array(
    z.object({
      name: z.string().describe("Distinctive in-world name, e.g. 'The Brightwood Family'"),
      kind: CommunityKind,
      description: z.string().describe("2-3 sentence backstory and current situation."),
      story_arc: z.string().describe("Ongoing narrative thread that ties members together."),
      target_member_count: z.number().int().min(3).max(15),
    }),
  ),
});

const Race = z.enum([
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
]);

const FamilyRelation = z.enum([
  "spouse",
  "child",
  "parent",
  "sibling",
  "grandparent",
  "grandchild",
  "cousin",
  "aunt_uncle",
  "niece_nephew",
  "in_law",
]);

const Aliveness = z.enum(["true", "false", "unknown"]);

const SoulPersonaSchema = z.object({
  name: z.string(),
  race: Race,
  gender: z.enum(["M", "F"]),
  age: z.number().int().min(15).max(180),
  occupation: z.string(),
  location: z.object({
    zone: z.string(),
    venue: z.string().describe("Specific building or area, e.g. 'Lion's Pride Inn'"),
    stationary: z.boolean().describe("True if the soul stays at one location all day."),
  }),
  family: z.array(
    z.object({
      name: z.string(),
      relation: FamilyRelation,
      alive: Aliveness,
      notes: z.string().describe("One short clause; empty string if none."),
    }),
  ),
  relationships: z.array(
    z.object({
      name: z.string().describe("Name of another in-world soul (any community, any zone)."),
      stance: z.string().describe("e.g. 'trusts', 'old grudge', 'secret rival', 'employer'"),
    }),
  ),
  schedule: z.object({
    morning: z.string(),
    afternoon: z.string(),
    night: z.string(),
  }),
  personality: z.string().describe("2-3 sentences. Be specific and grounded, not generic."),
  voice: z.object({
    dialect: z.string(),
    verbal_tics: z.array(z.string()),
  }),
  values: z.array(z.string()),
  secrets: z.array(z.string()),
  gossip_topics: z.array(z.string()),
  recent_events: z.array(z.string()),
  faction: z.object({
    loyalty: z.string().describe("e.g. 'Alliance, but distrusts SI:7'"),
    hatreds: z.array(z.string()),
  }),
  arc: z.string().describe("One-line character arc. e.g. 'From hopeful → grieving → dangerous'"),
});

const SoulsGenSchema = z.object({
  souls: z.array(SoulPersonaSchema),
});

type Community = z.infer<typeof CommunitiesGenSchema>["communities"][number];
type SoulPersona = z.infer<typeof SoulPersonaSchema>;

// ---------- prompt builders --------------------------------------------------

function communityPrompt(zone: string, faction: string, totalSouls: number): { system: string; user: string } {
  const targetCommunities = Math.max(3, Math.ceil(totalSouls / 10));
  return {
    system: [
      "You are a worldbuilder for a World of Warcraft: Wrath of the Lich King RP server.",
      "Generate believable, period-appropriate communities (families, work crews, drinking circles, etc.)",
      "for a specific zone. Each community will later be populated with 5–15 individual NPCs ('souls'),",
      "so design communities whose members will naturally cross-reference each other.",
      "Avoid clichés. Lean into specific, mundane, human details — not high fantasy.",
      "Each community must have a DISTINCT surname-family identifier when applicable (e.g. 'The Brightwood Family')",
      "so member souls can share a recognizable surname for the family-kind communities.",
    ].join(" "),
    user: [
      `Zone: ${zone} (${faction} faction).`,
      `Generate ~${targetCommunities} communities totaling roughly ${totalSouls} members combined.`,
      `Mix kinds: at least one family, one work crew, one drinking circle, one neighborhood.`,
      `Keep each community's story_arc concrete and small-scale (a missing daughter, a feud with a rival shop, a brewing labor dispute).`,
    ].join("\n"),
  };
}

function soulsPrompt(
  zone: string,
  faction: string,
  community: Community,
  otherCommunities: Community[],
  forbiddenNames: string[],
): { system: string; user: string } {
  return {
    system: [
      "You are a worldbuilder for a WoW: WotLK RP server. Generate the individual souls who make up a community.",
      "Each soul needs the FULL persona structure: name, race, gender, age, occupation, family, relationships,",
      "schedule, personality, voice, values, secrets, gossip topics, recent events, faction stance, character arc.",
      "",
      "CRITICAL RULES:",
      "- Each soul's `name` must be UNIQUE — never reuse a name already used in this batch.",
      "- For family-kind communities, members typically share a surname matching the community.",
      "  e.g. members of 'The Brightwood Family' are 'Marla Brightwood', 'Tom Brightwood', etc.",
      "- `family[].name` and `relationships[].name` MUST be the names of OTHER PEOPLE (full names),",
      "  never community names, place names, or generic group identifiers like 'the smithy' or",
      "  'Northshire Teamsters' Yard'. If you want to reference a community, do it via `gossip_topics`.",
      "- Souls in the same community MUST cross-reference each other by name to build the social graph.",
      "- Souls MAY reference members of OTHER communities by full name (use names from the 'Other communities' list when given).",
      "",
      "Be specific and grounded. Mundane fantasy beats epic fantasy. Vary ages, voices, and personalities widely.",
    ].join("\n"),
    user: [
      `Zone: ${zone} (${faction} faction).`,
      `Generate exactly ${community.target_member_count} souls who are members of this community:`,
      ``,
      `Community: ${community.name}`,
      `Kind: ${community.kind}`,
      `Description: ${community.description}`,
      `Story arc: ${community.story_arc}`,
      ``,
      forbiddenNames.length > 0
        ? `NAMES ALREADY USED IN THIS BATCH (do NOT reuse any of these): ${forbiddenNames.join(", ")}`
        : "",
      ``,
      `Other communities in this zone (you may reference these communities' members by full name in relationships):`,
      ...otherCommunities.slice(0, 6).map((c) => `  - ${c.name} (${c.kind}): ${c.description.split(".")[0]}`),
    ].filter(Boolean).join("\n"),
  };
}

// ---------- generation -------------------------------------------------------

interface CostTracker {
  tokensIn: number;
  tokensOut: number;
  calls: number;
}

async function generateCommunities(
  zone: string,
  faction: string,
  total: number,
  cost: CostTracker,
): Promise<Community[]> {
  const { system, user } = communityPrompt(zone, faction, total);
  const { parsed, tokensIn, tokensOut } = await completeStructured({
    model: env.MODEL_DM,
    system,
    user,
    schema: CommunitiesGenSchema,
    schemaName: "communities",
    maxTokens: 2000,
  });
  cost.tokensIn += tokensIn ?? 0;
  cost.tokensOut += tokensOut ?? 0;
  cost.calls += 1;
  return parsed.communities;
}

async function generateSouls(
  zone: string,
  faction: string,
  community: Community,
  others: Community[],
  forbiddenNames: string[],
  cost: CostTracker,
): Promise<SoulPersona[]> {
  // Heavy persona × ~12 members can run past 16k tokens easily. Allow ample room.
  const { system, user } = soulsPrompt(zone, faction, community, others, forbiddenNames);
  const { parsed, tokensIn, tokensOut } = await completeStructured({
    model: env.MODEL_CHATTER,
    system,
    user,
    schema: SoulsGenSchema,
    schemaName: "souls",
    maxTokens: 24000,
  });
  cost.tokensIn += tokensIn ?? 0;
  cost.tokensOut += tokensOut ?? 0;
  cost.calls += 1;
  return parsed.souls;
}

// Concurrency limiter without bringing in p-limit.
async function mapWithConcurrency<T, U>(
  items: T[],
  concurrency: number,
  fn: (item: T, idx: number) => Promise<U>,
): Promise<U[]> {
  const results: U[] = new Array(items.length);
  let next = 0;
  async function worker() {
    while (true) {
      const idx = next++;
      if (idx >= items.length) return;
      results[idx] = await fn(items[idx], idx);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => worker()));
  return results;
}

// ---------- cross-reference resolution --------------------------------------

type ResolvedFamily = SoulPersona["family"][number] & { batch_id: number | null };
type ResolvedRelationship = SoulPersona["relationships"][number] & { batch_id: number | null };

interface ResolvedSoul extends SoulPersona {
  batch_id: number;
  community_name: string;
  family_resolved: ResolvedFamily[];
  relationships_resolved: ResolvedRelationship[];
}

function resolveCrossRefs(
  souls: Array<SoulPersona & { batch_id: number; community_name: string }>,
): ResolvedSoul[] {
  const byName = new Map<string, number>();
  for (const s of souls) byName.set(s.name.toLowerCase(), s.batch_id);

  return souls.map((s): ResolvedSoul => ({
    ...s,
    family_resolved: s.family.map((f): ResolvedFamily => ({
      ...f,
      batch_id: byName.get(f.name.toLowerCase()) ?? null,
    })),
    relationships_resolved: s.relationships.map((r): ResolvedRelationship => ({
      ...r,
      batch_id: byName.get(r.name.toLowerCase()) ?? null,
    })),
  }));
}

// ---------- main -------------------------------------------------------------

async function main() {
  console.log(`Generating souls for ${zone} (${factionHint}), target ~${totalCount} souls.`);
  console.log(`Models: communities=${env.MODEL_DM}, souls=${env.MODEL_CHATTER}`);
  console.log();

  const cost: CostTracker = { tokensIn: 0, tokensOut: 0, calls: 0 };

  // Phase A — communities
  console.log("Phase A: generating communities...");
  const t0 = Date.now();
  const communities = await generateCommunities(zone, factionHint, totalCount, cost);
  console.log(`  ${communities.length} communities in ${Date.now() - t0}ms`);
  for (const c of communities) {
    console.log(`    - ${c.name} (${c.kind}, target ${c.target_member_count})`);
  }
  console.log();

  // Pre-fetch names already in MySQL to forbid in this run, so the new batch
  // doesn't collide with existing souls (e.g. another "Example Merchant Alderwick").
  const existingNames = await fetchExistingSoulNames();
  if (existingNames.length > 0) {
    console.log(`  pre-fetched ${existingNames.length} existing soul names to forbid`);
  }

  // Phase B — souls per community. Generate sequentially so every completed
  // name is present in the next prompt, then enforce uniqueness locally and
  // retry instead of trusting the model to honor the prompt perfectly.
  console.log("Phase B: generating souls per community (concurrency=1)...");
  const t1 = Date.now();
  const completedNames: string[] = [];
  const soulsByCommunity = await mapWithConcurrency(communities, 1, async (c, idx) => {
    const others = communities.filter((_, i) => i !== idx);
    try {
      for (let attempt = 1; attempt <= 3; attempt++) {
        const forbidden = [...existingNames, ...completedNames];
        const forbiddenKeys = new Set(forbidden.map((name) => name.trim().toLowerCase()));
        const souls = await generateSouls(zone, factionHint, c, others, forbidden, cost);
        const batchKeys = new Set<string>();
        let conflicts = 0;
        for (const soul of souls) {
          const key = soul.name.trim().toLowerCase();
          if (!key || forbiddenKeys.has(key) || batchKeys.has(key)) conflicts++;
          batchKeys.add(key);
        }
        if (conflicts === 0) {
          for (const soul of souls) completedNames.push(soul.name);
          console.log(`  [${idx + 1}/${communities.length}] ${c.name}: ${souls.length} souls`);
          return { community: c, souls };
        }
        console.warn(
          `  [${idx + 1}/${communities.length}] ${c.name}: ${conflicts} duplicate name(s), retry ${attempt}/3`,
        );
      }
      throw new Error("model returned duplicate soul names after 3 attempts");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`  [${idx + 1}/${communities.length}] ${c.name}: FAILED — ${msg.slice(0, 200)}`);
      return { community: c, souls: [] as SoulPersona[] };
    }
  });
  const totalSouls = soulsByCommunity.reduce((n, x) => n + x.souls.length, 0);
  const failedCommunities = soulsByCommunity.filter((x) => x.souls.length === 0).length;
  console.log(
    `  ${totalSouls} souls in ${Date.now() - t1}ms (${failedCommunities} failed communities)`,
  );
  console.log();

  // Phase C — assign batch IDs and resolve cross-references
  console.log("Phase C: resolving cross-references...");
  let nextId = 1;
  const flat: Array<SoulPersona & { batch_id: number; community_name: string }> = [];
  for (const { community, souls } of soulsByCommunity) {
    for (const s of souls) {
      flat.push({ ...s, batch_id: nextId++, community_name: community.name });
    }
  }
  const finalNameKeys = flat.map((soul) => soul.name.trim().toLowerCase());
  if (new Set(finalNameKeys).size !== finalNameKeys.length) {
    throw new Error("refusing to write a cohort with duplicate soul names");
  }
  const resolved = resolveCrossRefs(flat);

  const familyTotal = resolved.reduce((n, s) => n + s.family_resolved.length, 0);
  const familyResolved = resolved.reduce(
    (n, s) => n + s.family_resolved.filter((f) => f.batch_id !== null).length,
    0,
  );
  const relTotal = resolved.reduce((n, s) => n + s.relationships_resolved.length, 0);
  const relResolved = resolved.reduce(
    (n, s) => n + s.relationships_resolved.filter((r) => r.batch_id !== null).length,
    0,
  );
  console.log(
    `  family refs: ${familyResolved}/${familyTotal} resolved within batch (${
      familyTotal - familyResolved
    } dangling)`,
  );
  console.log(
    `  relationship refs: ${relResolved}/${relTotal} resolved within batch (${
      relTotal - relResolved
    } dangling)`,
  );
  console.log();

  // Output
  const out = {
    meta: {
      zone,
      faction: factionHint,
      target_count: totalCount,
      actual_count: resolved.length,
      models: { communities: env.MODEL_DM, souls: env.MODEL_CHATTER },
      generated_at: new Date().toISOString(),
      tokens_in: cost.tokensIn,
      tokens_out: cost.tokensOut,
      llm_calls: cost.calls,
    },
    communities,
    souls: resolved,
  };
  writeFileSync(outPath, JSON.stringify(out, null, 2));
  console.log(`Wrote ${resolved.length} souls + ${communities.length} communities to ${outPath}`);
  console.log();

  // Cost estimate (gpt-5.4 family rough public pricing — adjust if you have actuals)
  // gpt-5.4: ~$2.50/M input, ~$10/M output (rough; matches gpt-4o tier)
  // gpt-5.4-mini: ~$0.15/M input, ~$0.60/M output
  // We don't separate which model burned which tokens here; treat as worst-case mini avg.
  const estCost =
    (cost.tokensIn / 1_000_000) * 1.0 + (cost.tokensOut / 1_000_000) * 4.0; // weighted avg
  console.log(
    `LLM usage: ${cost.calls} calls, ${cost.tokensIn} in + ${cost.tokensOut} out tokens. Est cost ≈ $${estCost.toFixed(3)}`,
  );
}

// Only run main() when invoked directly, not on import (e.g. type-checking).
if (import.meta.main) {
  main()
    .catch((err) => {
      console.error("FAILED:", err);
      process.exitCode = 1;
    })
    .finally(() => closePool());
}
