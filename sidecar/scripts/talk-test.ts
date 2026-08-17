// One-shot test for /npc/talk. Invokes the Hono route in-process — no
// running sidecar needed.
//
// Usage:
//   bun run scripts/talk-test.ts                                 (defaults)
//   bun run scripts/talk-test.ts <soul_id> "your message here"
//   bun run scripts/talk-test.ts <soul_id> "your message" <player_guid>
//
// Examples:
//   bun run scripts/talk-test.ts 1 "Have you seen Hester lately?"
//   bun run scripts/talk-test.ts 1 "I think I saw your daughter on the road."

import { Hono } from "hono";
import "../src/env.ts";
import { npcTalkRoute } from "../src/routes/npc-talk.ts";
import { closePool } from "../src/db.ts";

const soulId = Number(process.argv[2] ?? 1);
const message = process.argv[3] ?? "Hello there. Have you seen anything strange on the road lately?";
const playerGuid = Number(process.argv[4] ?? 999001);
const playerName = process.argv[5] ?? "Throgg";

const app = new Hono().route("/npc/talk", npcTalkRoute);

const t0 = Date.now();
const res = await app.request("/npc/talk", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    soul_id: soulId,
    player_guid: playerGuid,
    player_name: playerName,
    player_message: message,
  }),
});
const ms = Date.now() - t0;
const body = (await res.json()) as Record<string, unknown>;

console.log(`HTTP ${res.status}  ${ms}ms`);
console.log();
if (res.status === 200) {
  console.log(`${playerName}: ${message}`);
  console.log(`${body.soul_name}: ${body.say}`);
  if (body.action && body.action !== "none") {
    console.log(`  >> action: ${body.action}`);
  }
  console.log();
  console.log(
    `(model=${body.model}, in=${body.tokens_in}, out=${body.tokens_out}, action=${body.action})`,
  );
} else {
  console.log(JSON.stringify(body, null, 2));
}

await closePool();
