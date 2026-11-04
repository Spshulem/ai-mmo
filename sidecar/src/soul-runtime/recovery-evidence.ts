import {z} from "zod";
import type {Pool, PoolConnection, RowDataPacket} from "mysql2/promise";
import {recordSoulActivity} from "../activity.ts";
import {lifeDigest, SoulLifeDecisionSchema} from "./continuous-life.ts";
import { fixedCohortSize } from "../jev.ts";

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
      w.cohort.length !== fixedCohortSize() || new Set(w.cohort).size !== fixedCohortSize() || w.cohort.some(id => !positive.safeParse(id).success))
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

export const NATIVE_RECOVERY_SQL = `SELECT l.lease_id,l.activity_id,l.decision_id,l.soul_id,l.boot_id,l.state,
  l.terminal_event_id,UNIX_TIMESTAMP(l.issued_at)*1000 issued_ms,UNIX_TIMESTAMP(l.expires_at)*1000 expiry_ms,
  p.state plan_state,s.active_activity_id,d.state decision_state,d.model decision_model,
  d.expected_state_version,d.expected_motivation_version,m.state_json retained_motivation,
  (SELECT COUNT(*) FROM soul_activity_execution_lease x WHERE x.decision_id=l.decision_id) lease_count,
  COALESCE(CASE WHEN l.boot_id<>? THEN rep.total_n
    ELSE rep.completed_n + IF(rep.max_action_ms>=UNIX_TIMESTAMP(l.expires_at)*1000,1,0) END,0) replay_events,
  r.decision_id resumed_decision_id,r.state resumed_state,r.model resumed_model,
  r.expected_state_version resumed_state_version,r.expected_motivation_version resumed_motivation_version,
  UNIX_TIMESTAMP(r.committed_at)*1000 resumed_ms
  FROM soul_activity_execution_lease l
  JOIN soul_life_decision d ON d.decision_id=l.decision_id AND d.soul_id=l.soul_id
  JOIN soul_activity_plan p ON p.activity_id=l.activity_id AND p.version=l.activity_version AND p.soul_id=l.soul_id
  JOIN soul_life_state s ON s.soul_id=l.soul_id
  LEFT JOIN soul_motivation_revision m ON m.soul_id=l.soul_id AND m.version=d.expected_motivation_version
  LEFT JOIN (
    SELECT JSON_UNQUOTE(JSON_EXTRACT(ne.payload_json,'$.execution_lease_id')) lease_id,
      COUNT(*) total_n,
      SUM(ne.event_kind IN ('quest.completed','recovery.completed','gathering.completed','party.departed','duel.completed',
        'dungeon.run.progress','dungeon.run.completed','dungeon.loot.completed')) completed_n,
      MAX(CASE WHEN ne.event_kind IN ('quest.accepted','quest.completed','recovery.completed','gathering.completed',
        'party.departed','duel.completed','dungeon.run.progress','dungeon.run.completed','dungeon.loot.completed')
        THEN ne.occurred_at_ms ELSE NULL END) max_action_ms
    FROM soul_life_event ne FORCE INDEX (ix_life_event_runtime_actor)
    WHERE ne.source_kind='native'
      AND ne.source_identity IN ('worldserver.quest','worldserver.duel','worldserver.dungeon','worldserver.dungeon_encounter','worldserver.dungeon_loot')
      AND ne.source_boot_id=?
      AND ne.event_kind IN ('quest.accepted','quest.completed','quest.execution.failed','recovery.completed','recovery.failed',
        'gathering.completed','gathering.failed','party.departed','party.departure.failed','duel.completed','duel.failed',
        'dungeon.preparation.ended','dungeon.preparation.failed','dungeon.run.progress','dungeon.run.completed',
        'dungeon.encounter.ended','dungeon.encounter.failed','dungeon.loot.completed','dungeon.loot.failed')
      AND ne.actor_soul_id IN (?)
    GROUP BY 1
  ) rep ON rep.lease_id=l.lease_id
  LEFT JOIN (
    SELECT x.soul_id,
      SUBSTRING_INDEX(MAX(CONCAT(LPAD(ROUND(UNIX_TIMESTAMP(x.committed_at)*1000),16,'0'),':',x.decision_id)),':',-1) decision_id
    FROM soul_life_decision x
    JOIN soul_life_event xe ON xe.event_id=x.trigger_event_id
    WHERE x.soul_id IN (?) AND x.state='committed' AND x.model='gpt-5.6-luna'
      AND xe.source_kind='native' AND xe.source_boot_id=?
      AND x.committed_at>=FROM_UNIXTIME(?/1000) AND x.committed_at<=FROM_UNIXTIME(?/1000)
    GROUP BY x.soul_id
  ) latest ON latest.soul_id=l.soul_id
  LEFT JOIN soul_life_decision r ON r.decision_id=latest.decision_id AND r.soul_id=l.soul_id
  WHERE l.soul_id IN (?) AND l.terminal_event_id IS NULL
    AND ((l.state='indeterminate' AND l.issued_at>=FROM_UNIXTIME((? - 86400000)/1000) AND l.issued_at<=FROM_UNIXTIME(?/1000))
      OR (l.state='expired' AND l.boot_id=?
        AND l.issued_at>=FROM_UNIXTIME(?/1000) AND l.expires_at<=FROM_UNIXTIME(?/1000)))
  ORDER BY l.issued_at DESC,l.lease_id LIMIT 1001`;

