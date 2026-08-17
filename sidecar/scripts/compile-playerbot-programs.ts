// Precompile persisted behavior programs before worldserver startup. This
// keeps the first wave of Playerbot logins on the cheap /current lookup path
// instead of blocking the game thread on dozens of initial LLM calls.

import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import type { RowDataPacket } from "mysql2";
import { pool, closePool } from "../src/db.ts";

dotenv.config({ path: resolve(dirname(fileURLToPath(import.meta.url)), "../../.env") });

interface PendingBotRow extends RowDataPacket {
  soul_id: number;
  soul_name: string;
  character_guid: number;
  level: number;
  already_compiled: number;
}

const DRY_RUN = Bun.argv.includes("--dry-run");
const FORCE = Bun.argv.includes("--force");
const CONCURRENCY_ARG = Bun.argv.find((arg) => arg.startsWith("--concurrency="));
const CONCURRENCY = Number(CONCURRENCY_ARG?.split("=", 2)[1] ?? 2);
const SIDECAR_URL = process.env.SIDECAR_URL ?? "http://127.0.0.1:8787";
const SIDECAR_TOKEN = process.env.SIDECAR_INTERNAL_TOKEN ?? "";
if (!SIDECAR_TOKEN) throw new Error("missing env var: SIDECAR_INTERNAL_TOKEN");

async function main(): Promise<void> {
  if (!Number.isInteger(CONCURRENCY) || CONCURRENCY < 1 || CONCURRENCY > 8) {
    throw new Error("--concurrency must be an integer from 1 to 8");
  }

  const [rows] = await pool().execute<PendingBotRow[]>(
    `SELECT s.id AS soul_id, s.name AS soul_name, sp.character_guid,
            sp.level, (program.soul_id IS NOT NULL) AS already_compiled
     FROM ai_mmo.soul_playerbot sp
     JOIN ai_mmo.soul s ON s.id = sp.soul_id
     LEFT JOIN ai_mmo.soul_program program ON program.soul_id = s.id
     ORDER BY s.id`,
  );
  const work = FORCE ? rows : rows.filter((row) => !row.already_compiled);
  console.log(`${work.length} program(s) to compile; ${rows.length - work.length} already persisted`);

  if (DRY_RUN) {
    for (const row of work) {
      console.log(`[dry-run] ${row.soul_id} ${row.soul_name} (character ${row.character_guid})`);
    }
    return;
  }

  let cursor = 0;
  let completed = 0;
  const failures: string[] = [];
  async function worker(): Promise<void> {
    while (cursor < work.length) {
      const row = work[cursor++]!;
      try {
        const response = await fetch(new URL("/soul/program", SIDECAR_URL), {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${SIDECAR_TOKEN}`,
          },
          body: JSON.stringify({
            character_guid: row.character_guid,
            level: row.level,
            recent_events: [],
          }),
        });
        if (!response.ok) {
          throw new Error(`HTTP ${response.status}: ${(await response.text()).slice(0, 300)}`);
        }
        const result = await response.json() as { soul_id?: number };
        if (result.soul_id !== row.soul_id) {
          throw new Error(`sidecar returned soul_id=${String(result.soul_id)}`);
        }
        completed++;
        console.log(`[${completed}/${work.length}] compiled ${row.soul_name}`);
      } catch (error) {
        failures.push(`${row.soul_id} ${row.soul_name}: ${String(error)}`);
      }
    }
  }

  await Promise.all(Array.from(
    { length: Math.min(CONCURRENCY, Math.max(work.length, 1)) },
    () => worker(),
  ));
  if (failures.length > 0) {
    throw new Error(`${failures.length} compile(s) failed:\n${failures.join("\n")}`);
  }
  console.log(`compiled=${completed} failed=0`);
}

main()
  .catch((error) => {
    console.error("FAILED:", error);
    process.exitCode = 1;
  })
  .finally(closePool);
