import type { Pool, RowDataPacket } from "mysql2/promise";
import { DungeonPreparationReceiptSchema } from "./dungeon-preparation-terminal.ts";
import { GatheringReceiptSchema } from "./gathering.ts";
import { questAcquisitionEvidence } from "./quest-acquisition-evidence.ts";

const LIMIT = 6;
function parsed(value: unknown): any {
  try { return typeof value === "string" ? JSON.parse(value) : value; } catch { return null; }
}
function quest(value: unknown, target: number) {
  const list = parsed(value);
  return Array.isArray(list) ? list.slice(0, 20).find(q => q && Number(q.id) === target) : null;
}

/** Persisted reward-POI distances are lower bounds, not paths or completion receipts. */
export function questRewardTravel(before: unknown, after: unknown, beforeLocation: unknown,
  afterLocation: unknown, target: number) {
  const a = quest(before, target), b = quest(after, target);
  const from = parsed(beforeLocation), to = parsed(afterLocation);
  if (!a || !b || a.stage !== "ready_for_turn_in" || b.stage !== "ready_for_turn_in" ||
      !from || !to || from.source !== "persisted_character_position" || to.source !== from.source ||
      !Number.isSafeInteger(from.map) || from.map < 0 || to.map !== from.map) return null;
  const start = a.minimum_reward_poi_distance_yards, end = b.minimum_reward_poi_distance_yards;
  if (typeof start !== "number" || typeof end !== "number" ||
      !Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end < 0) return null;
  return { source: "persisted_reward_poi_lower_bounds", map_id: from.map,
    before_yards: start, after_yards: end, decrease_yards: start - end,
    path_verified: false, arrival_verified: false, reward_verified: false };
}

/** Compare only matched counters. Absent/changed evidence is unknown, not zero progress. */
export function questProgressDelta(before: unknown, after: unknown, target: number) {
  const a = quest(before, target), b = quest(after, target);
  if (!a || !b || !Array.isArray(a.progress) || !Array.isArray(b.progress) ||
      a.progress.length > 10 || b.progress.length !== a.progress.length) return null;
  const stages = ["available_to_accept", "objectives_incomplete", "ready_for_turn_in"];
  if (!stages.includes(a.stage) || !stages.includes(b.stage)) return null;
  if ([...a.progress, ...b.progress].some(p => !p || !["item", "creature_or_object"].includes(p.kind) ||
      !Number.isSafeInteger(p.slot) || p.slot < 1)) return null;
  const counters = (rows: any[]) => new Map(rows.map(p => [`${p.kind}:${p.slot}`, p]));
  const ac = counters(a.progress), bc = counters(b.progress);
  if (ac.size !== a.progress.length || bc.size !== b.progress.length) return null;
  let delta = 0;
  for (const [key, previous] of ac) {
    const current = bc.get(key);
    if (!current || !Number.isSafeInteger(previous.required) || previous.required < 1 ||
        current.required !== previous.required || !Number.isSafeInteger(previous.current) ||
        !Number.isSafeInteger(current.current) || previous.current < 0 || current.current < 0 ||
        previous.current > previous.required || current.current > current.required) return null;
    delta += current.current - previous.current;
  }
  return { before_stage: a.stage, after_stage: b.stage, objective_credit_delta: delta };
}

