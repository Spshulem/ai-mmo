import type { Pool, PoolConnection, RowDataPacket } from "mysql2/promise";
import {
  SoulLifeEventSchema,
  SoulLifeDecisionSchema,
  lifeDigest,
  validateDecisionForEvent,
  validateDecisionCapabilities,
  refusalOpportunity,
  lifeEventAdmission,
  type SoulLifeDecision,
  type SoulLifeEvent,
} from "./continuous-life.ts";

export class LifeEventConflictError extends Error {
  readonly code = "life_event_conflict";
  constructor() { super("event identity was reused with different content"); }
}

export class LifeClaimError extends Error {
  constructor(public readonly code: "claim_not_current" | "life_state_stale" | "inbox_unavailable") {
    super(code);
  }
}

interface LifeStateRow extends RowDataPacket {
  state_version: number | string;
  motivation_version: number | string;
  attention_version: number | string;
  active_activity_id: string | null;
}

interface InboxRow extends RowDataPacket {
  inbox_id: number | string;
  soul_id: number | string;
  event_id: string;
  claim_token: string | null;
  expected_state_version: number | string | null;
  expected_motivation_version: number | string | null;
  state: string;
  lease_expired: number;
}

interface EventRow extends RowDataPacket {
  event_id: string;
  payload_hash: string;
  source_kind: SoulLifeEvent["source"]["kind"];
  source_identity: string;
  source_boot_id: string;
  dedupe_key: string;
  event_kind: string;
  actor_soul_id: number | null;
  actor_generation: number | null;
  occurred_at_ms: number | string;
  observed_at_ms: number | string;
  audience: SoulLifeEvent["audience"];
  authority: SoulLifeEvent["authority"];
  payload_version: number;
  payload_json: unknown;
}

export interface LifeClaim {
  inbox_id: number;
  claim_token: string;
  expected_state_version: number;
  expected_motivation_version: number;
  event: SoulLifeEvent;
  awareness: Record<string, unknown>;
}

function json(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try { return JSON.parse(value); } catch { return null; }
}

async function ensureLifeState(connection: PoolConnection, soulId: number): Promise<LifeStateRow> {
  await connection.execute("INSERT IGNORE INTO soul_life_state(soul_id) VALUES(?)", [soulId]);
  const [rows] = await connection.execute<LifeStateRow[]>(
    "SELECT * FROM soul_life_state WHERE soul_id=? FOR UPDATE", [soulId],
  );
  if (!rows[0]) throw new LifeClaimError("inbox_unavailable");
  return rows[0];
}

function storedEvent(row: EventRow, soulId: number): SoulLifeEvent {
  return SoulLifeEventSchema.parse({
    event_id: row.event_id,
    soul_id: soulId,
    source: { kind: row.source_kind, identity: row.source_identity, boot_id: row.source_boot_id },
    dedupe_key: row.dedupe_key,
    kind: row.event_kind,
    actor_soul_id: row.actor_soul_id == null ? null : Number(row.actor_soul_id),
    actor_generation: row.actor_generation == null ? null : Number(row.actor_generation),
    occurred_at_ms: Number(row.occurred_at_ms),
    observed_at_ms: Number(row.observed_at_ms),
    audience: row.audience,
    authority: row.authority,
    payload_version: Number(row.payload_version),
    payload: json(row.payload_json),
  });
}

export class ContinuousLifeStore {
  constructor(private readonly db: Pool) {}

