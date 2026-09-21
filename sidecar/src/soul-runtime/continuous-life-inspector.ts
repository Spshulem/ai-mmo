import type { Pool, RowDataPacket } from "mysql2/promise";
import { readExecutionExperience } from "./execution-experience.ts";

function parsed(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  if (typeof value === "string") {
    try {
      const result = JSON.parse(value);
      return result && typeof result === "object" && !Array.isArray(result) ? result : {};
    } catch {}
  }
  return {};
}

/** Operator projection. It omits event payloads, private speech and model rationale. */
export function safeLifeDecision(value: unknown) {
  const decision = parsed(value);
  const motivation = parsed(decision.motivation);
  const activity = parsed(decision.activity);
  const attention = parsed(decision.attention);
  return {
    disposition: typeof decision.disposition === "string" ? decision.disposition : null,
    motivation_change: typeof motivation.change === "string" ? motivation.change : null,
    activity: Object.keys(activity).length ? {
      adapter: typeof activity.adapter === "string" ? activity.adapter : null,
      purpose: typeof activity.purpose === "string" ? activity.purpose.slice(0, 500) : null,
      review_after_ms: typeof activity.review_after_ms === "number" ? activity.review_after_ms : null,
      expires_after_ms: typeof activity.expires_after_ms === "number" ? activity.expires_after_ms : null,
    } : null,
    relationship_revisions: Array.isArray(decision.relationships) ? decision.relationships.length : 0,
    routine_event_kinds: Array.isArray(attention.routine_event_kinds)
      ? attention.routine_event_kinds.filter((item): item is string => typeof item === "string").slice(0, 20) : [],
    speech_requested: decision.speech !== null && decision.speech !== undefined,
  };
}

export async function inspectContinuousLife(db: Pick<Pool, "execute">, soulId: number) {
  const [states] = await db.execute<RowDataPacket[]>(`SELECT state_version,motivation_version,attention_version,
    active_activity_id,updated_at FROM soul_life_state WHERE soul_id=?`, [soulId]);
  if (!states[0]) return { available: false, reason: "not_initialized" };
  const [motivation] = await db.execute<RowDataPacket[]>(`SELECT version,prior_version,cause_event_id,created_at,state_json
    FROM soul_motivation_revision WHERE soul_id=? ORDER BY version DESC LIMIT 10`, [soulId]);
  const [inbox] = await db.execute<RowDataPacket[]>(`SELECT i.inbox_id,i.event_id,e.event_kind,e.source_kind,e.audience,e.authority,
    i.sequence_no,i.priority,i.state,i.attempts,i.review_deadline,i.degradation_code,i.created_at,i.updated_at
    FROM soul_event_inbox i JOIN soul_life_event e ON e.event_id=i.event_id WHERE i.soul_id=?
    ORDER BY i.sequence_no DESC LIMIT 30`, [soulId]);
  const [decisions] = await db.execute<RowDataPacket[]>(`SELECT decision_id,trigger_event_id,state,model,tokens_in,tokens_out,
    created_at,committed_at,result_json FROM soul_life_decision WHERE soul_id=? ORDER BY created_at DESC LIMIT 30`, [soulId]);
  const [activities] = await db.execute<RowDataPacket[]>(`SELECT activity_id,version,parent_decision_id,purpose_text,adapter,state,
    review_at,expires_at,terminal_event_id,created_at,updated_at FROM soul_activity_plan WHERE soul_id=?
    ORDER BY created_at DESC LIMIT 20`, [soulId]);
  const [relationships] = await db.execute<RowDataPacket[]>(`SELECT counterpart_soul_id,MAX(version) version,MAX(created_at) updated_at
    FROM soul_relationship_revision WHERE owner_soul_id=? GROUP BY counterpart_soul_id ORDER BY updated_at DESC LIMIT 30`, [soulId]);
  const [refusals] = await db.execute<RowDataPacket[]>(`SELECT opportunity_fingerprint,motivation_version,evidence_version,
    reconsider_after,state,updated_at FROM soul_refusal_context WHERE soul_id=? ORDER BY updated_at DESC LIMIT 30`, [soulId]);
  return {
    available: true,
    soul_id: soulId,
    life: states[0],
    self_assessment_required: Number(states[0].motivation_version) === 0,
    motivations: motivation.map((row) => {
      const state = parsed(row.state_json);
      return { version: Number(row.version), prior_version: row.prior_version == null ? null : Number(row.prior_version),
        cause_event_id: row.cause_event_id, created_at: row.created_at,
        summary: typeof state.summary === "string" ? state.summary.slice(0, 500) : null,
        aspiration_count: Array.isArray(state.aspirations) ? state.aspirations.length : 0,
        concern_count: Array.isArray(state.concerns) ? state.concerns.length : 0 };
    }),
    inbox,
    decisions: decisions.map((row) => ({ decision_id: row.decision_id, trigger_event_id: row.trigger_event_id,
      state: row.state, model: row.model, tokens_in: row.tokens_in, tokens_out: row.tokens_out,
      created_at: row.created_at, committed_at: row.committed_at, ...safeLifeDecision(row.result_json) })),
    activities,
    execution_experience: await readExecutionExperience(db, soulId),
    relationships,
    refused_opportunities: refusals,
    redaction: "Event payloads, private speech and model rationale are not included.",
    gameplay_certified: false,
  };
}
