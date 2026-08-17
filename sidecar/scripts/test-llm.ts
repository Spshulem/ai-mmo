// Direct test of the LLM functions — no HTTP server needed.
// Run: bun run scripts/test-llm.ts

import { complete, completeStructured } from "../src/llm.ts";
import { DmResponseSchema } from "../src/types.ts";
import { env } from "../src/env.ts";

console.log(`>> chatter model: ${env.MODEL_CHATTER}`);
console.log(`>> dm model:      ${env.MODEL_DM}`);
console.log();

// --- /npc/say style call ----------------------------------------------------
console.log("--- complete() (chatter) ---");
const t1 = Date.now();
const r1 = await complete({
  model: env.MODEL_CHATTER,
  system:
    "You are Innkeeper Allison in WoW WotLK. Warm, gossipy, knows everyone in Stormwind. Stay in character; reply in 1–2 short sentences.",
  user: 'Throgg says: "Heard any news lately?"',
  maxTokens: 200,
});
console.log(`  latency: ${Date.now() - t1}ms`);
console.log(`  tokens:  in=${r1.tokensIn} out=${r1.tokensOut}`);
console.log(`  text:    ${r1.text}`);
console.log();

// --- /npc/dm style call (structured) ---------------------------------------
console.log("--- completeStructured() (DM) ---");
const t2 = Date.now();
const r2 = await completeStructured({
  model: env.MODEL_DM,
  system:
    "You are the dungeon master for a WoW boss encounter (The Lich King). Cold, contemptuous. Constraints: spawn_adds must be a subset of [raging-spirit, drudge-ghoul, shambling-horror]. phase_transition is null or in [1,3]. say is one short sentence.",
  user: JSON.stringify({
    encounter_id: "lich-king",
    phase: 2,
    hp_pct: 65,
    recent_events: ["tank died once", "raid below 75% hp"],
  }),
  schema: DmResponseSchema,
  schemaName: "dm_response",
  maxTokens: 400,
});
console.log(`  latency: ${Date.now() - t2}ms`);
console.log(`  tokens:  in=${r2.tokensIn} out=${r2.tokensOut}`);
console.log(`  parsed:  ${JSON.stringify(r2.parsed, null, 2)}`);
