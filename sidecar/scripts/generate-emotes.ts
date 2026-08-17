// Per-soul LLM-generated emote pools. For each soul without job_emotes
// in their persona_json, batch-generate 5-7 in-character action lines
// (e.g. Example Merchant: "*counts the eggs again, more slowly than yesterday*"),
// store them under persona_json.job_emotes.
//
// Usage:
//   bun run scripts/generate-emotes.ts            (process all souls missing emotes)
//   bun run scripts/generate-emotes.ts --force    (regenerate even if present)

import { z } from "zod";
import { completeStructured } from "../src/llm.ts";
import { env } from "../src/env.ts";
import { pool, closePool } from "../src/db.ts";
import type { RowDataPacket } from "mysql2";

const force = process.argv.includes("--force");
const limit = Number(process.argv.find((a, i) => process.argv[i - 1] === "--limit") ?? 0) || 200;

interface SoulRow extends RowDataPacket {
  id: number;
  name: string;
  persona_json: unknown;
}

const EmoteBatchSchema = z.object({
  emotes: z
    .array(z.string().min(8).max(140))
    .min(5)
    .max(8)
    .describe(
      "Short third-person action lines this soul might do mid-day, in their voice. No quotes, no asterisks — just the action.",
    ),
});

async function generateForSoul(name: string, persona: Record<string, unknown>): Promise<string[]> {
  const system = [
    `You write tiny in-character action emotes for an NPC in WoW: WotLK. The lines will be played`,
    `every 25-50s while the player is nearby, so they should feel like a person doing the small`,
    `business of their day. Mundane beats epic. Each line is one short third-person clause.`,
    ``,
    `Examples:`,
    `  Example Merchant (egg-seller, missing daughter): "counts the eggs in her basket again, more slowly than yesterday"`,
    `  Brom (day laborer, secret thief): "tugs his coat tighter and glances toward the locked shed"`,
    `  Edwin (carter, husband to Example Merchant): "checks the harness leather for a third time, frowning"`,
    ``,
    `Rules:`,
    `- Reference specific persona details (occupation, secrets, family, recent_events) when they fit.`,
    `- 6-12 words each, third person, present tense.`,
    `- No dialogue, no quotes, no asterisks, no profanity, no modern speech.`,
    `- Vary mood: some pragmatic, some weary, some warm, some watchful.`,
  ].join("\n");
  const user = [
    `Soul: ${name}`,
    `Persona:`,
    JSON.stringify(persona, null, 2),
    ``,
    `Generate 6 distinct action emote lines for this soul.`,
  ].join("\n");
  const { parsed } = await completeStructured({
    model: env.MODEL_CHATTER,
    system,
    user,
    schema: EmoteBatchSchema,
    schemaName: "soul_emotes",
    maxTokens: 600,
  });
  return parsed.emotes;
}

async function main() {
  const db = pool();
  const [rows] = await db.execute<SoulRow[]>(
    `SELECT id, name, persona_json FROM soul ORDER BY id LIMIT ${limit}`,
  );

  let updated = 0;
  let skipped = 0;
  let failed = 0;
  for (const r of rows) {
    const persona =
      typeof r.persona_json === "string" ? JSON.parse(r.persona_json) : r.persona_json;
    if (!force && persona && Array.isArray((persona as any).job_emotes)) {
      skipped++;
      continue;
    }
    try {
      const emotes = await generateForSoul(r.name, persona as Record<string, unknown>);
      (persona as Record<string, unknown>).job_emotes = emotes;
      await db.execute(
        `UPDATE soul SET persona_json = CAST(? AS JSON) WHERE id = ?`,
        [JSON.stringify(persona), r.id],
      );
      updated++;
      if (updated % 10 === 0) console.log(`  ${updated}/${rows.length}...`);
    } catch (err) {
      console.error(`[${r.id}] ${r.name}: failed`, err);
      failed++;
    }
  }

  console.log();
  console.log(`Updated: ${updated}, skipped: ${skipped}, failed: ${failed}`);
  console.log(`Sample (soul 1):`);
  const [sample] = await db.execute<SoulRow[]>(
    `SELECT name, JSON_EXTRACT(persona_json, '$.job_emotes') AS emotes FROM soul WHERE id=1`,
  );
  console.log(JSON.stringify(sample[0], null, 2));

  await closePool();
}

main().catch((err) => {
  console.error("FAILED:", err);
  process.exit(1);
});