/** Small, factual episodic context; never a retry policy, new authority, or private transcript. */
export async function readExecutionExperience(db: Pick<Pool, "execute">, soulId: number,
  trigger?: { bootId: string; generation: number | null }) {
  const [rows] = await db.execute<RowDataPacket[]>(`SELECT l.lease_id,l.adapter,l.target_id,l.state,
    l.boot_id,l.actor_generation,UNIX_TIMESTAMP(l.issued_at)*1000 issued_at_ms,
    UNIX_TIMESTAMP(l.expires_at)*1000 expires_at_ms,
    e.event_id,e.event_kind,UNIX_TIMESTAMP(e.created_at)*1000 terminal_at_ms,
    JSON_UNQUOTE(JSON_EXTRACT(e.payload_json,'$.reason')) reason,
    JSON_UNQUOTE(JSON_EXTRACT(e.payload_json,'$.native_retirement_reason')) retirement_reason,
    JSON_EXTRACT(e.payload_json,'$.native_objective_clear_observed_at_ms') objective_clear_at_ms,
    JSON_EXTRACT(e.payload_json,'$.native_acquisition_trace') acquisition_trace,
    JSON_EXTRACT(e.payload_json,'$.dungeon_preparation_receipt') preparation_receipt,
    JSON_EXTRACT(e.payload_json,'$.gathering_receipt') gathering_receipt,
    JSON_UNQUOTE(JSON_EXTRACT(e.payload_json,'$.native_admission_status')) native_admission_status,
    JSON_EXTRACT(b.payload_json,'$.eligible_quests') before_quests,
    JSON_EXTRACT(e.payload_json,'$.eligible_quests') after_quests,
    JSON_EXTRACT(b.payload_json,'$.character_location') before_location,
    JSON_EXTRACT(e.payload_json,'$.character_location') after_location,
    JSON_UNQUOTE(JSON_EXTRACT(e.payload_json,'$.evidence_source')) reward_evidence_source,
    EXISTS(SELECT 1 FROM soul_life_event qa WHERE l.adapter='quest'
      AND qa.source_kind='native' AND qa.source_identity='worldserver.quest'
      AND qa.authority='observed' AND qa.event_kind='quest.accepted'
      AND qa.actor_soul_id=l.soul_id AND qa.actor_generation=l.actor_generation AND qa.source_boot_id=l.boot_id
      AND JSON_UNQUOTE(JSON_EXTRACT(qa.payload_json,'$.execution_lease_id'))=l.lease_id
      AND JSON_UNQUOTE(JSON_EXTRACT(qa.payload_json,'$.activity_id'))=l.activity_id
      AND JSON_EXTRACT(qa.payload_json,'$.activity_version')=l.activity_version
      AND JSON_EXTRACT(qa.payload_json,'$.quest_id')=l.target_id
      AND qa.created_at>=l.issued_at AND qa.created_at<=l.expires_at) acceptance_observed,
    EXISTS(SELECT 1 FROM soul_life_decision rd WHERE rd.trigger_event_id=e.event_id
      AND rd.soul_id=l.soul_id AND rd.state='committed') terminal_reassessed
    FROM (SELECT * FROM soul_activity_execution_lease WHERE soul_id=?
      ORDER BY issued_at DESC,lease_id DESC LIMIT 6) l
    JOIN soul_life_decision d ON d.decision_id=l.decision_id
    JOIN soul_life_event b ON b.event_id=d.trigger_event_id
    LEFT JOIN soul_life_event e ON e.event_id=l.terminal_event_id
      AND e.source_kind='native' AND e.source_identity='worldserver.quest' AND e.authority='observed'
      AND e.actor_soul_id=l.soul_id AND e.source_boot_id=l.boot_id AND e.actor_generation=l.actor_generation
      AND JSON_UNQUOTE(JSON_EXTRACT(e.payload_json,'$.execution_lease_id'))=l.lease_id
      AND JSON_UNQUOTE(JSON_EXTRACT(e.payload_json,'$.activity_id'))=l.activity_id
      AND JSON_EXTRACT(e.payload_json,'$.activity_version')=l.activity_version
      AND (CASE WHEN l.adapter='quest' THEN JSON_EXTRACT(e.payload_json,'$.quest_id')
        WHEN l.adapter='gather' THEN JSON_EXTRACT(e.payload_json,'$.resource_spawn_id')
        WHEN l.adapter='dungeon' THEN JSON_EXTRACT(e.payload_json,'$.dungeon_id')
        ELSE JSON_EXTRACT(e.payload_json,'$.origin_instance_id') END)=l.target_id
    ORDER BY l.issued_at DESC,l.lease_id DESC`, [soulId]);
  return { source: "persisted_execution_leases_and_native_receipts", window: "latest_6_attempts_not_lifetime",
    attempts: rows.slice(0, LIMIT).map(row => {
      const prefix = row.adapter === "quest" ? "quest" : row.adapter === "gather" ? "gathering" :
        ["return_home", "leave_instance"].includes(row.adapter) ? "recovery" : null;
      const gathering = GatheringReceiptSchema.safeParse(parsed(row.gathering_receipt));
      const gatheringBound = gathering.success && gathering.data.lease_id === row.lease_id &&
        gathering.data.spawn_id === Number(row.target_id) && gathering.data.phase === row.state &&
        gathering.data.expires_at_ms === Number(row.expires_at_ms) &&
        gathering.data.acquired.every(item => item.acquired_at_ms >= Number(row.issued_at_ms) &&
          item.acquired_at_ms < Number(row.expires_at_ms) && item.acquired_at_ms <= Number(row.terminal_at_ms));
      const gatheringFailureUnobserved = row.state === "failed" && row.gathering_receipt == null &&
        row.native_admission_status === "unobserved";
      const expectedKind = prefix === "quest" && row.state === "failed" ? "quest.execution.failed" : `${prefix}.${row.state}`;
      const outcome = prefix && ["completed", "failed"].includes(row.state) && row.event_id && row.event_kind === expectedKind &&
        (row.adapter !== "gather" || gatheringBound || gatheringFailureUnobserved)
        ? row.state as "completed" | "failed" : null;
      const reason = outcome && typeof row.reason === "string" && /^[a-z0-9_]{1,64}$/.test(row.reason) ? row.reason : null;
      const retirementReason = outcome === "failed" && row.adapter === "quest" && reason === "native_lease_retired" &&
        ["clock_regressed", "lease_expired", "quest_changed", "group_changed", "owner_changed", "native_ineligible",
          "objective_spawn_unavailable", "objective_poi_unavailable", "reward_poi_unavailable",
          "objective_visit_no_progress", "reward_visit_no_progress", "quest_status_ended", "ai_full_reset"]
          .includes(row.retirement_reason) ? String(row.retirement_reason) : null;
      const clearedAt = Number(row.objective_clear_at_ms);
      const clearTime = retirementReason && Number.isSafeInteger(clearedAt) && clearedAt > 0 &&
        clearedAt >= Number(row.issued_at_ms) && clearedAt < Number(row.expires_at_ms) &&
        clearedAt <= Number(row.terminal_at_ms) ? clearedAt : null;
      const receipt = DungeonPreparationReceiptSchema.safeParse(parsed(row.preparation_receipt));
      const preparation = row.adapter === "dungeon" && row.event_id && receipt.success &&
        receipt.data.lease_id === row.lease_id && receipt.data.boot_id === row.boot_id &&
        ((row.state === "failed" && row.event_kind === "dungeon.preparation.ended" && receipt.data.phase === "preparation_ended") ||
         (row.event_kind === "dungeon.preparation.failed" &&
          (row.state === "failed" && receipt.data.phase === "cancelled" ||
           row.state === "failed" && ["denied", "expired", "failed"].includes(receipt.data.phase))))
        ? { event_id: row.event_id, phase: receipt.data.phase, reason: receipt.data.reason,
            observed_at_ms: receipt.data.observed_at_ms, queued_at_ms: receipt.data.queued_at_ms,
            gameplay_completion_observed: false as const } : null;
      const acquisition = outcome && row.adapter==="quest" ? questAcquisitionEvidence(parsed(row.acquisition_trace),
        {leaseId:String(row.lease_id),questId:Number(row.target_id),issuedAtMs:Number(row.issued_at_ms),
          expiresAtMs:Number(row.expires_at_ms),terminalAtMs:Number(row.terminal_at_ms)}) : null;
      return { execution_id: row.lease_id, adapter: row.adapter, target_id: Number(row.target_id),
        lease_state: row.state, issued_at_ms: Number(row.issued_at_ms),
        preparation_outcome: preparation,
        same_session_as_trigger: trigger ? row.boot_id === trigger.bootId && Number(row.actor_generation) === trigger.generation : null,
        native_outcome: outcome ? { state: outcome, event_id: row.event_id, at_ms: Number(row.terminal_at_ms), reason,
          retirement_reason: retirementReason,
          ...(clearTime === null ? {} : { objective_clear_observed_at_ms: clearTime }) } : null,
        ...(acquisition ? { acquisition_diagnostic:acquisition } : {}),
        gathering_acquisition: outcome && gatheringBound && gathering.success ? {
          source: "historical_native_resource_inventory_acquisition", current_inventory_verified: false as const,
          items: gathering.data.acquired.map(item => ({ item_id: item.item_id, quantity: item.quantity,
            acquired_at_ms: item.acquired_at_ms })) } : null,
        quest_progress: outcome && row.adapter === "quest" ? questProgressDelta(row.before_quests, row.after_quests, Number(row.target_id)) : null,
        reward_travel: outcome && row.adapter === "quest" ? questRewardTravel(row.before_quests, row.after_quests,
          row.before_location, row.after_location, Number(row.target_id)) : null,
        quest_lease_evidence: row.adapter === "quest" ? {
          acceptance_observed: Number(row.acceptance_observed) === 1,
          objective_credit_delta: outcome ? questProgressDelta(row.before_quests, row.after_quests, Number(row.target_id))?.objective_credit_delta ?? null : null,
          native_reward_observed: outcome === "completed" && row.event_kind === "quest.completed" &&
            row.reward_evidence_source === "native_quest_reward",
          terminal_reassessed: Number(row.terminal_reassessed) === 1,
          full_quest_lifecycle_certified: false as const,
        } : null };
    }) };
}
