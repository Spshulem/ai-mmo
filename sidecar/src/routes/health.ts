import { Hono } from "hono";
import type { RowDataPacket } from "mysql2/promise";
import { pool } from "../db.ts";

export const healthRoute = new Hono();

healthRoute.get("/", async (c) => {
  try {
    await pool().execute("SELECT 1");
    const [rows] = await pool().execute<Array<RowDataPacket & { filename: string }>>(
      "SELECT filename FROM schema_migration ORDER BY filename DESC LIMIT 1",
    );
    const revision = rows[0]?.filename ?? null;
    if (revision !== "020_rts_v2.sql") {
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
