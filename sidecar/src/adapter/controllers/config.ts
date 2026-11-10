// adapter.hello -> adapter.config: tells the engine which creatures are souls and
// how often to poll and snapshot. Neither adapter guesses soul identity locally.

import type { RowDataPacket } from "mysql2";
import { pool } from "../../db.ts";
import type { Controller } from "../runtime.ts";

export const ADAPTER_POLL_MS = 500;
export const ADAPTER_SNAPSHOT_MS = 5_000;

interface CreatureGuidRow extends RowDataPacket {
  creature_guid: number;
}

export async function loadSoulCreatureGuids(): Promise<number[]> {
  const [rows] = await pool().execute<CreatureGuidRow[]>(
    `SELECT creature_guid FROM soul WHERE creature_guid IS NOT NULL AND creature_guid > 0`,
  );
  return rows.map((r) => Number(r.creature_guid));
}

export const configController: Controller<"adapter.hello"> = {
  name: "config",
  kinds: ["adapter.hello"],
  async handle(ctx) {
    ctx.emit({
      kind: "adapter.config",
      soul_creature_guids: await loadSoulCreatureGuids(),
      poll_ms: ADAPTER_POLL_MS,
      snapshot_ms: ADAPTER_SNAPSHOT_MS,
    });
  },
};