export function summarizeRecoveryLifecycle(appraisalRows: Row[], nativeRows: Row[], window: Window) {
  const base = summarizeAppraisalRecovery(appraisalRows, window);
  const seenLeases = new Set<string>();
  let interrupted = 0, retired = 0, resumed = 0, nativeRejected = 0, nativeDuplicates = 0, replayViolations = 0;
  const nativeEvidence: Array<{lease_id: string; soul_id: number; lease_boot_id: string;
    retirement_state: "indeterminate" | "expired"; resumed_decision_id: string; motivation_version: number}> = [];
  for (const row of nativeRows.slice(0, LIMIT)) {
    try {
      if (!z.string().uuid().safeParse(row.lease_id).success || seenLeases.has(row.lease_id)) {
        nativeDuplicates++; continue;
      }
      seenLeases.add(row.lease_id);
      const soulId = dbInteger(row.soul_id), issuedMs = dbInteger(row.issued_ms), expiryMs = dbInteger(row.expiry_ms);
      const leaseCount = dbInteger(row.lease_count), replayEvents = dbInteger(row.replay_events);
      const origState = dbInteger(row.expected_state_version), origMotivation = dbInteger(row.expected_motivation_version);
      if (!z.string().uuid().safeParse(row.decision_id).success || !z.string().uuid().safeParse(row.boot_id).success ||
          !window.cohort.includes(soulId) || row.terminal_event_id !== null ||
          (row.state !== "indeterminate" && !(row.state === "expired" && row.boot_id === window.bootId &&
            issuedMs >= window.fromMs && expiryMs <= window.toMs)) ||
          expiryMs <= issuedMs || row.decision_state !== "committed" ||
          typeof row.decision_model !== "string" || row.decision_model.length === 0)
        throw Error("native_recovery_lease_mismatch");
      interrupted++;
      if (leaseCount !== 1 || replayEvents !== 0 ||
          !["failed", "expired", "suspended", "cancelled"].includes(row.plan_state) ||
          row.active_activity_id === row.activity_id) {
        replayViolations++;
        throw Error("native_recovery_replay_or_unretired");
      }
      retired++;
      if (origMotivation === 0 || !row.resumed_decision_id) continue;
      if (!z.string().uuid().safeParse(row.resumed_decision_id).success)
        throw Error("native_recovery_resumption_mismatch");
      const resumedMs = dbInteger(row.resumed_ms);
      const minResumedMs = row.boot_id === window.bootId && row.state === "expired" ? expiryMs : issuedMs;
      if (row.resumed_decision_id === row.decision_id || resumedMs < minResumedMs) continue;
      const resumedState = dbInteger(row.resumed_state_version);
      const resumedMotivation = dbInteger(row.resumed_motivation_version);
      if (row.resumed_state !== "committed" || row.resumed_model !== "gpt-5.6-luna" ||
          !row.retained_motivation || !lifeDigest(decode(row.retained_motivation)) ||
          resumedMs < window.fromMs || resumedMs > window.toMs ||
          resumedState <= origState || resumedMotivation < origMotivation)
        throw Error("native_recovery_resumption_mismatch");
      resumed++;
      nativeEvidence.push({lease_id: row.lease_id, soul_id: soulId, lease_boot_id: row.boot_id,
        retirement_state: row.state, resumed_decision_id: row.resumed_decision_id, motivation_version: resumedMotivation});
    } catch { nativeRejected++; }
  }
  const nativeTruncated = nativeRows.length > LIMIT;
  const modelCertified = base.status === "model_retry_context_observed";
  const nativeCertified = retired > 0 && resumed > 0 && nativeRejected === 0 && nativeDuplicates === 0 &&
    replayViolations === 0 && !nativeTruncated;
  const certified = modelCertified && nativeCertified;
  return {
    ...base,
    status: certified ? "native_and_model_recovery_observed" : base.status,
    interrupted_native_leases: interrupted,
    retired_without_replay: retired,
    post_retirement_luna_resumptions: resumed,
    native_rejected_witnesses: nativeRejected,
    native_duplicate_witnesses: nativeDuplicates,
    native_replay_violations: replayViolations,
    native_truncated: nativeTruncated,
    native_evidence: nativeEvidence.slice(0, 20),
    native_execution_certified: nativeCertified,
    lifecycle_certified: certified,
    missing_witnesses: certified ? [] : [
      ...(modelCertified ? [] : ["model_failure_and_context_preserving_luna_retry"]),
      ...(nativeCertified ? [] : ["original_native_interruption_and_safe_lease_resolution", "native_no_replay_and_retained_context"]),
    ],
  };
}

export async function inspectRecoveryLifecycle(db: Pick<Pool,"query">, window: Window) {
  validateWindow(window);
  const [appraisalRows] = await db.query<RowDataPacket[]>(APPRAISAL_RECOVERY_SQL,
    [window.cohort, window.fromMs, window.toMs, window.bootId]);
  const [nativeRows] = await db.query<RowDataPacket[]>(NATIVE_RECOVERY_SQL,
    [window.bootId, window.bootId, window.cohort, window.cohort, window.bootId, window.fromMs, window.toMs,
     window.cohort, window.fromMs, window.toMs, window.bootId, window.fromMs, window.toMs]);
  return summarizeRecoveryLifecycle(appraisalRows, nativeRows, window);
}
