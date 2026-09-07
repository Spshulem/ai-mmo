import { Hono } from "hono";
import type { RowDataPacket } from "mysql2/promise";
import { pool } from "../db.ts";

export function createHealthRoute(getDb: typeof pool = pool) {
  const route = new Hono();
  route.get("/", async (c) => {
    try {
      await getDb().execute("SELECT 1");
      const [rows] = await getDb().execute<Array<RowDataPacket & { filename: string }>>(
        "SELECT filename FROM schema_migration ORDER BY filename DESC LIMIT 1",
      );
      const revision = rows[0]?.filename ?? null;
      // 027 is additive; no commitment writer is exposed before native authority
      // integration. Preserve compatibility while rolling out the new schema.
      if (revision !== "026_soul_duel_commitments.sql" && revision !== "027_living_world_commitments.sql" && revision !== "028_native_actor_sessions.sql") {
        return c.json({
          ok: false,
          service: "ai-mmo-sidecar",
          database: "migration_required",
          schema_revision: revision,
        }, 503);
      }
      return c.json({
        ok: true,
        service: "ai-mmo-sidecar",
        database: "ready",
        schema_revision: revision,
        rts_v2_enabled: process.env.RTS_V2_ENABLED === "1",
        daily_model_budget_usd: Number(process.env.AI_MMO_DAILY_MODEL_BUDGET_USD ?? "0.95"),
        time: new Date().toISOString(),
      });
    } catch {
      return c.json({
        ok: false,
        service: "ai-mmo-sidecar",
        database: "unavailable",
        schema_revision: null,
      }, 503);
    }
  });
  return route;
}

export const healthRoute = createHealthRoute();
