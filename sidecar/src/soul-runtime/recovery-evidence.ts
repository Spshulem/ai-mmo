import {z} from "zod";
import type {Pool, PoolConnection, RowDataPacket} from "mysql2/promise";
import {recordSoulActivity} from "../activity.ts";
import {lifeDigest, SoulLifeDecisionSchema} from "./continuous-life.ts";

export const AppraisalFailureStage = z.enum(["appraisal", "typed_judgment", "luna_inference", "validation", "commit", "telemetry"]);
export type AppraisalFailureStage = z.infer<typeof AppraisalFailureStage>;
const integer = z.number().int().safe().nonnegative();
const positive = integer.refine(n => n > 0);
export const AppraisalInterruptionSchema = z.object({
  format: z.literal("appraisal-interruption-v1"), inbox_id: positive, event_id: z.string().uuid(),
  soul_id: positive, source_boot_id: z.string().min(1).max(128),
  claim_hash: z.string().regex(/^[a-f0-9]{64}$/), stage: AppraisalFailureStage,
  expected_state_version: integer, expected_motivation_version: integer,
  motivation_hash: z.string().regex(/^[a-f0-9]{64}$/).nullable(),
}).strict();
const decode = (v: unknown): any => typeof v === "string" ? JSON.parse(v) : v;
function dbInteger(value: unknown): number {
  // mysql2 preserves DECIMAL as text, including .000 after TIMESTAMP(3)*1000.
  // Accept only an exact integral value; never round a fractional witness.
  if (typeof value !== "number" && !(typeof value === "string" && /^[0-9]+(?:\.0+)?$/.test(value)))
    throw Error("invalid_recovery_integer");
  return integer.parse(Number(value));
}

/** Called while holding the original inbox claim. This is evidence, not a new
 * life event, model request, decision, lease or permission to retry an action. */
export async function recordAppraisalInterruption(c: PoolConnection, row: Record<string, any>,
  claimToken: string, stage: AppraisalFailureStage) {
  const [motivation] = await c.execute<RowDataPacket[]>(`SELECT state_json FROM soul_motivation_revision
    WHERE soul_id=? AND version=?`, [row.soul_id, row.expected_motivation_version]);
  const detail = AppraisalInterruptionSchema.parse({
    format: "appraisal-interruption-v1", inbox_id: Number(row.inbox_id), event_id: row.event_id,
    soul_id: Number(row.soul_id), source_boot_id: row.source_boot_id, claim_hash: lifeDigest(claimToken), stage,
    expected_state_version: Number(row.expected_state_version),
    expected_motivation_version: Number(row.expected_motivation_version),
    motivation_hash: motivation[0] ? lifeDigest(decode(motivation[0].state_json)) : null,
  });
  return recordSoulActivity(c, {eventType: "life.appraisal.interrupted", source: "judgment",
    soulId: detail.soul_id, correlationId: String(detail.inbox_id),
    summary: "Original appraisal claim deferred after failure; no execution authority granted.", detail});
}

type Window = {fromMs: number; toMs: number; bootId: string; cohort: number[]};
type Row = Record<string, any>;
const LIMIT = 1000;
function validateWindow(w: Window) {
  if (!integer.safeParse(w.fromMs).success || !integer.safeParse(w.toMs).success ||
      w.fromMs >= w.toMs || w.toMs-w.fromMs > 86400000 || !z.string().uuid().safeParse(w.bootId).success ||
      w.cohort.length !== 100 || new Set(w.cohort).size !== 100 || w.cohort.some(id => !positive.safeParse(id).success))
    throw Error("invalid_recovery_window");
}

/** Measures a real failed appraisal followed by one committed own Luna retry
 * using the retained motivation revision. It deliberately does not certify a
 * native lease retirement, restart, no-replay outcome, or full recovery goal. */
