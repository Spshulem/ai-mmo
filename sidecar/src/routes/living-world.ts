import { Hono } from "hono";
import { z } from "zod";
import { pool } from "../db.ts";
import { livingWorldConfig } from "../living-world/config.ts";
import { normalizePolicy } from "../living-world/policy.ts";
import { activePlayWindow } from "../living-world/sessions.ts";
import { readPlayerProfile } from "../living-world/profiles.ts";

export function createLivingWorldRoute(getDb = pool, config = livingWorldConfig(), clock = () => new Date()) {
  const app = new Hono();
  // Read-only until native authority, persistence and capability gates pass.
  app.get("/status", c => c.json({ enabled: config.enabled, execution_enabled: false,
    cohort_size: config.cohort.length, certified_capabilities: [], implementation_stage: "foundation_preview" }));
  app.get("/souls/:id/preview", async c => {
    if (!config.enabled) return c.json({ error: "living_world_disabled" }, 404);
    const id = z.coerce.number().int().positive().safe().safeParse(c.req.param("id"));
    if (!id.success || !config.cohort.includes(id.data)) return c.json({ error: "soul_not_enrolled" }, 404);
    const profile = await readPlayerProfile(getDb(), id.data);
    return c.json({ soul_id: id.data, policy: normalizePolicy(profile), active_window: activePlayWindow(profile, clock()),
      execution_enabled: false, note: "Schedule intent only; no login or progress is implied." });
  });
  return app;
}
