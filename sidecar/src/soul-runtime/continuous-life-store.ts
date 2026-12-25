import type { Pool, PoolConnection, RowDataPacket } from "mysql2/promise";
import { jevConfig, fixedCohortSize } from "../jev.ts";
import { readDecisionProfile } from "./decision-profile.ts";
import {recordAppraisalInterruption, type AppraisalFailureStage} from "./recovery-evidence.ts";
import { readExecutionExperience } from "./execution-experience.ts";
import { acquisitionTarget, nearbyQuestHints } from "./quest-opportunities.ts";
import { RecoveryObservationSchema } from "./recovery.ts";
import { GatheringObservationSchema, sameGatheringNode, validateGatheringTerminal, type GatheringObservation } from "./gathering.ts";
import { settlePartyDeparture } from "./party-departure-store.ts";
import { isDungeonPreparationTerminal } from "./dungeon-preparation-terminal.ts";
import { isDungeonEncounterTerminal } from "./dungeon-encounter-terminal.ts";
import { lockDungeonEncounterTerminalRuntime,settleDungeonEncounterTerminal } from "./dungeon-encounter-terminal-store.ts";
import { lockDungeonPreparationRuntime,settleDungeonPreparationTerminal } from "./dungeon-preparation-terminal-store.ts";
import {isDungeonLootTerminal} from "./dungeon-loot-terminal.ts";
import {isDungeonRunEvent,validateStoredDungeonRunEvent} from "./dungeon-run-event.ts";
import {lockDungeonLootTerminalRuntime,settleDungeonLootTerminal} from "./dungeon-loot-terminal-store.ts";
import { isContinuousDuelTerminal, lockDuelTerminalPair, settleDuelTerminal } from "./continuous-duel-store.ts";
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
  constructor(public readonly code: "claim_not_current" | "life_state_stale" | "inbox_unavailable" |
    "execution_unavailable" | "execution_identity_stale" | "execution_target_stale") {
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

export interface QuestExecutionClaim {
  soul_id: number;
  boot_id: string;
  character_guid: number;
  actor_generation: number;
  recovery?: import("zod").z.infer<typeof RecoveryObservationSchema>;
  recovery_adapter?: "return_home" | "leave_instance";
  gathering?: GatheringObservation;
}

export interface QuestExecutionLease {
  accept_quest: boolean;
  lease_id: string;
  activity_id: string;
  activity_version: number;
  adapter: "quest" | "return_home" | "leave_instance" | "gather";
  target_id: number;
  expires_at_ms: number;
}

export interface QuestExecutionCandidate {
  soul_id: number;
  character_guid: number;
  actor_generation: number;
  expires_at_ms?: number;
  fixed_cohort_execution?: true;
  adapter?: "return_home" | "leave_instance" | "gather" | "leave_party";
  target_id?: number;
}

export interface QuestBootstrapCandidate {
  soul_id: number;
  character_guid: number;
  due_cohort_review?: true;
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
  const payload = json(row.payload_json);
  const occurredAtMs = Number(row.occurred_at_ms), nowMs = Date.now();
  const obj = payload && typeof payload === "object" && !Array.isArray(payload)
    ? payload as Record<string, unknown> : null;
  const staleQuestOffer = row.source_kind === "native" && row.source_identity === "worldserver.quest" &&
    row.event_kind !== "quest.snapshot" && nowMs - occurredAtMs > 240_000 && Boolean(obj);
  const expiredOffer = (key: string) => {
    const offer = obj?.[key];
    return Boolean(offer && typeof offer === "object" && !Array.isArray(offer) &&
      typeof (offer as { expires_at_ms?: unknown }).expires_at_ms === "number" &&
      nowMs + 3_000 > Number((offer as { expires_at_ms: number }).expires_at_ms));
  };
  const stalePrep = expiredOffer("dungeon_preparation_offer");
  const staleEncounter = expiredOffer("dungeon_encounter_offer");
  const staleLoot = expiredOffer("dungeon_loot_offer");
  const stripped = new Set([
    ...(staleQuestOffer ? ["quest", "gather"] : []),
    ...(stalePrep ? ["dungeon"] : []),
    ...(staleEncounter ? ["dungeon_encounter"] : []),
    ...(staleLoot ? ["dungeon_loot"] : []),
  ]);
  return SoulLifeEventSchema.parse({
    event_id: row.event_id,
    soul_id: soulId,
    source: { kind: row.source_kind, identity: row.source_identity, boot_id: row.source_boot_id },
    dedupe_key: row.dedupe_key,
    kind: row.event_kind,
    actor_soul_id: row.actor_soul_id == null ? null : Number(row.actor_soul_id),
    actor_generation: row.actor_generation == null ? null : Number(row.actor_generation),
    occurred_at_ms: occurredAtMs,
    observed_at_ms: Number(row.observed_at_ms),
    audience: row.audience,
    authority: row.authority,
    payload_version: Number(row.payload_version),
    payload: obj && stripped.size > 0 ? {
      ...obj,
      ...(staleQuestOffer ? { eligible_target_ids: [] } : {}),
      ...(stalePrep ? { dungeon_preparation_offer: null } : {}),
      ...(staleEncounter ? { dungeon_encounter_offer: null } : {}),
      ...(staleLoot ? { dungeon_loot_offer: null } : {}),
      available_adapters: Array.isArray(obj.available_adapters)
        ? (obj.available_adapters as unknown[]).filter(a => typeof a !== "string" || !stripped.has(a))
        : [],
    } : payload,
  });
}

// A quest or gather plan is only claimable while its trigger is this fresh.
// Selection, claiming and retirement must agree, or a plan can become
// unclaimable while still occupying its soul.
const EXECUTION_TRIGGER_MAX_AGE_MS = 298_000;

export class ContinuousLifeStore {
  private reconciledBootId: string | null = null;
  private nextExecutionSweepMs = 0;

  constructor(private readonly db: Pool) {}

  private async reconcileNativeExecutionState(connection: PoolConnection): Promise<{
    bootId: string | null; swept: boolean;
  }> {
    const [runtime] = await connection.execute<RowDataPacket[]>(
      "SELECT boot_id FROM soul_native_runtime WHERE singleton=1 FOR SHARE",
    );
    const bootId = runtime[0] ? String(runtime[0].boot_id) : null;
    if (!bootId) return { bootId: null, swept: false };
    const bootChanged = this.reconciledBootId !== bootId;
    const swept = bootChanged || Date.now() >= this.nextExecutionSweepMs;
    if (bootChanged) {
      await connection.execute(`UPDATE soul_event_inbox i
        JOIN soul_life_event e ON e.event_id=i.event_id
        SET i.state='considered',i.degradation_code='native_boot_stale',i.claimed_by=NULL,
          i.claim_token=NULL,i.lease_until=NULL
        WHERE i.state IN ('pending','deferred','degraded','claimed') AND e.source_kind='native'
          AND e.source_identity='worldserver.quest' AND e.source_boot_id<>?`, [bootId]);
    }
    if (swept) {
      // A queued observation is not a durable permission. In particular, a
      // budget pause must not spend tomorrow's allowance planning from today's
      // position, quest log or exit. Keep the event for audit and let the native
      // bootstrap take a fresh snapshot; never expire human input or outcomes.
      // Retry-exhausted snapshots are equally stale. Leaving these dead letters
      // outstanding permanently blocks bootstrap, even after the model recovers.
      await connection.execute(`UPDATE soul_event_inbox i
        JOIN soul_life_event e ON e.event_id=i.event_id
        SET i.state='considered',i.degradation_code='native_snapshot_stale',
          i.claimed_by=NULL,i.claim_token=NULL,i.lease_until=NULL
        WHERE i.state IN ('pending','deferred','degraded','dead_letter') AND e.source_kind='native'
          AND e.source_identity='worldserver.quest' AND e.event_kind='quest.snapshot'
          AND e.source_boot_id=? AND e.observed_at_ms<UNIX_TIMESTAMP(NOW(3))*1000-300000`, [bootId]);
      const invalid = `(e.source_boot_id<>? OR a.expires_at<=NOW(3)
        OR (l.state IN ('issued','acknowledged') AND l.expires_at<=NOW(3)))`;
      await connection.execute(`UPDATE soul_life_state s
        JOIN soul_activity_plan a ON a.activity_id=s.active_activity_id
        JOIN soul_life_decision d ON d.decision_id=a.parent_decision_id
        JOIN soul_life_event e ON e.event_id=d.trigger_event_id
        LEFT JOIN soul_activity_execution_lease l ON l.activity_id=a.activity_id AND l.activity_version=a.version
        SET s.active_activity_id=NULL,s.state_version=s.state_version+1
        WHERE a.adapter IN ('quest','return_home','leave_instance','gather','leave_party','duel','dungeon','dungeon_encounter','dungeon_loot') AND a.state IN ('approved','active') AND ${invalid}`, [bootId]);
      await connection.execute(`UPDATE soul_activity_plan a
        JOIN soul_life_decision d ON d.decision_id=a.parent_decision_id
        JOIN soul_life_event e ON e.event_id=d.trigger_event_id
        LEFT JOIN soul_activity_execution_lease l ON l.activity_id=a.activity_id AND l.activity_version=a.version
        SET a.state=IF(a.state='active','failed','expired')
        WHERE a.adapter IN ('quest','return_home','leave_instance','gather','leave_party','duel','dungeon','dungeon_encounter','dungeon_loot') AND a.state IN ('approved','active') AND ${invalid}`, [bootId]);
      // An approved plan that was never leased before its trigger aged out can
      // no longer be claimed. Retire it, release the soul and make its review
      // due in one statement, so the next bootstrap page takes a fresh snapshot
      // instead of waiting for the plan's own expiry.
      await connection.execute(`UPDATE soul_activity_plan a
        JOIN soul_life_decision d ON d.decision_id=a.parent_decision_id
        JOIN soul_life_event e ON e.event_id=d.trigger_event_id
        LEFT JOIN soul_activity_execution_lease l ON l.activity_id=a.activity_id AND l.activity_version=a.version
        LEFT JOIN soul_life_state s ON s.soul_id=a.soul_id AND s.active_activity_id=a.activity_id
        LEFT JOIN soul_attention_schedule t ON t.soul_id=s.soul_id
        SET a.state='expired',s.active_activity_id=NULL,s.state_version=s.state_version+1,
          t.review_at=LEAST(t.review_at,NOW(3))
        WHERE a.adapter IN ('quest','gather') AND a.state='approved' AND l.lease_id IS NULL
          AND e.source_boot_id=? AND e.occurred_at_ms<UNIX_TIMESTAMP(NOW(3))*1000-${EXECUTION_TRIGGER_MAX_AGE_MS}`, [bootId]);
      await connection.execute(`UPDATE soul_activity_execution_lease l
        SET l.state=IF(l.boot_id=?,'expired','indeterminate')
        WHERE l.state IN ('issued','acknowledged') AND (l.expires_at<=NOW(3) OR l.boot_id<>?)`, [bootId, bootId]);
    }
    return { bootId, swept };
  }

  private confirmNativeReconciliation(result: { bootId: string | null; swept: boolean }) {
    if (result.bootId) this.reconciledBootId = result.bootId;
    if (result.swept) this.nextExecutionSweepMs = Date.now() + 10_000;
  }

  // With an existing transaction, the caller owns begin/commit/rollback/release.
  // This lets verified adapter outcomes and their inbox delivery commit atomically.
  async ingest(raw: unknown, transaction?: PoolConnection): Promise<{ event_id: string; duplicate: boolean; inbox_state: string }> {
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
    const connection = transaction ?? await this.db.getConnection();
    try {
      if (!transaction) await connection.beginTransaction();
      const duelPair = isContinuousDuelTerminal(event) ? await lockDuelTerminalPair(connection,event) : null;
      if(isDungeonPreparationTerminal(event)||isDungeonRunEvent(event))await lockDungeonPreparationRuntime(connection,event);
      if(isDungeonEncounterTerminal(event))await lockDungeonEncounterTerminalRuntime(connection,event);
      if(isDungeonLootTerminal(event))await lockDungeonLootTerminalRuntime(connection,event);
      const [souls] = await connection.execute<RowDataPacket[]>("SELECT id FROM soul WHERE id=?", [event.soul_id]);
      if (!souls[0]) throw new LifeClaimError("inbox_unavailable");
      const life = await ensureLifeState(connection, event.soul_id);
      if(isDungeonRunEvent(event))await validateStoredDungeonRunEvent(connection,event);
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
          if (!transaction) await connection.commit();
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
      if (!duplicateEvent && event.source.kind === "native" && event.authority === "observed" &&
          event.kind === "quest.snapshot" && event.actor_soul_id === event.soul_id && event.actor_generation !== null) {
        // A fresh body generation revokes plans and leases authored for its
        // predecessor before this observation reaches Luna.
        await connection.execute(`UPDATE soul_life_state s
          JOIN soul_activity_plan a ON a.activity_id=s.active_activity_id
          JOIN soul_life_decision d ON d.decision_id=a.parent_decision_id
          JOIN soul_life_event e ON e.event_id=d.trigger_event_id
          SET s.active_activity_id=NULL,s.state_version=s.state_version+1
          WHERE s.soul_id=? AND a.adapter IN ('quest','return_home','leave_instance','gather','leave_party','duel','dungeon','dungeon_encounter','dungeon_loot') AND a.state IN ('approved','active')
            AND (e.source_boot_id<>? OR e.actor_generation<>?)`, [event.soul_id,
          event.source.boot_id, event.actor_generation]);
        await connection.execute(`UPDATE soul_activity_execution_lease l
          JOIN soul_activity_plan a ON a.activity_id=l.activity_id
          JOIN soul_life_decision d ON d.decision_id=a.parent_decision_id
          JOIN soul_life_event e ON e.event_id=d.trigger_event_id
          SET l.state='indeterminate'
          WHERE a.soul_id=? AND a.adapter IN ('quest','return_home','leave_instance','gather','leave_party','duel','dungeon','dungeon_encounter','dungeon_loot') AND l.state IN ('issued','acknowledged')
            AND (e.source_boot_id<>? OR e.actor_generation<>?)`, [event.soul_id,
          event.source.boot_id, event.actor_generation]);
        await connection.execute(`UPDATE soul_activity_plan a
          JOIN soul_life_decision d ON d.decision_id=a.parent_decision_id
          JOIN soul_life_event e ON e.event_id=d.trigger_event_id
          SET a.state=IF(a.state='active','failed','expired')
          WHERE a.soul_id=? AND a.adapter IN ('quest','return_home','leave_instance','gather','leave_party','duel','dungeon','dungeon_encounter','dungeon_loot') AND a.state IN ('approved','active')
            AND (e.source_boot_id<>? OR e.actor_generation<>?)`, [event.soul_id,
          event.source.boot_id, event.actor_generation]);
      }
      if (["party.departed","party.departure.failed"].includes(event.kind)) await settlePartyDeparture(connection,event);
      if (duelPair) await settleDuelTerminal(connection,event,duelPair);
      if(isDungeonPreparationTerminal(event))await settleDungeonPreparationTerminal(connection,event);
      if(isDungeonEncounterTerminal(event))await settleDungeonEncounterTerminal(connection,event);
      if(isDungeonLootTerminal(event))await settleDungeonLootTerminal(connection,event);
      if (event.source.kind === "native" && event.authority === "observed" &&
          ["quest.completed", "quest.execution.failed", "recovery.completed", "recovery.failed", "gathering.completed", "gathering.failed"].includes(event.kind) &&
          event.actor_soul_id === event.soul_id && event.actor_generation !== null) {
        const leaseId = typeof event.payload.execution_lease_id === "string" ? event.payload.execution_lease_id : "";
        const activityId = typeof event.payload.activity_id === "string" ? event.payload.activity_id : "";
        const recovery = event.kind.startsWith("recovery.");
        const gathering = event.kind.startsWith("gathering.");
        const gatheringReceipt = gathering ? validateGatheringTerminal(event) : null;
        const questId = Number(gathering ? event.payload.resource_spawn_id : recovery ? event.payload.origin_instance_id : event.payload.quest_id);
        const observation = RecoveryObservationSchema.safeParse(event.payload.recovery);
        const walking = recovery && event.payload.recovery_adapter === "leave_instance";
        if (recovery && (event.source.identity !== "worldserver.quest" || !observation.success ||
            observation.data.generation !== event.actor_generation ||
            (event.kind === "recovery.completed" && (observation.data.in_dungeon || observation.data.instance_id !== 0 ||
              observation.data.grouped || (walking
                ? observation.data.exit_receipt?.lease_id !== leaseId || observation.data.exit_receipt?.phase !== "completed" ||
                  observation.data.exit_receipt?.destination_map_id !== observation.data.map_id
                : !observation.data.at_home))))) throw new Error("recovery_outcome_not_observed");
        if (leaseId && activityId && Number.isInteger(questId) && questId > 0) {
          if (gathering) {
            const [owners] = await connection.execute<RowDataPacket[]>(`SELECT l.*,UNIX_TIMESTAMP(l.issued_at)*1000 issued_ms,
              UNIX_TIMESTAMP(l.expires_at)*1000 expiry_ms,e.payload_json FROM soul_activity_execution_lease l
              JOIN soul_life_decision d ON d.decision_id=l.decision_id JOIN soul_life_event e ON e.event_id=d.trigger_event_id
              WHERE l.lease_id=? AND l.adapter='gather' AND l.boot_id=? AND l.soul_id=? AND l.actor_generation=? FOR UPDATE`,
            [leaseId, event.source.boot_id, event.soul_id, event.actor_generation]);
            const owner = owners[0];
            const prior = ((json(owner?.payload_json) as any)?.gathering_observations ?? [])
              .find((row: any) => row.spawn_id === questId);
            const origin = GatheringObservationSchema.safeParse(prior);
            if (!owner || !origin.success || (gatheringReceipt && (
              gatheringReceipt.native_generation !== origin.data.native_generation || gatheringReceipt.node_guid !== origin.data.node_guid ||
              gatheringReceipt.entry !== origin.data.entry || gatheringReceipt.map_id !== origin.data.map_id ||
              gatheringReceipt.actor_phase_mask !== origin.data.actor_phase_mask || gatheringReceipt.expires_at_ms !== Number(owner.expiry_ms) ||
              gatheringReceipt.acquired.some(item => item.acquired_at_ms < Number(owner.issued_ms) || item.acquired_at_ms >= Number(owner.expiry_ms)))))
              throw new Error("gathering_receipt_scope_mismatch");
          }
          const terminalState = event.kind.endsWith(".completed") ? "completed" : "failed";
          const [settled] = await connection.execute<any>(`UPDATE soul_activity_execution_lease l
            JOIN soul_playerbot p ON p.soul_id=l.soul_id
            SET l.state=?,l.terminal_event_id=?
            WHERE l.lease_id=? AND l.activity_id=? AND l.soul_id=? AND l.target_id=?
              AND l.boot_id=? AND l.actor_generation=? AND l.character_guid=p.character_guid
              AND l.adapter=? AND l.activity_version=? AND l.terminal_event_id IS NULL
              AND (l.state IN ('issued','acknowledged')
                OR (l.state='expired' AND ? >= UNIX_TIMESTAMP(l.issued_at)*1000
                  AND (? = 'failed' OR ? < UNIX_TIMESTAMP(l.expires_at)*1000)))`, [terminalState, event.event_id, leaseId,
            activityId, event.soul_id, questId, event.source.boot_id, event.actor_generation,
            gathering ? "gather" : recovery ? walking ? "leave_instance" : "return_home" : "quest",
            Number(event.payload.activity_version), event.occurred_at_ms, terminalState, event.occurred_at_ms]);
          if (settled.affectedRows === 1) {
            await connection.execute(`UPDATE soul_activity_plan SET state=?,terminal_event_id=?
              WHERE activity_id=? AND soul_id=? AND state IN ('active','failed') AND terminal_event_id IS NULL`, [terminalState, event.event_id, activityId, event.soul_id]);
            await connection.execute(`UPDATE soul_life_state SET active_activity_id=NULL
              WHERE soul_id=? AND active_activity_id=?`, [event.soul_id, activityId]);
          }
        }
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
      if (!transaction) await connection.commit();
      return { event_id: event.event_id, duplicate: duplicateEvent, inbox_state: inboxState };
    } catch (error) {
      if (!transaction) await connection.rollback();
      throw error;
    } finally { if (!transaction) connection.release(); }
  }

  async listQuestExecutionCandidates(bootId: string, cohortSoulIds: number[] = []): Promise<QuestExecutionCandidate[]> {
    const cohort = cohortSoulIds.length === fixedCohortSize() && new Set(cohortSoulIds).size === fixedCohortSize() &&
      cohortSoulIds.every(id => Number.isSafeInteger(id) && id > 0) ? cohortSoulIds : [];
    const read = async (filter: string, ids: number[], limit: 5 | 15 | 20) => {
      const [rows] = await this.db.execute<RowDataPacket[]>(`SELECT a.soul_id,a.adapter,a.scope_json,p.character_guid,e.actor_generation,
      UNIX_TIMESTAMP(a.expires_at)*1000 expires_at_ms
      FROM soul_activity_plan a
      JOIN soul_life_decision d ON d.decision_id=a.parent_decision_id
      JOIN soul_life_event e ON e.event_id=d.trigger_event_id
      JOIN soul_playerbot p ON p.soul_id=a.soul_id
      JOIN soul_native_runtime r ON r.singleton=1 AND r.boot_id=?
      JOIN acore_characters.characters c ON c.guid=p.character_guid AND c.online=1
      WHERE a.adapter IN ('quest','return_home','leave_instance','gather','leave_party') AND a.state='approved' AND a.expires_at>NOW(3) AND e.source_boot_id=?
        AND (a.adapter IN ('return_home','leave_instance','leave_party') OR e.occurred_at_ms>=UNIX_TIMESTAMP(NOW(3))*1000-${EXECUTION_TRIGGER_MAX_AGE_MS})
      ${filter} ORDER BY a.expires_at,a.created_at,a.activity_id LIMIT ${limit}`, [bootId, bootId, ...ids]);
      return rows;
    };
    // Reserve a small wider-population page for its unchanged one-claim slot.
    // More than one candidate allows native protected actors to be skipped.
    // The fixed cohort must not spend its finite consent window behind
    // thousands of other approved plans.
    // This metadata is not authority: every individual claim still revalidates.
    const marks = cohort.map(() => "?").join(",");
    const rows = cohort.length ? (await Promise.all([
      read(`AND a.soul_id IN (${marks})`, cohort, 15),
      read(`AND a.soul_id NOT IN (${marks})`, cohort, 5),
    ])).flat() : await read("", [], 20);
    return rows.map((row) => ({ soul_id: Number(row.soul_id), character_guid: Number(row.character_guid),
      actor_generation: Number(row.actor_generation),
      ...(cohort.includes(Number(row.soul_id)) ? { fixed_cohort_execution: true as const } : {}),
      ...(Number.isSafeInteger(Number(row.expires_at_ms)) && Number(row.expires_at_ms) > 0
        ? { expires_at_ms: Number(row.expires_at_ms) } : {}),
      ...(row.adapter === "gather" ? { target_id: Number((json(row.scope_json) as any)?.target_ids?.[0]) } : {}),
      ...(row.adapter === "return_home" || row.adapter === "leave_instance" || row.adapter === "gather" || row.adapter === "leave_party"
        ? { adapter: row.adapter as "return_home" | "leave_instance" | "gather" | "leave_party" } : {}) }))
      .filter((value) => Number.isInteger(value.soul_id) && value.soul_id > 0 &&
        Number.isInteger(value.character_guid) && value.character_guid > 0 &&
        Number.isInteger(value.actor_generation) && Number(value.actor_generation) >= 0);
  }

  async listQuestExecutionRevocations(bootId: string) {
    const [rows] = await this.db.execute<RowDataPacket[]>(`SELECT l.*,e.payload_json,
        UNIX_TIMESTAMP(l.expires_at)*1000 expires_at_ms
      FROM soul_activity_execution_lease l
      JOIN soul_activity_plan a ON a.activity_id=l.activity_id AND a.version=l.activity_version
      JOIN soul_life_decision d ON d.decision_id=l.decision_id
      JOIN soul_life_event e ON e.event_id=d.trigger_event_id
      JOIN soul_playerbot p ON p.soul_id=l.soul_id AND p.character_guid=l.character_guid
      JOIN soul_native_runtime r ON r.singleton=1 AND r.boot_id=l.boot_id
      WHERE l.boot_id=? AND l.adapter IN ('quest','gather') AND l.state IN ('issued','acknowledged')
        AND l.expires_at>NOW(3) AND a.state IN ('cancelled','suspended')
      ORDER BY l.issued_at,l.lease_id LIMIT 20`, [bootId]);
    return rows.map(row => ({ lease_id: String(row.lease_id), activity_id: String(row.activity_id),
      activity_version: Number(row.activity_version), soul_id: Number(row.soul_id),
      character_guid: Number(row.character_guid), actor_generation: Number(row.actor_generation),
      target_id: Number(row.target_id), expires_at_ms: Number(row.expires_at_ms),
      adapter: String(row.adapter),
      ...(row.adapter === "gather" ? { gathering: ((json(row.payload_json) as any)?.gathering_observations ?? [])
        .find((node: any) => node.spawn_id === Number(row.target_id)) } : {}),
      accept_quest: acquisitionTarget(json(row.payload_json), Number(row.target_id)) }));
  }

  async listQuestBootstrapCandidates(bootId: string, planReviewSoulIds: number[] = []): Promise<QuestBootstrapCandidate[]> {
    // Retirement removes stale decision evidence, not observation history.
    // Otherwise low-ID actors whose snapshots expire monopolize each page
    // while the rest of the population never reaches its first appraisal.
    // Due fixed-cohort reassessment must precede the wider population's first
    // observations, or thousands of unseen bodies starve living cohort reviews.
    const reviewIds = [...new Set(planReviewSoulIds.filter(id => Number.isSafeInteger(id) && id > 0))].slice(0, fixedCohortSize());
    const reviewSet = reviewIds.length ? `p.soul_id IN (${reviewIds.map(() => "?").join(",")})` : "FALSE";
    const cohortOnlyBootstrap = process.env.AI_MMO_COHORT_ONLY_APPRAISAL === "1" && reviewIds.length === fixedCohortSize();
    // Activity review and general attention are independent commitments. A
    // later routine-attention deadline must not hide an earlier plan review.
    const reviewDue = "(attention.review_at<=NOW(3) OR current_plan.review_at<=NOW(3))";
    const [rows] = await this.db.execute<RowDataPacket[]>(`SELECT DISTINCT p.soul_id,p.character_guid,
      ${reviewDue} review_due,
      CASE WHEN ${reviewSet} AND current_plan.adapter IN ('quest','gather')
          AND ${reviewDue} THEN -1
        WHEN ${reviewSet} AND NOT EXISTS (SELECT 1 FROM soul_life_event first_snapshot
        WHERE first_snapshot.source_kind='native' AND first_snapshot.source_identity='worldserver.quest'
          AND first_snapshot.source_boot_id=r.boot_id AND first_snapshot.event_kind='quest.snapshot'
          AND first_snapshot.actor_soul_id=p.soul_id) THEN 0
        WHEN ${reviewSet} THEN 1
        WHEN current_plan.soul_id IS NOT NULL THEN 2 ELSE 3 END bootstrap_priority,
      -- Seek the newest indexed observation; do not reread each soul's entire
      -- history on every five-second poll. Historical growth must not push the
      -- candidate response beyond the native transport's 6.5-second deadline.
      (SELECT observed.observed_at_ms FROM soul_life_event observed FORCE INDEX (ix_life_event_runtime_actor_time)
       WHERE observed.source_kind='native' AND observed.source_identity='worldserver.quest'
         AND observed.source_boot_id=r.boot_id AND observed.event_kind='quest.snapshot'
         AND observed.actor_soul_id=p.soul_id
       ORDER BY observed.observed_at_ms DESC LIMIT 1) last_snapshot_ms
      FROM soul_playerbot p
      JOIN acore_characters.characters c ON c.guid=p.character_guid AND c.online=1
      JOIN soul_native_runtime r ON r.singleton=1 AND r.boot_id=?
      LEFT JOIN soul_attention_schedule attention ON attention.soul_id=p.soul_id
      LEFT JOIN (
        SELECT DISTINCT a.soul_id,a.adapter,a.review_at FROM soul_activity_plan a FORCE INDEX (ix_activity_executor)
        JOIN soul_life_decision d ON d.decision_id=a.parent_decision_id
        JOIN soul_life_event e ON e.event_id=d.trigger_event_id
        WHERE a.adapter IN ('quest','return_home','leave_instance','gather','leave_party','duel') AND a.state IN ('approved','active') AND a.expires_at>NOW(3)
          AND e.source_boot_id=?
      ) current_plan ON current_plan.soul_id=p.soul_id
      WHERE ${cohortOnlyBootstrap ? `${reviewSet} AND ` : ""}(current_plan.soul_id IS NULL OR (current_plan.adapter IN ('quest','gather') AND ${reviewSet}
        AND ${reviewDue}
        AND NOT EXISTS (SELECT 1 FROM soul_life_event recent
          WHERE recent.source_kind='native' AND recent.source_identity='worldserver.quest'
            AND recent.source_boot_id=r.boot_id AND recent.event_kind='quest.snapshot'
            AND recent.actor_soul_id=p.soul_id
            AND recent.observed_at_ms>UNIX_TIMESTAMP(NOW(3))*1000-60000)))
        AND (NOT EXISTS (SELECT 1 FROM soul_life_event snapshot
          WHERE snapshot.source_kind='native' AND snapshot.source_identity='worldserver.quest'
            AND snapshot.source_boot_id=? AND snapshot.event_kind='quest.snapshot'
            AND snapshot.actor_soul_id=p.soul_id
            AND NOT EXISTS (SELECT 1 FROM soul_event_inbox retired
              WHERE retired.event_id=snapshot.event_id AND retired.soul_id=p.soul_id
                AND retired.state='considered' AND retired.degradation_code='native_snapshot_stale')) OR ${reviewDue})
        AND NOT EXISTS (
          SELECT 1 FROM soul_event_inbox pending FORCE INDEX (ix_inbox_due)
          JOIN soul_life_event pe ON pe.event_id=pending.event_id
          WHERE pending.soul_id=p.soul_id
            AND pending.state IN ('pending','deferred','degraded','claimed','dead_letter')
            AND pe.source_kind='native' AND pe.source_identity='worldserver.quest'
            AND pe.source_boot_id=?
        )
      ORDER BY bootstrap_priority,COALESCE(last_snapshot_ms,0),p.soul_id LIMIT 20`,
      [...reviewIds, ...reviewIds, ...reviewIds, bootId, bootId, ...(cohortOnlyBootstrap ? reviewIds : []), ...reviewIds, bootId, bootId]);
    return rows.map((row) => ({ soul_id: Number(row.soul_id), character_guid: Number(row.character_guid),
      ...(reviewIds.includes(Number(row.soul_id)) && [-1, 1].includes(Number(row.bootstrap_priority)) && Number(row.review_due) === 1
        ? { due_cohort_review: true as const } : {}) }))
      .filter((value) => Number.isInteger(value.soul_id) && value.soul_id > 0 &&
        Number.isInteger(value.character_guid) && value.character_guid > 0);
  }

  async claimQuestExecution(input: QuestExecutionClaim): Promise<QuestExecutionLease> {
    const adapter = input.gathering ? "gather" : input.recovery ? input.recovery_adapter ?? "return_home" : "quest";
    const connection = await this.db.getConnection();
    try {
      await connection.beginTransaction();
      const [runtime] = await connection.execute<RowDataPacket[]>(
        "SELECT boot_id FROM soul_native_runtime WHERE singleton=1 FOR SHARE",
      );
      const [plans] = await connection.execute<RowDataPacket[]>(`SELECT a.activity_id,a.version,a.parent_decision_id,
        a.scope_json,a.expires_at,e.source_boot_id,e.actor_generation,e.occurred_at_ms,p.character_guid,e.payload_json
        FROM soul_activity_plan a
        JOIN soul_life_decision d ON d.decision_id=a.parent_decision_id
        JOIN soul_life_event e ON e.event_id=d.trigger_event_id
        JOIN soul_playerbot p ON p.soul_id=a.soul_id
        WHERE a.soul_id=? AND a.adapter=? AND a.state='approved' AND a.expires_at>NOW(3)
          AND e.source_boot_id=?
          AND (a.adapter IN ('return_home','leave_instance') OR e.occurred_at_ms>=UNIX_TIMESTAMP(NOW(3))*1000-${EXECUTION_TRIGGER_MAX_AGE_MS})
        ORDER BY a.created_at,a.activity_id LIMIT 1 FOR UPDATE`, [input.soul_id, adapter, input.boot_id]);
      const plan = plans[0];
      if (!plan) throw new LifeClaimError("execution_unavailable");
      if (!runtime[0] || String(runtime[0].boot_id) !== input.boot_id ||
          String(plan.source_boot_id) !== input.boot_id || Number(plan.character_guid) !== input.character_guid ||
          Number(plan.actor_generation) !== input.actor_generation) {
        throw new LifeClaimError("execution_identity_stale");
      }
      const scope = json(plan.scope_json) as { target_ids?: unknown } | null;
      const targets = Array.isArray(scope?.target_ids) ? scope.target_ids : [];
      if (targets.length !== (adapter === "leave_instance" ? 2 : 1) || !Number.isInteger(targets[0]) || Number(targets[0]) <= 0) {
        throw new LifeClaimError("execution_target_stale");
      }
      const targetId = Number(targets[0]);
      const acceptQuest = adapter === "quest" && acquisitionTarget(json(plan.payload_json), targetId);
      if (adapter === "gather") {
        const body = GatheringObservationSchema.parse(input.gathering);
        const prior = ((json(plan.payload_json) as any)?.gathering_observations ?? []).find((row: any) => row.spawn_id === targetId);
        const origin = GatheringObservationSchema.safeParse(prior);
        if (!origin.success || !origin.data.execution_available || body.spawn_id !== targetId || !sameGatheringNode(origin.data, body))
          throw new LifeClaimError("execution_target_stale");
      } else if (adapter !== "quest") {
        const body = RecoveryObservationSchema.parse(input.recovery);
        const prior = RecoveryObservationSchema.safeParse((json(plan.payload_json) as any)?.recovery);
        if (!prior.success || (adapter === "return_home" ? !body.can_return_home : !body.exit ||
              body.exit.trigger_id !== targets[1] || prior.data.exit?.trigger_id !== body.exit.trigger_id ||
              prior.data.exit?.destination_map_id !== body.exit.destination_map_id) || !body.in_dungeon || body.grouped ||
            body.instance_id !== targetId || body.generation !== input.actor_generation ||
            prior.data.instance_id !== body.instance_id || prior.data.map_id !== body.map_id ||
            prior.data.home_map_id !== body.home_map_id || prior.data.generation !== body.generation ||
            prior.data.native_generation !== body.native_generation)
          throw new LifeClaimError("execution_target_stale");
      } else {
      const [eligible] = await connection.execute<RowDataPacket[]>(`SELECT 1 FROM acore_characters.character_queststatus
        WHERE guid=? AND quest=? AND status IN (1,3) LIMIT 1 FOR SHARE`, [input.character_guid, targetId]);
      if (!eligible[0]) {
        if (!acceptQuest) throw new LifeClaimError("execution_target_stale");
        const [hint] = await nearbyQuestHints(connection, [{ soul_id: input.soul_id, character_guid: input.character_guid }]);
        if (!hint.quest_hints.includes(targetId)) throw new LifeClaimError("execution_target_stale");
      }
      }
      const [existing] = await connection.execute<RowDataPacket[]>(`SELECT lease_id,activity_id,activity_version,adapter,
        target_id,UNIX_TIMESTAMP(expires_at)*1000 expires_at_ms,state,boot_id,character_guid,actor_generation
        FROM soul_activity_execution_lease WHERE activity_id=? AND activity_version=? FOR UPDATE`,
      [plan.activity_id, plan.version]);
      if (existing[0]) {
        const lease = existing[0];
        const same = ["issued", "acknowledged"].includes(String(lease.state)) &&
          String(lease.boot_id) === input.boot_id && Number(lease.character_guid) === input.character_guid &&
          Number(lease.actor_generation) === input.actor_generation && Number(lease.target_id) === targetId &&
          Number(lease.expires_at_ms) > Date.now();
        if (!same) throw new LifeClaimError("execution_unavailable");
        await connection.commit();
        return { accept_quest: acceptQuest, lease_id: String(lease.lease_id), activity_id: String(lease.activity_id),
          activity_version: Number(lease.activity_version), adapter, target_id: targetId,
          expires_at_ms: Number(lease.expires_at_ms) };
      }
      const leaseId = crypto.randomUUID();
      await connection.execute(`INSERT INTO soul_activity_execution_lease(lease_id,activity_id,activity_version,
        decision_id,soul_id,adapter,target_id,boot_id,character_guid,actor_generation,state,expires_at)
        VALUES(?,?,?,?,?,?,?,?,?,?, 'issued',LEAST(?,TIMESTAMPADD(SECOND,?,NOW(3))))`, [leaseId,
        plan.activity_id, plan.version, plan.parent_decision_id, input.soul_id, adapter, targetId, input.boot_id,
        input.character_guid, input.actor_generation, plan.expires_at, adapter === "gather" ? 120 : adapter === "return_home" ? 60 : 300]);
      await connection.execute("UPDATE soul_activity_plan SET state='active' WHERE activity_id=? AND version=? AND state='approved'",
        [plan.activity_id, plan.version]);
      const [issued] = await connection.execute<RowDataPacket[]>(`SELECT UNIX_TIMESTAMP(issued_at)*1000 issued_ms,
        UNIX_TIMESTAMP(expires_at)*1000 expires_at_ms
        FROM soul_activity_execution_lease WHERE lease_id=?`, [leaseId]);
      if ((adapter === "quest" || adapter === "gather") && plan.occurred_at_ms != null && issued[0]?.issued_ms != null &&
          Number(issued[0].issued_ms) - Number(plan.occurred_at_ms) > 300_000) {
        throw new LifeClaimError("execution_unavailable");
      }
      await connection.commit();
      return { accept_quest: acceptQuest, lease_id: leaseId, activity_id: String(plan.activity_id), activity_version: Number(plan.version),
        adapter, target_id: targetId, expires_at_ms: Number(issued[0].expires_at_ms) };
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally { connection.release(); }
  }

  async claim(workerId: string, soulId?: number, reviewSoulIds?: readonly number[]): Promise<LifeClaim | null> {
    // Extra drain lanes are restricted to the exact fixed hybrid cohort.
    if (reviewSoulIds && (reviewSoulIds.length !== fixedCohortSize() || new Set(reviewSoulIds).size !== fixedCohortSize() ||
        reviewSoulIds.some(id => !Number.isSafeInteger(id) || id <= 0))) return null;
    const connection = await this.db.getConnection();
    try {
      await connection.beginTransaction();
      if (soulId !== undefined) await ensureLifeState(connection, soulId);
      // Realm restarts, actor-generation changes and expired execution leases
      // revoke motor authority before another model appraisal is admitted.
      const reconciliation = await this.reconcileNativeExecutionState(connection);
      const expiredWhere = soulId === undefined ? "" : "AND soul_id=?";
      await connection.execute(`UPDATE soul_event_inbox SET state='pending',claimed_by=NULL,claim_token=NULL,
        lease_until=NULL WHERE state='claimed' AND lease_until<=NOW(3) ${expiredWhere}`, soulId === undefined ? [] : [soulId]);
      await connection.execute(`UPDATE soul_event_inbox SET state='dead_letter',degradation_code='appraisal_retry_exhausted'
        WHERE state IN ('pending','deferred','degraded') AND attempts>=5
        AND COALESCE(degradation_code,'')<>'daily_model_budget_exhausted'
        AND COALESCE(degradation_code,'') NOT LIKE 'daily model budget exhausted (%'
        ${expiredWhere}`, soulId === undefined ? [] : [soulId]);
      if (reviewSoulIds && !reconciliation.bootId) {
        await connection.commit();
        return null;
      }
      const cfg = !reviewSoulIds && soulId === undefined && process.env.AI_MMO_COHORT_ONLY_APPRAISAL === "1"
        ? jevConfig() : null;
      const cohortOnlyIds = cfg && cfg.mode === "hybrid" && cfg.samplePercent === 0 && cfg.cohort.length === fixedCohortSize() &&
        new Set(cfg.cohort).size === fixedCohortSize() ? cfg.cohort : [];
      const restrictToCohort = cohortOnlyIds.length === fixedCohortSize();
      const where = (soulId === undefined ? "" : "AND i.soul_id=?") + (reviewSoulIds
        ? ` AND i.soul_id IN (${reviewSoulIds.map(() => "?").join(",")}) AND (e.source_kind='system' OR (e.source_kind='native'
          AND (e.source_identity='worldserver.quest' OR e.source_identity IN ('worldserver.duel','worldserver.dungeon','worldserver.dungeon_encounter','worldserver.dungeon_loot'))
          AND e.source_boot_id=?))`
        : restrictToCohort ? ` AND i.soul_id IN (${cohortOnlyIds.map(() => "?").join(",")})` : "");
      const values = [...(soulId === undefined ? [] : [soulId]),
        ...(reviewSoulIds ? [...reviewSoulIds, reconciliation.bootId] : restrictToCohort ? cohortOnlyIds : [])];
      const eligible = `i.state IN ('pending','deferred','degraded') AND i.not_before<=NOW(3) ${where}
        AND NOT EXISTS (SELECT 1 FROM soul_event_inbox occupied WHERE occupied.soul_id=i.soul_id
          AND occupied.state='claimed' AND occupied.lease_until>NOW(3))` + (reviewSoulIds
        ? ` AND NOT EXISTS (SELECT 1 FROM soul_event_inbox urgent WHERE urgent.soul_id=i.soul_id
            AND urgent.state IN ('pending','deferred','degraded') AND urgent.not_before<=NOW(3)
            AND urgent.priority>i.priority)` : "");
      // Choose a hint without locking an inbox before its owner. Then serialize
      // at the existing life row and revalidate the hint under current locks.
      // This is the same life-before-inbox order used by ingestion/settlement.
      const [hints] = await connection.execute<RowDataPacket[]>(`SELECT i.inbox_id,i.soul_id
        FROM soul_event_inbox i JOIN soul_life_event e ON e.event_id=i.event_id
        WHERE ${eligible}
        ORDER BY LEAST(255,i.priority+FLOOR(TIMESTAMPDIFF(SECOND,i.created_at,NOW(3))/300)) DESC,
          i.inbox_id LIMIT 1`, values);
      const hint = hints[0];
      if (!hint) {
        await connection.commit();
        this.confirmNativeReconciliation(reconciliation);
        return null;
      }
      const life = await ensureLifeState(connection, Number(hint.soul_id));
      const [busy] = await connection.execute<RowDataPacket[]>(`SELECT inbox_id FROM soul_event_inbox
        WHERE soul_id=? AND state='claimed' AND lease_until>NOW(3) FOR UPDATE`, [hint.soul_id]);
      const [rows] = busy.length ? [[]] : await connection.execute<Array<InboxRow & EventRow>>(`SELECT i.*,e.*
        FROM soul_event_inbox i JOIN soul_life_event e ON e.event_id=i.event_id
        WHERE i.inbox_id=? AND i.soul_id=? AND ${eligible} FOR UPDATE`, [hint.inbox_id, hint.soul_id, ...values]);
      const row = rows[0];
      if (!row) {
        await connection.commit();
        this.confirmNativeReconciliation(reconciliation);
        return null;
      }
      const claimToken = crypto.randomUUID();
      await connection.execute(`UPDATE soul_event_inbox SET state='claimed',claimed_by=?,claim_token=?,
        lease_until=TIMESTAMPADD(SECOND,45,NOW(3)),attempts=attempts+1,expected_state_version=?,
        expected_motivation_version=? WHERE inbox_id=?`, [workerId, claimToken, Number(life.state_version),
        Number(life.motivation_version), Number(row.inbox_id)]);
      const [motivation] = await connection.execute<RowDataPacket[]>(`SELECT state_json FROM soul_motivation_revision
        WHERE soul_id=? AND version=?`, [row.soul_id, life.motivation_version]);
      const [identity] = await connection.execute<RowDataPacket[]>(`SELECT s.name,s.persona_json,g.goal_text legacy_goal,
        g.intent_text legacy_intent FROM soul s LEFT JOIN soul_goal g ON g.soul_id=s.id WHERE s.id=?`, [row.soul_id]);
      const playerProfile = await readDecisionProfile(connection, Number(row.soul_id));
      const executionExperience = await readExecutionExperience(connection, Number(row.soul_id),
        { bootId: row.source_boot_id, generation: row.actor_generation });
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
      this.confirmNativeReconciliation(reconciliation);
      return {
        inbox_id: Number(row.inbox_id), claim_token: claimToken,
        expected_state_version: Number(life.state_version), expected_motivation_version: Number(life.motivation_version),
        event: storedEvent(row, Number(row.soul_id)),
        awareness: {
          identity: identity[0] ? { name: identity[0].name, persona: json(identity[0].persona_json) } : null,
          player_profile: playerProfile,
          execution_experience: executionExperience,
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
    if (["dungeon_encounter","dungeon_loot"].includes(decision.activity?.adapter??"") && usage.model !== "gpt-5.6-luna") {
      throw new Error(`${decision.activity!.adapter}_requires_independent_luna`);
    }
    if (claim.expected_motivation_version === 0 && decision.motivation.change !== "revise") {
      throw new Error("initial_self_assessment_required");
    }
    for (let attempt = 1; ; attempt++) {
      const connection = await this.db.getConnection();
      try {
        await connection.beginTransaction();
        let life = await ensureLifeState(connection, Number(claim.event.soul_id));
        const [inboxes] = await connection.execute<InboxRow[]>(`SELECT *,lease_until<=NOW(3) lease_expired
          FROM soul_event_inbox WHERE inbox_id=? FOR UPDATE`, [claim.inbox_id]);
        const inbox = inboxes[0];
        if (!inbox || inbox.state !== "claimed" || inbox.claim_token !== claim.claim_token || inbox.lease_expired) {
          throw new LifeClaimError("claim_not_current");
        }
        if (Number(inbox.soul_id) !== Number(claim.event.soul_id)) {
          life = await ensureLifeState(connection, Number(inbox.soul_id));
        }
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
        const nextAttentionVersion = Number(life.attention_version) + 1;
        await connection.execute(`INSERT INTO soul_attention_schedule(soul_id,version,decision_id,routine_event_kinds,
          review_at) VALUES(?,?,?,?,TIMESTAMPADD(MICROSECOND,?,NOW(3)))
          ON DUPLICATE KEY UPDATE version=VALUES(version),decision_id=VALUES(decision_id),
            routine_event_kinds=VALUES(routine_event_kinds),review_at=VALUES(review_at)`, [inbox.soul_id,
          nextAttentionVersion, decision.decision_id, JSON.stringify(decision.attention.routine_event_kinds),
          decision.attention.review_after_ms * 1_000]);
        await connection.execute(`UPDATE soul_life_state SET state_version=?,motivation_version=?,attention_version=?,
          active_activity_id=? WHERE soul_id=? AND state_version=?`, [nextStateVersion, motivationVersion,
          nextAttentionVersion, activeActivityId, inbox.soul_id, claim.expected_state_version]);
        await connection.execute(`UPDATE soul_event_inbox SET state='considered',decision_id=?,claimed_by=NULL,
          claim_token=NULL,lease_until=NULL WHERE inbox_id=?`, [decision.decision_id, claim.inbox_id]);
        await connection.commit();
        return { committed: true, stale: false, state_version: nextStateVersion };
      } catch (error) {
        await connection.rollback();
        const deadlock = (error as { errno?: number })?.errno === 1213 ||
          (error as { code?: string })?.code === "ER_LOCK_DEADLOCK" ||
          (error instanceof Error && error.message.includes("Deadlock found when trying to get lock"));
        if (deadlock && attempt < 3) {
          await new Promise(resolve => setTimeout(resolve, 25 * attempt));
          continue;
        }
        throw error;
      } finally { connection.release(); }
    }
  }

  async deferForBudget(inboxId: number, claimToken: string): Promise<boolean> {
    // Capacity resets at UTC midnight; storage timestamps use the DB session's
    // clock. Add the UTC interval to NOW rather than assume the session timezone.
    // Only the exact current claim can refund this attempt. Repeated callbacks
    // cannot erase genuine failures or revive a completed/dead-letter event.
    const [result] = await this.db.execute<any>(`UPDATE soul_event_inbox
      SET state='deferred',degradation_code='daily_model_budget_exhausted',
        attempts=GREATEST(0,attempts-1),
        not_before=TIMESTAMPADD(SECOND,
          GREATEST(1,TIMESTAMPDIFF(SECOND,UTC_TIMESTAMP(),DATE_ADD(UTC_DATE(),INTERVAL 1 DAY)))+1,NOW(3)),
        claimed_by=NULL,claim_token=NULL,lease_until=NULL
      WHERE inbox_id=? AND state='claimed' AND claim_token=?`, [inboxId, claimToken]);
    return result.affectedRows === 1;
  }

  async degrade(inboxId: number, claimToken: string, code: string, retryAfterMs: number,
    stage: AppraisalFailureStage = "appraisal"): Promise<boolean> {
    const connection = await this.db.getConnection();
    try {
      await connection.beginTransaction();
      const [rows] = await connection.execute<RowDataPacket[]>(`SELECT i.*,e.source_boot_id
        FROM soul_event_inbox i JOIN soul_life_event e ON e.event_id=i.event_id
        WHERE i.inbox_id=? AND i.state='claimed' AND i.claim_token=? FOR UPDATE`, [inboxId,claimToken]);
      if (!rows[0]) { await connection.commit(); return false; }
      const [result] = await connection.execute<any>(`UPDATE soul_event_inbox SET state='degraded',degradation_code=?,
        not_before=TIMESTAMPADD(MICROSECOND,?,NOW(3)),claimed_by=NULL,claim_token=NULL,lease_until=NULL
        WHERE inbox_id=? AND state='claimed' AND claim_token=?`, [code.slice(0,64),retryAfterMs*1_000,inboxId,claimToken]);
      if (result.affectedRows !== 1) throw Error("appraisal_degradation_claim_changed");
      // A missing observability receipt must not rearm or undo safe deferral.
      // The extractor fails closed when no durable receipt is available.
      try { await recordAppraisalInterruption(connection,rows[0],claimToken,stage); }
      catch { console.warn("[continuous-life] interruption evidence unavailable"); }
      await connection.commit();
      return true;
    } catch (error) { await connection.rollback(); throw error; }
    finally { connection.release(); }
  }
}

export function parseLifeDecision(raw: unknown): SoulLifeDecision {
  return SoulLifeDecisionSchema.parse(raw);
}
