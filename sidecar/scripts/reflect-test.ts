// One-shot reflection trigger. Runs the cron logic in-process and prints
// what it did. Useful for testing or for kicking reflection on demand.
//
// Usage:
//   bun run scripts/reflect-test.ts                    (all pairs, max 50)
//   bun run scripts/reflect-test.ts <player_guid>      (just this player)
//   bun run scripts/reflect-test.ts <player_guid> <soul_id>

import "../src/env.ts";
import { runReflection } from "../src/routes/reflect.ts";
import { closePool, pool } from "../src/db.ts";

const playerGuid = process.argv[2] ? Number(process.argv[2]) : undefined;
const soulId = process.argv[3] ? Number(process.argv[3]) : undefined;

console.log(
  `Running reflection${playerGuid ? ` for player ${playerGuid}` : " for all pairs"}${soulId ? ` × soul ${soulId}` : ""}...`,
);

const result = await runReflection({
  player_guid: playerGuid,
  soul_id: soulId,
  max_pairs: 50,
});

console.log();
console.log(JSON.stringify(result, null, 2));

if (result.pairs_updated > 0 && playerGuid && soulId) {
  console.log();
  console.log("=== Updated insight ===");
  const [rows] = await pool().execute(
    "SELECT insight_text, trust_level, last_updated FROM insight WHERE player_guid = ? AND soul_id = ?",
    [playerGuid, soulId],
  );
  console.log(JSON.stringify(rows, null, 2));
}

await closePool();
