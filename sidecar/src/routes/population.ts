import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import type { RowDataPacket } from "mysql2/promise";
import { pool } from "../db.ts";
import { populationAdmission } from "../living-population.ts";
import { recordSoulActivity } from "../activity.ts";

const AdmissionRequest = z.object({
  soul_id: z.number().int().positive(),
  signals: z.object({
    nearHuman: z.boolean().optional(), inCombat: z.boolean().optional(),
    inGroup: z.boolean().optional(), inLfg: z.boolean().optional(),
    inInstance: z.boolean().optional(), scheduledNow: z.boolean().optional(),
    recentRelationship: z.boolean().optional(),
  }),
});
interface ExistingRow extends RowDataPacket { tier: string; admission_reason: string }
interface CountRow extends RowDataPacket { label: string; count: number }

export function createPopulationRoute(getDb: typeof pool = pool) {
const route = new Hono();

route.post("/admission", zValidator("json", AdmissionRequest), async (c) => {
  const input = c.req.valid("json");
  const decision = populationAdmission(input.signals);
  const db = getDb();
  const [priorRows] = await db.execute<ExistingRow[]>(
    `SELECT tier, admission_reason FROM soul_population_state WHERE soul_id = ? LIMIT 1`, [input.soul_id]);
  await db.execute(
    `INSERT INTO soul_population_state (soul_id, tier, admission_reason, priority_score, admitted_at)
     VALUES (?, ?, ?, ?, IF(? IN ('embodied','hot'), NOW(3), NULL))
     ON DUPLICATE KEY UPDATE tier=VALUES(tier), admission_reason=VALUES(admission_reason),
       priority_score=VALUES(priority_score), admitted_at=IF(VALUES(tier) IN ('embodied','hot'),
         COALESCE(admitted_at, NOW(3)), NULL),
       last_transition_at=IF(tier <> VALUES(tier) OR admission_reason <> VALUES(admission_reason), NOW(3), last_transition_at)`,
    [input.soul_id, decision.tier, decision.reason, decision.priority, decision.tier]);
  const prior = priorRows[0];
  if (!prior || prior.tier !== decision.tier || prior.admission_reason !== decision.reason) {
    await recordSoulActivity(db, {
      eventType: "population.transition", source: "population", soulId: input.soul_id,
      playerPresent: input.signals.nearHuman === true,
      summary: `Population tier changed to ${decision.tier} (${decision.reason}).`,
      detail: { tier: decision.tier, admission_reason: decision.reason, priority_score: decision.priority },
    });
  }
  return c.json(decision);
});

route.get("/status", async (c) => {
  const db = getDb();
  const [tiers] = await db.execute<CountRow[]>(
    `SELECT tier label, COUNT(*) count FROM soul_population_state GROUP BY tier ORDER BY tier`);
  const [profiles] = await db.execute<CountRow[]>(
    `SELECT profile_mode label, COUNT(*) count FROM soul_player_profile GROUP BY profile_mode ORDER BY profile_mode`);
  return c.json({
    generated_at: new Date().toISOString(),
    tiers: Object.fromEntries(tiers.map((row) => [row.label, Number(row.count)])),
    profiles: Object.fromEntries(profiles.map((row) => [row.label, Number(row.count)])),
  });
});
return route;
}

export const populationRoute = createPopulationRoute();
