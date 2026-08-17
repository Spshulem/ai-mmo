// Hits the running sidecar with one /npc/say and one /npc/dm call.
// Run with: bun run scripts/smoke.ts
//
// Assumes the sidecar is already running on $SIDECAR_PORT (default 8787).

export {};

const PORT = process.env.SIDECAR_PORT ?? "8787";
const BASE = `http://localhost:${PORT}`;

async function call(path: string, body: unknown) {
  const t0 = Date.now();
  const res = await fetch(`${BASE}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const ms = Date.now() - t0;
  const json = await res.json();
  console.log(`POST ${path}  ${res.status}  ${ms}ms`);
  console.log(JSON.stringify(json, null, 2));
  return json;
}

console.log("=== /healthz ===");
console.log(await (await fetch(`${BASE}/healthz`)).json());

console.log("\n=== /npc/say (Innkeeper Allison) ===");
await call("/npc/say", {
  npc_id: 6741,
  npc_name: "Innkeeper Allison",
  npc_persona: "warm, gossipy, knows everyone in Stormwind",
  player_name: "Throgg",
  player_message: "Heard any news lately?",
  context: {
    zone: "Stormwind City",
    time_of_day: "evening",
    recent_events: ["Lich King raid completed by <Vanguard> last night"],
  },
});

console.log("\n=== /npc/dm (Lich King phase 2) ===");
await call("/npc/dm", {
  encounter_id: "lich-king",
  boss_name: "The Lich King",
  boss_persona:
    "cold, contemptuous, alternates between mockery and menacing prophecy",
  phase: 2,
  hp_pct: 65,
  recent_events: ["tank died once", "raid is below 75% hp on average"],
  allowed_adds: ["raging-spirit", "drudge-ghoul", "shambling-horror"],
  max_phases: 3,
});
