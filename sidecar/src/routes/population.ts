import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import type { RowDataPacket } from "mysql2/promise";
import { pool } from "../db.ts";
import { populationAdmission } from "../living-population.ts";
import { recordSoulActivity } from "../activity.ts";
import { currentModelBudget } from "../model-budget.ts";
import { resolveCoreDialect } from "../core-dialect.ts";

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
interface OfflineRow extends RowDataPacket { soul_id: number; tier: string; admission_reason: string }

export function createPopulationRoute(getDb: typeof pool = pool) {
const route = new Hono();

route.post("/admission", zValidator("json", AdmissionRequest), async (c) => {
  const input = c.req.valid("json");
  const decision = populationAdmission(input.signals);
  const db = getDb();
  const [priorRows] = await db.execute<ExistingRow[]>(
    `SELECT tier, admission_reason FROM soul_population_state WHERE soul_id = ? LIMIT 1`, [input.soul_id]);
  const prior = priorRows[0];
  const changed = !prior || prior.tier !== decision.tier || prior.admission_reason !== decision.reason;
  await db.execute(
    `INSERT INTO soul_population_state (soul_id, tier, admission_reason, priority_score, admitted_at)
     VALUES (?, ?, ?, ?, IF(? IN ('embodied','hot'), NOW(3), NULL))
     ON DUPLICATE KEY UPDATE last_transition_at=IF(?, NOW(3), last_transition_at),
       tier=VALUES(tier), admission_reason=VALUES(admission_reason),
       priority_score=VALUES(priority_score), admitted_at=IF(VALUES(tier) IN ('embodied','hot'),
         COALESCE(admitted_at, NOW(3)), NULL)`,
    [input.soul_id, decision.tier, decision.reason, decision.priority, decision.tier, changed]);
  if (changed) {
    await recordSoulActivity(db, {
      eventType: "population.transition", source: "population", soulId: input.soul_id,
      playerPresent: input.signals.nearHuman === true,
      summary: `Population tier changed to ${decision.tier} (${decision.reason}).`,
      detail: { tier: decision.tier, admission_reason: decision.reason, priority_score: decision.priority },
    });
  }
  return c.json(decision);
});

route.post("/reconcile", async (c) => {
  const db = getDb();
  const { schemas } = resolveCoreDialect();
  const [offline] = await db.execute<OfflineRow[]>(
    `SELECT pop.soul_id, pop.tier, pop.admission_reason
     FROM soul_population_state pop
     JOIN soul_playerbot map ON map.soul_id = pop.soul_id
     JOIN ${schemas.characters}.characters ch ON ch.guid = map.character_guid
     WHERE ch.online = 0 AND pop.tier <> 'simulated'
     ORDER BY pop.priority_score DESC, pop.soul_id LIMIT 500`);
  let reconciled = 0;
  for (const row of offline) {
    const [result] = await db.execute(
      `UPDATE soul_population_state
       SET last_transition_at=NOW(3), tier='simulated', admission_reason='offline_reconciliation',
           priority_score=100, admitted_at=NULL
       WHERE soul_id=? AND tier <> 'simulated'`, [row.soul_id]);
    if (Number((result as { affectedRows?: number }).affectedRows ?? 0) < 1) continue;
    reconciled += 1;
    await recordSoulActivity(db, {
      eventType: "population.transition", source: "population", soulId: row.soul_id,
      playerPresent: false, summary: "Population tier reconciled to simulated after the body went offline.",
      detail: { tier: "simulated", admission_reason: "offline_reconciliation", priority_score: 100 },
    });
  }
  return c.json({ reconciled, bounded: offline.length === 500 });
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
route.get("/budget", async (c) => c.json(await currentModelBudget()));
return route;
}

export const populationRoute = createPopulationRoute();