  async ingest(raw: unknown): Promise<{ event_id: string; duplicate: boolean; inbox_state: string }> {
    const event = SoulLifeEventSchema.parse(raw);
    // Recipient is intentionally excluded: one observed event can be delivered
    // to several independently deciding souls without becoming several facts.
    const payloadHash = lifeDigest({
      source: event.source, dedupe_key: event.dedupe_key, kind: event.kind,
      actor_soul_id: event.actor_soul_id, actor_generation: event.actor_generation,
      occurred_at_ms: event.occurred_at_ms, observed_at_ms: event.observed_at_ms,
      audience: event.audience, authority: event.authority, payload_version: event.payload_version,
      payload: event.payload,
    });
    const connection = await this.db.getConnection();
    try {
      await connection.beginTransaction();
      const [souls] = await connection.execute<RowDataPacket[]>("SELECT id FROM soul WHERE id=?", [event.soul_id]);
      if (!souls[0]) throw new LifeClaimError("inbox_unavailable");
      const life = await ensureLifeState(connection, event.soul_id);
      const [existing] = await connection.execute<EventRow[]>(`SELECT * FROM soul_life_event
        WHERE event_id=? OR (source_kind=? AND source_identity=? AND source_boot_id=? AND dedupe_key=?)
        FOR UPDATE`, [event.event_id, event.source.kind, event.source.identity, event.source.boot_id, event.dedupe_key]);
      const duplicateEvent = Boolean(existing[0]);
      if (existing[0]) {
        if (existing[0].event_id !== event.event_id || existing[0].payload_hash !== payloadHash) {
          throw new LifeEventConflictError();
        }
        const [deliveries] = await connection.execute<RowDataPacket[]>(
          "SELECT state FROM soul_event_inbox WHERE soul_id=? AND event_id=?", [event.soul_id, event.event_id],
        );
        if (deliveries[0]) {
          await connection.commit();
          return { event_id: event.event_id, duplicate: true, inbox_state: String(deliveries[0].state) };
        }
      } else {
        await connection.execute(`INSERT INTO soul_life_event(event_id,source_kind,source_identity,source_boot_id,
          dedupe_key,event_kind,actor_soul_id,actor_generation,occurred_at_ms,observed_at_ms,audience,authority,
          payload_version,payload_hash,payload_json) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, [
          event.event_id, event.source.kind, event.source.identity, event.source.boot_id, event.dedupe_key,
          event.kind, event.actor_soul_id, event.actor_generation, event.occurred_at_ms, event.observed_at_ms,
          event.audience, event.authority, event.payload_version, payloadHash, JSON.stringify(event.payload),
        ]);
      }
      const [sequences] = await connection.execute<Array<RowDataPacket & { next_sequence: number | string }>>(
        "SELECT COALESCE(MAX(sequence_no),0)+1 next_sequence FROM soul_event_inbox WHERE soul_id=?", [event.soul_id],
      );
      let inboxState = "pending", degradationCode: string | null = null;
      const admission = lifeEventAdmission(event);
      const opportunity = refusalOpportunity(event);
      if (opportunity) {
        const [refusals] = await connection.execute<RowDataPacket[]>(`SELECT 1 FROM soul_refusal_context
          WHERE soul_id=? AND opportunity_fingerprint=? AND state='active' AND motivation_version=?
          AND evidence_version=? AND (reconsider_after IS NULL OR reconsider_after>NOW(3)) LIMIT 1`, [event.soul_id,
          opportunity.fingerprint, Number(life.motivation_version), opportunity.evidenceVersion]);
        if (refusals[0]) { inboxState = "considered"; degradationCode = "unchanged_refusal_suppressed"; }
      }
      await connection.execute(`INSERT INTO soul_event_inbox(soul_id,event_id,sequence_no,priority,state,review_deadline,
        expected_state_version,expected_motivation_version,degradation_code) VALUES(?,?,?,?,?,TIMESTAMPADD(MICROSECOND,?,NOW(3)),?,?,?)`, [
        event.soul_id, event.event_id, Number(sequences[0]?.next_sequence ?? 1), admission.priority,
        inboxState, admission.reviewWithinMs * 1_000, Number(life.state_version), Number(life.motivation_version), degradationCode,
      ]);
      await connection.commit();
      return { event_id: event.event_id, duplicate: duplicateEvent, inbox_state: inboxState };
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally { connection.release(); }
  }

  async claim(workerId: string, soulId?: number): Promise<LifeClaim | null> {
    const connection = await this.db.getConnection();
    try {
      await connection.beginTransaction();
      if (soulId !== undefined) await ensureLifeState(connection, soulId);
      const expiredWhere = soulId === undefined ? "" : "AND soul_id=?";
      await connection.execute(`UPDATE soul_event_inbox SET state='pending',claimed_by=NULL,claim_token=NULL,
        lease_until=NULL WHERE state='claimed' AND lease_until<=NOW(3) ${expiredWhere}`, soulId === undefined ? [] : [soulId]);
      await connection.execute(`UPDATE soul_event_inbox SET state='dead_letter',degradation_code='appraisal_retry_exhausted'
        WHERE state IN ('pending','deferred','degraded') AND attempts>=5 ${expiredWhere}`, soulId === undefined ? [] : [soulId]);
      const where = soulId === undefined ? "" : "AND i.soul_id=?";
      const values = soulId === undefined ? [] : [soulId];
      const [rows] = await connection.execute<Array<InboxRow & EventRow>>(`SELECT i.*,e.*
        FROM soul_event_inbox i JOIN soul_life_event e ON e.event_id=i.event_id
        WHERE i.state IN ('pending','deferred','degraded') AND i.not_before<=NOW(3) ${where}
        ORDER BY LEAST(255,i.priority+FLOOR(TIMESTAMPDIFF(SECOND,i.created_at,NOW(3))/300)) DESC,
          i.inbox_id LIMIT 1 FOR UPDATE`, values);
      const row = rows[0];
      if (!row) { await connection.commit(); return null; }
      const life = await ensureLifeState(connection, Number(row.soul_id));
      const claimToken = crypto.randomUUID();
      await connection.execute(`UPDATE soul_event_inbox SET state='claimed',claimed_by=?,claim_token=?,
        lease_until=TIMESTAMPADD(SECOND,45,NOW(3)),attempts=attempts+1,expected_state_version=?,
        expected_motivation_version=? WHERE inbox_id=?`, [workerId, claimToken, Number(life.state_version),
        Number(life.motivation_version), Number(row.inbox_id)]);
      const [motivation] = await connection.execute<RowDataPacket[]>(`SELECT state_json FROM soul_motivation_revision
        WHERE soul_id=? AND version=?`, [row.soul_id, life.motivation_version]);
      const [identity] = await connection.execute<RowDataPacket[]>(`SELECT s.name,s.persona_json,g.goal_text legacy_goal,
        g.intent_text legacy_intent FROM soul s LEFT JOIN soul_goal g ON g.soul_id=s.id WHERE s.id=?`, [row.soul_id]);
      const [activity] = life.active_activity_id ? await connection.execute<RowDataPacket[]>(
        "SELECT activity_id,purpose_text,adapter,scope_json,state,review_at,expires_at FROM soul_activity_plan WHERE activity_id=?",
        [life.active_activity_id],
      ) : [[]];
      const [commitments] = await connection.execute<RowDataPacket[]>(`SELECT c.commitment_id,c.state,c.proposal_json
        FROM soul_commitment c JOIN soul_commitment_participant p ON p.commitment_id=c.commitment_id
        WHERE p.soul_id=? AND c.state IN ('proposed','active') ORDER BY c.updated_at DESC LIMIT 20`, [row.soul_id]);
      const [relationships] = row.actor_soul_id == null ? [[]] : await connection.execute<RowDataPacket[]>(
        `SELECT state_json FROM soul_relationship_revision WHERE owner_soul_id=? AND counterpart_soul_id=?
         ORDER BY version DESC LIMIT 1`, [row.soul_id, row.actor_soul_id],
      );
      await connection.commit();
      return {
        inbox_id: Number(row.inbox_id), claim_token: claimToken,
        expected_state_version: Number(life.state_version), expected_motivation_version: Number(life.motivation_version),
        event: storedEvent(row, Number(row.soul_id)),
        awareness: {
          identity: identity[0] ? { name: identity[0].name, persona: json(identity[0].persona_json) } : null,
          motivation: motivation[0] ? json(motivation[0].state_json) : null,
          self_assessment_required: Number(life.motivation_version) === 0,
          current_activity: activity[0] ? { ...activity[0], scope_json: json(activity[0].scope_json) } : null,
          commitments: commitments.map((item) => ({ ...item, proposal_json: json(item.proposal_json) })),
          actor_relationship: relationships[0] ? json(relationships[0].state_json) : null,
          legacy_projection: identity[0] ? { goal: identity[0].legacy_goal ?? null, intent: identity[0].legacy_intent ?? null } : null,
        },
      };
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally { connection.release(); }
  }

  async commit(claim: Pick<LifeClaim, "inbox_id" | "claim_token" | "expected_state_version" | "expected_motivation_version" | "event">,
    rawDecision: unknown, usage: { model?: string; tokens_in?: number; tokens_out?: number } = {}): Promise<{ committed: boolean; stale: boolean; state_version: number }> {
    const decision = validateDecisionForEvent(rawDecision, claim.event);
    validateDecisionCapabilities(decision, claim.event);
    if (claim.expected_motivation_version === 0 && decision.motivation.change !== "revise") {
      throw new Error("initial_self_assessment_required");
    }
    const connection = await this.db.getConnection();
    try {
      await connection.beginTransaction();
      const [inboxes] = await connection.execute<InboxRow[]>(`SELECT *,lease_until<=NOW(3) lease_expired
        FROM soul_event_inbox WHERE inbox_id=? FOR UPDATE`, [claim.inbox_id]);
      const inbox = inboxes[0];
      if (!inbox || inbox.state !== "claimed" || inbox.claim_token !== claim.claim_token || inbox.lease_expired) {
        throw new LifeClaimError("claim_not_current");
      }
      const life = await ensureLifeState(connection, Number(inbox.soul_id));
      const stale = Number(life.state_version) !== claim.expected_state_version ||
        Number(life.motivation_version) !== claim.expected_motivation_version;
      await connection.execute(`INSERT INTO soul_life_decision(decision_id,soul_id,inbox_id,trigger_event_id,
        expected_state_version,expected_motivation_version,result_json,result_hash,state,model,tokens_in,tokens_out,committed_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,${stale ? "NULL" : "NOW(3)"})`, [decision.decision_id, inbox.soul_id, claim.inbox_id,
        claim.event.event_id, claim.expected_state_version, claim.expected_motivation_version, JSON.stringify(decision),
        lifeDigest(decision), stale ? "stale" : "committed", usage.model ?? null, usage.tokens_in ?? null, usage.tokens_out ?? null]);
      if (stale) {
        await connection.execute(`UPDATE soul_event_inbox SET state='pending',claimed_by=NULL,claim_token=NULL,
          lease_until=NULL,decision_id=? WHERE inbox_id=?`, [decision.decision_id, claim.inbox_id]);
        await connection.commit();
        return { committed: false, stale: true, state_version: Number(life.state_version) };
      }
      let motivationVersion = Number(life.motivation_version);
      if (decision.motivation.change === "revise") {
        motivationVersion += 1;
        await connection.execute(`INSERT INTO soul_motivation_revision(soul_id,version,prior_version,decision_id,
          cause_event_id,state_json) VALUES(?,?,?,?,?,?)`, [inbox.soul_id, motivationVersion,
          Number(life.motivation_version) || null, decision.decision_id, claim.event.event_id,
          JSON.stringify(decision.motivation.state)]);
      }
      const opportunity = refusalOpportunity(claim.event);
      if (opportunity) {
        if (decision.disposition === "wait" && decision.activity === null) {
          await connection.execute(`INSERT INTO soul_refusal_context(soul_id,opportunity_fingerprint,motivation_version,
            evidence_version,decision_id,reconsider_after,state) VALUES(?,?,?,?,?,TIMESTAMPADD(MICROSECOND,?,NOW(3)),'active')
            ON DUPLICATE KEY UPDATE motivation_version=VALUES(motivation_version),evidence_version=VALUES(evidence_version),
            decision_id=VALUES(decision_id),reconsider_after=VALUES(reconsider_after),state='active'`, [inbox.soul_id,
            opportunity.fingerprint, motivationVersion, opportunity.evidenceVersion, decision.decision_id,
            decision.attention.review_after_ms * 1_000]);
        } else {
          await connection.execute(`UPDATE soul_refusal_context SET state='superseded' WHERE soul_id=?
            AND opportunity_fingerprint=? AND state='active'`, [inbox.soul_id, opportunity.fingerprint]);
        }
      }
      for (const relationship of decision.relationships) {
        const [versions] = await connection.execute<Array<RowDataPacket & { version: number | string }>>(
          `SELECT COALESCE(MAX(version),0) version FROM soul_relationship_revision
           WHERE owner_soul_id=? AND counterpart_soul_id=?`, [inbox.soul_id, relationship.counterpart_soul_id],
        );
        const prior = Number(versions[0]?.version ?? 0), version = prior + 1;
        await connection.execute(`INSERT INTO soul_relationship_revision(owner_soul_id,counterpart_soul_id,version,
          prior_version,decision_id,cause_event_id,state_json) VALUES(?,?,?,?,?,?,?)`, [inbox.soul_id,
          relationship.counterpart_soul_id, version, prior || null, decision.decision_id, claim.event.event_id,
          JSON.stringify(relationship)]);
      }
      let activeActivityId = life.active_activity_id;
      if (decision.disposition === "cancel" || decision.disposition === "suspend") {
        if (activeActivityId) await connection.execute("UPDATE soul_activity_plan SET state=? WHERE activity_id=? AND soul_id=?",
          [decision.disposition === "cancel" ? "cancelled" : "suspended", activeActivityId, inbox.soul_id]);
        activeActivityId = null;
      } else if (decision.activity && decision.disposition === "commit") {
        if (activeActivityId && activeActivityId !== decision.activity.activity_id) {
          await connection.execute("UPDATE soul_activity_plan SET state='suspended' WHERE activity_id=? AND soul_id=?", [activeActivityId, inbox.soul_id]);
        }
        await connection.execute(`INSERT INTO soul_activity_plan(activity_id,soul_id,parent_decision_id,purpose_text,
          adapter,scope_json,state,review_at,expires_at) VALUES(?,?,?,?,?,?,'approved',
          TIMESTAMPADD(MICROSECOND,?,NOW(3)),TIMESTAMPADD(MICROSECOND,?,NOW(3)))`, [decision.activity.activity_id,
          inbox.soul_id, decision.decision_id, decision.activity.purpose, decision.activity.adapter,
          JSON.stringify(decision.activity.scope), decision.activity.review_after_ms * 1_000,
          decision.activity.expires_after_ms * 1_000]);
        activeActivityId = decision.activity.activity_id;
      } else if (decision.activity && decision.disposition === "continue" && decision.activity.activity_id !== activeActivityId) {
        throw new LifeClaimError("life_state_stale");
      }
      const nextStateVersion = Number(life.state_version) + 1;
      await connection.execute(`UPDATE soul_life_state SET state_version=?,motivation_version=?,attention_version=attention_version+1,
        active_activity_id=? WHERE soul_id=? AND state_version=?`, [nextStateVersion, motivationVersion, activeActivityId,
        inbox.soul_id, claim.expected_state_version]);
      await connection.execute(`UPDATE soul_event_inbox SET state='considered',decision_id=?,claimed_by=NULL,
        claim_token=NULL,lease_until=NULL WHERE inbox_id=?`, [decision.decision_id, claim.inbox_id]);
      await connection.commit();
      return { committed: true, stale: false, state_version: nextStateVersion };
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally { connection.release(); }
  }

  async degrade(inboxId: number, claimToken: string, code: string, retryAfterMs: number): Promise<boolean> {
    const [result] = await this.db.execute<any>(`UPDATE soul_event_inbox SET state='degraded',degradation_code=?,
      not_before=TIMESTAMPADD(MICROSECOND,?,NOW(3)),claimed_by=NULL,claim_token=NULL,lease_until=NULL
      WHERE inbox_id=? AND state='claimed' AND claim_token=?`, [code.slice(0, 64), retryAfterMs * 1_000, inboxId, claimToken]);
    return result.affectedRows === 1;
  }
}

export function parseLifeDecision(raw: unknown): SoulLifeDecision {
  return SoulLifeDecisionSchema.parse(raw);
}
