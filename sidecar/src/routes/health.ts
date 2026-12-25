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
      // Known additive schemas remain compatible during staged feature rollout.
      // Unknown revisions still fail closed; a larger number is not proof of compatibility.
      if (revision !== "026_soul_duel_commitments.sql" && revision !== "027_living_world_commitments.sql" && revision !== "028_native_actor_sessions.sql"
        && revision !== "029_profession_preferences.sql" && revision !== "030_item_demand.sql"
        && revision !== "031_craft_demand_reservation.sql" && revision !== "032_craft_delivery.sql"
        && revision !== "033_rendezvous_lossless_evidence.sql" && revision !== "034_lossless_commitment_terms.sql"
        && revision !== "035_meeting_choice.sql" && revision !== "036_meeting_plan.sql" && revision !== "037_dynamic_delivery_plan.sql"
        && revision !== "038_craft_production_reconciliation.sql"
        && revision !== "039_soul_decision_authority.sql"
        && revision !== "040_continuous_soul_lives.sql"
        && revision !== "041_continuous_soul_execution_leases.sql"
        && revision !== "042_continuous_soul_runtime_indexes.sql"
        && revision !== "043_snapshot_history_seek.sql") {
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
        continuous_soul_execution_enabled: process.env.AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED === "1",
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