export function summarizeAppraisalRecovery(rows: Row[], window: Window) {
  validateWindow(window);
  const markers = new Set<string>(), claims = new Set<string>(), recovered = new Set<number>();
  let interruptions = 0, modelFailures = 0, rejected = 0, duplicates = 0;
  const evidence: Array<{interruption_event_id: string; inbox_id: number; decision_id: string;
    motivation_version: number; failure_stage: AppraisalFailureStage}> = [];
  for (const row of rows.slice(0, LIMIT)) {
    try {
      const w = AppraisalInterruptionSchema.parse(decode(row.detail_json));
      if (!z.string().uuid().safeParse(row.marker_id).success || markers.has(row.marker_id) || claims.has(w.claim_hash)) {
        duplicates++; continue;
      }
      markers.add(row.marker_id); claims.add(w.claim_hash);
      const interrupted = dbInteger(row.interrupted_ms);
      if (!integer.safeParse(interrupted).success || interrupted < window.fromMs || interrupted > window.toMs ||
          row.source !== "judgment" || row.event_type !== "life.appraisal.interrupted" ||
          row.correlation_id !== String(w.inbox_id) || dbInteger(row.marker_soul_id) !== w.soul_id ||
          !window.cohort.includes(w.soul_id) || w.source_boot_id !== window.bootId ||
          dbInteger(row.inbox_id) !== w.inbox_id || dbInteger(row.soul_id) !== w.soul_id || row.event_id !== w.event_id ||
          row.trigger_boot !== w.source_boot_id) throw Error("interruption_binding_mismatch");
      interruptions++;
      if (w.stage !== "luna_inference" && w.stage !== "typed_judgment") continue;
      modelFailures++;
      // Initial motivation is a different gate; there is no prior context to retain.
      if (w.expected_motivation_version === 0) continue;
      if (!row.decision_id) continue;
      const d = SoulLifeDecisionSchema.parse(decode(row.result_json));
      const committed = dbInteger(row.committed_ms), expectedMotivation = dbInteger(row.expected_motivation_version);
      if (row.inbox_state !== "considered" || row.inbox_decision_id !== row.decision_id ||
          row.decision_state !== "committed" || row.model !== "gpt-5.6-luna" || dbInteger(row.committed_count) !== 1 ||
          dbInteger(row.decision_inbox_id) !== w.inbox_id || dbInteger(row.decision_soul_id) !== w.soul_id ||
          row.trigger_event_id !== w.event_id || d.decision_id !== row.decision_id || !d.evidence.includes(w.event_id) ||
          row.result_hash !== lifeDigest(d) || !integer.safeParse(committed).success ||
          committed < interrupted || committed > window.toMs ||
          dbInteger(row.expected_state_version) < w.expected_state_version ||
          expectedMotivation !== w.expected_motivation_version || expectedMotivation <= 0 ||
          !w.motivation_hash || w.motivation_hash !== lifeDigest(decode(row.retained_motivation)))
        throw Error("retry_context_or_decision_mismatch");
      if (!recovered.has(w.inbox_id)) {
        recovered.add(w.inbox_id);
        evidence.push({interruption_event_id: row.marker_id, inbox_id: w.inbox_id, decision_id: row.decision_id,
          motivation_version: expectedMotivation, failure_stage: w.stage});
      }
    } catch { rejected++; }
  }
  const truncated = rows.length > LIMIT;
  return {status: recovered.size && !rejected && !duplicates && !truncated ? "model_retry_context_observed" : "recovery_evidence_incomplete",
    appraisal_interruptions: interruptions, model_failure_interruptions: modelFailures,
    own_luna_context_preserving_retries: recovered.size, rejected_witnesses: rejected,
    duplicate_witnesses: duplicates, truncated, evidence: evidence.slice(0,20),
    lifecycle_certified: false, native_execution_certified: false,
    missing_witnesses: ["original_native_interruption_and_safe_lease_resolution", "native_no_replay_and_retained_context"]};
}

export const APPRAISAL_RECOVERY_SQL = `SELECT a.event_id marker_id,a.event_type,a.source,a.correlation_id,
  a.soul_id marker_soul_id,a.detail_json,UNIX_TIMESTAMP(a.occurred_at)*1000 interrupted_ms,
  i.inbox_id,i.soul_id,i.event_id,i.state inbox_state,i.decision_id inbox_decision_id,e.source_boot_id trigger_boot,
  d.decision_id,d.inbox_id decision_inbox_id,d.soul_id decision_soul_id,d.trigger_event_id,
  d.expected_state_version,d.expected_motivation_version,d.state decision_state,d.model,d.result_json,d.result_hash,
  UNIX_TIMESTAMP(d.committed_at)*1000 committed_ms,m.state_json retained_motivation,
  (SELECT COUNT(*) FROM soul_life_decision x WHERE x.inbox_id=i.inbox_id AND x.soul_id=i.soul_id
    AND x.state='committed') committed_count
  FROM soul_activity_event a
  JOIN soul_event_inbox i ON i.inbox_id=CAST(a.correlation_id AS UNSIGNED) AND i.soul_id=a.soul_id
  JOIN soul_life_event e ON e.event_id=i.event_id
  LEFT JOIN soul_life_decision d ON d.decision_id=i.decision_id AND d.inbox_id=i.inbox_id AND d.soul_id=i.soul_id
  LEFT JOIN soul_motivation_revision m ON m.soul_id=i.soul_id
    AND m.version=JSON_EXTRACT(a.detail_json,'$.expected_motivation_version')
  WHERE a.event_type='life.appraisal.interrupted' AND a.source='judgment' AND a.soul_id IN (?)
    AND a.occurred_at>=FROM_UNIXTIME(?/1000) AND a.occurred_at<=FROM_UNIXTIME(?/1000)
    AND e.source_boot_id=?
  ORDER BY a.occurred_at,a.event_id LIMIT 1001`;

export async function inspectAppraisalRecovery(db: Pick<Pool,"query">, window: Window) {
  validateWindow(window);
  const [rows] = await db.query<RowDataPacket[]>(APPRAISAL_RECOVERY_SQL,
    [window.cohort,window.fromMs,window.toMs,window.bootId]);
  return summarizeAppraisalRecovery(rows,window);
}
