/** Read-only live audit. Attempts and model decisions never certify gameplay. */
import { pool } from "../src/db.ts";
import type { RowDataPacket } from "mysql2/promise";
import { inspectGameplayCoverage } from "../src/soul-runtime/gameplay-coverage.ts";
import { judgmentProvider } from "../src/judgment-provider.ts";

const db = pool();
const cohort = (process.env.SOUL_JEV_COHORT ?? "").split(",").filter(Boolean).map(Number);
if (cohort.length !== 100 || new Set(cohort).size !== 100 ||
    cohort.some(id => !Number.isSafeInteger(id) || id <= 0)) {
  throw new Error("Expected the fixed, distinct 100-soul cohort; audit cannot infer rollout scope.");
}

async function rows(sql: string, values: unknown[] = []) {
  return (await db.query<RowDataPacket[]>(sql, values))[0];
}

try {
  const [runtime] = await rows("SELECT boot_id,started_ms FROM soul_native_runtime WHERE singleton=1");
  if (!runtime) throw new Error("Native boot unavailable");
  const boot = runtime.boot_id;
  const observations = await rows(`SELECT COUNT(*) snapshots,COUNT(DISTINCT actor_soul_id) souls,
      MAX(observed_at_ms) latest_ms FROM soul_life_event
    WHERE source_kind='native' AND source_identity='worldserver.quest' AND source_boot_id=?
      AND event_kind='quest.snapshot' AND actor_soul_id IN (?)`, [boot, cohort]);
  const judgments = await rows(`SELECT
      JSON_UNQUOTE(JSON_EXTRACT(detail_json,'$.fallback_reason')) fallback_reason,
      COUNT(*) evaluated,SUM(JSON_EXTRACT(detail_json,'$.eligible')=TRUE) eligible,
      SUM(JSON_EXTRACT(detail_json,'$.selected')=TRUE) selected,
      SUM(JSON_EXTRACT(detail_json,'$.committed')=TRUE) committed
    FROM soul_activity_event WHERE event_type='judgment.evaluated'
      AND occurred_at>=FROM_UNIXTIME(?/1000) GROUP BY fallback_reason`, [runtime.started_ms]);
  const outsideJudgments = await rows(`SELECT COUNT(*) n FROM soul_activity_event
    WHERE event_type='judgment.evaluated' AND occurred_at>=FROM_UNIXTIME(?/1000)
      AND soul_id NOT IN (?)`, [runtime.started_ms, cohort]);
  const leases = await rows(`SELECT l.adapter,l.state,d.model,COUNT(*) n
    FROM soul_activity_execution_lease l JOIN soul_life_decision d ON d.decision_id=l.decision_id
    WHERE l.boot_id=? AND l.soul_id IN (?) GROUP BY l.adapter,l.state,d.model`, [boot, cohort]);
  // Match every scope component, including generation and the original plan version.
  // The timestamps come from observed native events, not the time of this audit.
  const outcomes = await rows(`SELECT e.event_kind,
      JSON_UNQUOTE(JSON_EXTRACT(e.payload_json,'$.reason')) reason,
      JSON_UNQUOTE(JSON_EXTRACT(e.payload_json,'$.native_admission_status')) native_admission,
      COUNT(DISTINCT l.lease_id) receipts,
      COUNT(DISTINCT CASE WHEN reflection.state='committed'
        AND reflection.committed_at>=FROM_UNIXTIME(e.observed_at_ms/1000)
        THEN l.lease_id END) reassessed,
      COUNT(DISTINCT CASE WHEN e.event_kind='quest.completed' AND l.state='completed'
        AND e.occurred_at_ms>=UNIX_TIMESTAMP(l.issued_at)*1000
        AND e.occurred_at_ms<UNIX_TIMESTAMP(l.expires_at)*1000
        AND JSON_UNQUOTE(JSON_EXTRACT(e.payload_json,'$.evidence_source'))='native_quest_reward'
        AND EXISTS (SELECT 1 FROM soul_life_event accepted
          WHERE accepted.source_kind='native' AND accepted.source_identity='worldserver.quest'
            AND accepted.source_boot_id=l.boot_id AND accepted.actor_soul_id=l.soul_id
            AND accepted.actor_generation=l.actor_generation
            AND accepted.event_kind='quest.accepted'
            AND JSON_UNQUOTE(JSON_EXTRACT(accepted.payload_json,'$.execution_lease_id'))=l.lease_id
            AND JSON_UNQUOTE(JSON_EXTRACT(accepted.payload_json,'$.activity_id'))=l.activity_id
            AND JSON_EXTRACT(accepted.payload_json,'$.activity_version')=l.activity_version
            AND JSON_EXTRACT(accepted.payload_json,'$.quest_id')=l.target_id
            AND JSON_UNQUOTE(JSON_EXTRACT(accepted.payload_json,'$.evidence_source'))='native_quest_accept'
            AND accepted.occurred_at_ms>=UNIX_TIMESTAMP(l.issued_at)*1000
            AND accepted.occurred_at_ms<=e.occurred_at_ms)
        AND reflection.state='committed'
        AND reflection.committed_at>=FROM_UNIXTIME(e.observed_at_ms/1000)
        THEN l.lease_id END) accepted_rewarded_reassessed
    FROM soul_activity_execution_lease l
    JOIN soul_life_decision owner ON owner.decision_id=l.decision_id
      AND owner.soul_id=l.soul_id AND owner.state='committed'
    JOIN soul_life_event e ON e.event_id=l.terminal_event_id
      AND e.source_kind='native' AND e.source_identity='worldserver.quest'
      AND e.source_boot_id=l.boot_id AND e.actor_soul_id=l.soul_id
      AND e.actor_generation=l.actor_generation
      AND JSON_UNQUOTE(JSON_EXTRACT(e.payload_json,'$.execution_lease_id'))=l.lease_id
      AND JSON_UNQUOTE(JSON_EXTRACT(e.payload_json,'$.activity_id'))=l.activity_id
      AND JSON_EXTRACT(e.payload_json,'$.activity_version')=l.activity_version
      AND JSON_EXTRACT(e.payload_json,'$.quest_id')=l.target_id
    LEFT JOIN soul_life_decision reflection ON reflection.trigger_event_id=e.event_id
      AND reflection.soul_id=l.soul_id
    WHERE l.boot_id=? AND l.adapter='quest' AND l.soul_id IN (?)
    GROUP BY e.event_kind,reason,native_admission`, [boot, cohort]);
  const budget = await rows(`SELECT budget_usd,spent_usd,reserved_usd
    FROM model_budget_daily WHERE budget_day=UTC_DATE()`);
  const gatheringSnapshots = await rows(`SELECT COUNT(*) snapshots,
    SUM(COALESCE(JSON_LENGTH(JSON_EXTRACT(payload_json,'$.gathering_observations')),0)) native_nodes,
    SUM(actor_soul_id NOT IN (?) AND COALESCE(JSON_LENGTH(JSON_EXTRACT(payload_json,'$.gathering_observations')),0)>0) outside_cohort_snapshots
    FROM soul_life_event WHERE source_identity='worldserver.quest' AND source_kind='native'
      AND source_boot_id=? AND event_kind='quest.snapshot'`, [cohort, boot]);
  const gatheringOutcomes = await rows(`SELECT l.state,COUNT(DISTINCT l.lease_id) leases,
      COUNT(DISTINCT CASE WHEN e.event_kind='gathering.completed' AND l.state='completed'
        AND JSON_UNQUOTE(JSON_EXTRACT(e.payload_json,'$.gathering_receipt.evidence_source'))='native_resource_inventory_acquisition'
        AND JSON_LENGTH(JSON_EXTRACT(e.payload_json,'$.gathering_receipt.acquired'))>0 THEN l.lease_id END) native_acquisitions,
      COUNT(DISTINCT CASE WHEN e.event_kind='gathering.completed' AND l.state='completed'
        AND reflection.state='committed' AND reflection.committed_at>=FROM_UNIXTIME(e.observed_at_ms/1000)
        THEN l.lease_id END) reassessed
    FROM soul_activity_execution_lease l
    LEFT JOIN soul_life_event e ON e.event_id=l.terminal_event_id AND e.source_kind='native'
      AND e.source_identity='worldserver.quest' AND e.source_boot_id=l.boot_id AND e.actor_soul_id=l.soul_id
      AND e.actor_generation=l.actor_generation
      AND JSON_UNQUOTE(JSON_EXTRACT(e.payload_json,'$.execution_lease_id'))=l.lease_id
      AND JSON_UNQUOTE(JSON_EXTRACT(e.payload_json,'$.activity_id'))=l.activity_id
      AND JSON_EXTRACT(e.payload_json,'$.activity_version')=l.activity_version
      AND JSON_EXTRACT(e.payload_json,'$.resource_spawn_id')=l.target_id
    LEFT JOIN soul_life_decision reflection ON reflection.trigger_event_id=e.event_id AND reflection.soul_id=l.soul_id
    WHERE l.boot_id=? AND l.adapter='gather' AND l.soul_id IN (?) GROUP BY l.state`, [boot, cohort]);
  const latest = Number(observations[0]?.latest_ms ?? 0);
  const fullQuests = outcomes.reduce((n, row) => n + Number(row.accepted_rewarded_reassessed), 0);
  const lifecycleCoverage = await inspectGameplayCoverage(db);
  console.log(JSON.stringify({
    audited_at: new Date().toISOString(), window: "current_native_boot",
    native_started_at: new Date(Number(runtime.started_ms)).toISOString(),
    native_observation_age_ms: latest ? Date.now() - latest : null,
    config: { judgment_provider: judgmentProvider(), jev_mode: process.env.SOUL_JEV_MODE, cohort_size: cohort.length,
      outside_sample_percent: process.env.SOUL_JEV_SAMPLE_PERCENT,
      daily_cap_usd: process.env.AI_MMO_DAILY_MODEL_BUDGET_USD },
    cohort_observations: observations, judgments, outside_cohort_judgments: outsideJudgments,
    attributable_leases: leases, native_quest_outcomes: outcomes,
    native_gathering_snapshots: gatheringSnapshots, native_gathering_outcomes: gatheringOutcomes,
    budget_utc_day: budget.length ? budget : "missing_ledger_not_zero_spend",
    goals: {
      quest_lifecycle: { accepted_rewarded_reassessed: fullQuests,
        status: fullQuests > 0 ? "native_chain_observed_not_full_soak_certification" : "unproven" },
      directed_whisper_and_say: "requires_separate_native_delivery_and_response_audit",
      five_member_dungeon: "requires_independent_consent_route_boss_loot_and_reassessment_audit",
      battleground: lifecycleCoverage.battleground,
      duel: lifecycleCoverage.duel,
      gathering: "requires_leased_resource_acquisition_custody_and_reassessment_audit",
      auction_house: lifecycleCoverage.auction_settlement,
      productive_action_hours: lifecycleCoverage.productive_action_hours,
      continuous_living: "requires_all_activity_audits_restart_outage_and_24_hour_soak_evidence",
    },
    complete: false,
    lifecycle_coverage: lifecycleCoverage,
  }, null, 2));
  // This partial audit cannot grant a rollout or full-goal pass even if a quest succeeds.
  process.exitCode = 2;
} catch {
  console.error("Gameplay audit unavailable; no completion conclusion can be drawn.");
  process.exitCode = 1;
} finally {
  await db.end();
}
