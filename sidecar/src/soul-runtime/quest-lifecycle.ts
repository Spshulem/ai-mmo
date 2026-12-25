import { z } from "zod";
import type { Pool, RowDataPacket } from "mysql2/promise";
import { lifeDigest, SoulLifeDecisionSchema } from "./continuous-life.ts";
import { fixedCohortSize } from "../jev.ts";
import { coreSchemas, resolveCoreDialect, type CoreDatabaseSchemas } from "../core-dialect.ts";

const MAX_LEVEL = resolveCoreDialect().maxLevel;

const LIMIT = 1000;
type Row = Record<string, any>;
type Window = { fromMs: number; toMs: number; bootId: string; cohort: number[] };
const decode = (value: any): any => { try { return typeof value === "string" ? JSON.parse(value) : value; } catch { return null; } };
const integer = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value);
const soloModels = new Set(["gpt-5.6-luna", "gpt-6-luna:decisions", "jev-1.13.0"]);
const Reward = z.object({
  lease_id: z.string().uuid(), quest_id: z.number().int().positive(),
  character_guid: z.number().int().positive(), actor_generation: z.number().int().nonnegative(),
  boot_id: z.string().uuid(), objective_complete_at_ms: z.number().int().positive(),
  reward_observed_at_ms: z.number().int().positive(), level: z.number().int().min(1).max(MAX_LEVEL),
  xp: z.number().int().min(0).max(4294967295), rewarded: z.literal(true),
  evidence_source: z.literal("native_owned_quest_reward"),
}).strict();

function bound(row: Row, window: Window) {
  const decision = SoulLifeDecisionSchema.parse(decode(row.consent_json));
  const times = [row.issued_ms, row.expiry_ms, row.consent_ms, row.trigger_ms].map(Number);
  if (!times.every(Number.isSafeInteger) || Number(row.issued_ms) < window.fromMs ||
      Number(row.issued_ms) > window.toMs || Number(row.expiry_ms) <= Number(row.issued_ms) ||
      ![row.soul_id,row.character_guid,row.target_id,row.activity_version].every(v => v != null && Number.isSafeInteger(Number(v)) && Number(v)>0) ||
      row.actor_generation == null || !Number.isSafeInteger(Number(row.actor_generation)) || Number(row.actor_generation)<0 ||
      Number(row.expiry_ms) - Number(row.issued_ms) > 900000 || row.boot_id !== window.bootId ||
      !window.cohort.includes(Number(row.soul_id)) || row.adapter !== "quest" ||
      (row.consent_model != null && !soloModels.has(row.consent_model)) ||
      row.parent_id !== row.decision_id || decision.decision_id !== row.decision_id ||
      decision.disposition !== "commit" || decision.activity?.adapter !== "quest" ||
      decision.activity.activity_id !== row.activity_id ||
      lifeDigest(decision.activity.scope) !== lifeDigest(decode(row.plan_scope)) ||
      decision.activity.scope.target_ids.length !== 1 || decision.activity.scope.target_ids[0] !== Number(row.target_id) ||
      !decision.evidence.includes(row.trigger_id) || row.trigger_boot !== row.boot_id ||
      Number(row.trigger_actor) !== Number(row.soul_id) || Number(row.trigger_generation) !== Number(row.actor_generation) ||
      row.trigger_source !== "worldserver.quest" || row.trigger_kind !== "native" || row.trigger_authority !== "observed" ||
      Number(row.consent_ms) < Number(row.trigger_ms) || Number(row.consent_ms) > Number(row.issued_ms) ||
      Number(row.issued_ms) - Number(row.trigger_ms) > 300000) throw Error("quest_scope_mismatch");
  return row;
}

function terminalBound(row: Row, window: Window) {
  return !!row.terminal_id && ["completed", "failed"].includes(row.state) &&
    row.terminal_kind === (row.state === "completed" ? "quest.completed" : "quest.execution.failed") &&
    row.terminal_source === "worldserver.quest" && row.terminal_source_kind === "native" &&
    row.terminal_authority === "observed" && row.terminal_audience === "self" && row.terminal_boot === row.boot_id &&
    Number(row.terminal_actor) === Number(row.soul_id) && Number(row.terminal_generation) === Number(row.actor_generation) &&
    row.event_lease_id === row.lease_id && row.event_activity_id === row.activity_id &&
    Number(row.event_activity_version) === Number(row.activity_version) && Number(row.event_quest_id) === Number(row.target_id) &&
    integer(Number(row.terminal_ms)) && Number(row.terminal_ms) >= Number(row.issued_ms) &&
    integer(Number(row.terminal_observed_ms)) && Number(row.terminal_observed_ms) >= Number(row.terminal_ms) &&
    Number(row.terminal_observed_ms) <= window.toMs;
}

function validateWindow(window: Window) {
  if (!Number.isSafeInteger(window.fromMs) || !Number.isSafeInteger(window.toMs) || window.fromMs >= window.toMs ||
      window.toMs - window.fromMs > 86400000 || !z.string().uuid().safeParse(window.bootId).success ||
      window.cohort.length !== fixedCohortSize() || new Set(window.cohort).size !== fixedCohortSize() ||
      window.cohort.some(id => !Number.isSafeInteger(id) || id <= 0)) throw Error("invalid_quest_window");
}

/** Native stages remain separate. No expired lease grants authority to a later
 * stage; every joined lease must have its own committed, exact-scope decision. */
export function summarizeQuestLifecycles(rows: Row[], window: Window) {
  validateWindow(window);
  let rejected = 0, accepted = 0, objectiveComplete = 0, rewards = 0, retained = 0, reassessed = 0;
  const valid: Row[] = [], ids = new Set<string>(), duplicates = new Set<string>();
  for (const row of rows.slice(0, LIMIT)) {
    if (ids.has(row.lease_id)) duplicates.add(row.lease_id);
    ids.add(row.lease_id);
    try { valid.push(bound(row, window)); } catch { rejected++; }
  }
  const admissions = new Map<string, Array<{ row: Row; at: number }>>();
  const key = (r: Row) => `${r.soul_id}:${r.character_guid}:${r.boot_id}:${r.actor_generation}:${r.target_id}`;
  const reassessment = (r: Row) => terminalBound(r, window) && integer(Number(r.reassessed_ms)) && Number(r.reassessed_ms) >= Number(r.terminal_observed_ms) &&
    Number(r.reassessed_ms) > 0 && Number(r.reassessed_ms) <= window.toMs;
  for (const row of valid.filter(r => !duplicates.has(r.lease_id))) {
    const a = decode(row.acceptance);
    if (!a && row.acceptance != null) rejected++;
    if (!a) continue;
    if (!integer(a.at) || a.guid !== Number(row.character_guid) || a.at < Number(row.issued_ms) ||
        a.at + 999 >= Number(row.expiry_ms) || a.at > window.toMs) { rejected++; continue; }
    const list = admissions.get(key(row)) ?? [];
    list.push({ row, at: a.at }); admissions.set(key(row), list); accepted++;
  }
  const evidence: Array<{ quest_id: number; acquisition_lease_id: string; reward_lease_id: string;
    reward_event_id: string; retained_quest_and_level_xp: true }> = [];
  for (const row of valid.filter(r => !duplicates.has(r.lease_id))) {
    if (row.state !== "completed" || !row.terminal_id) continue;
    try {
      const w = Reward.parse(decode(row.reward_witness));
      const at = Number(row.terminal_ms);
      if (row.terminal_kind !== "quest.completed" || row.terminal_source !== "worldserver.quest" ||
          row.terminal_source_kind !== "native" || row.terminal_authority !== "observed" || row.terminal_audience !== "self" ||
          row.terminal_boot !== row.boot_id || Number(row.terminal_actor) !== Number(row.soul_id) ||
          Number(row.terminal_generation) !== Number(row.actor_generation) || row.reward_source !== "native_quest_reward" ||
          row.event_lease_id !== row.lease_id || row.event_activity_id !== row.activity_id ||
          Number(row.event_activity_version) !== Number(row.activity_version) || Number(row.event_quest_id) !== Number(row.target_id) ||
          w.lease_id !== row.lease_id || w.quest_id !== Number(row.target_id) || w.character_guid !== Number(row.character_guid) ||
          w.actor_generation !== Number(row.actor_generation) || w.boot_id !== row.boot_id ||
          !integer(at) || at !== w.reward_observed_at_ms || at < Number(row.issued_ms) || at + 999 >= Number(row.expiry_ms) ||
          at > window.toMs || Number(row.terminal_observed_ms) < at || Number(row.terminal_observed_ms) > window.toMs ||
          w.objective_complete_at_ms < Number(row.issued_ms) || w.objective_complete_at_ms > at + 999 ||
          w.objective_complete_at_ms >= Number(row.expiry_ms)) throw Error("quest_reward_mismatch");
      objectiveComplete++; rewards++;
      const storedLevel = Number(row.persisted_level), storedXp = Number(row.persisted_xp);
      // Actual post-reward level/XP watermark and rewarded quest state, not an
      // invented per-quest XP/item/money delta. Saving/absence alone is not reward.
      const kept = Number(row.retained_rewarded) === 1 && row.persisted_level != null && row.persisted_xp != null &&
        integer(storedLevel) && integer(storedXp) && storedLevel <= MAX_LEVEL && storedXp >= 0 && storedXp <= 4294967295 &&
        (storedLevel > w.level || storedLevel === w.level && storedXp >= w.xp);
      if (kept) retained++;
      if (reassessment(row)) reassessed++;
      const acquisition = admissions.get(key(row))?.filter(a => a.at <= w.objective_complete_at_ms &&
        (a.row.lease_id === row.lease_id || reassessment(a.row))).sort((a, b) => b.at - a.at)[0];
      if (acquisition && kept && reassessment(row)) evidence.push({ quest_id: w.quest_id,
        acquisition_lease_id: acquisition.row.lease_id, reward_lease_id: row.lease_id,
        reward_event_id: row.terminal_id, retained_quest_and_level_xp: true });
    } catch { rejected++; }
  }
  const truncated = rows.length > LIMIT;
  const complete = evidence.length > 0 && !truncated && !duplicates.size && !rejected;
  return { status: complete ? "native_lifecycle_observed" : "native_lifecycle_incomplete",
    native_acquisitions: accepted, native_objective_completions: objectiveComplete, native_rewards: rewards,
    retained_reward_progression: retained, reward_reassessments: reassessed,
    joined_reassessed_lifecycles: evidence.length, rejected_witnesses: rejected,
    duplicate_leases: duplicates.size, truncated, lifecycle_certified: complete, evidence: evidence.slice(0, 20),
    retained_progression_scope: "rewarded quest plus native post-reward level/XP watermark; no attributed XP/item/money delta",
    missing_witnesses: complete ? [] : ["joined_native_acquisition_objective_reward_retention_and_own_reassessment"] };
}

export function questLifecycleSql(schemas: CoreDatabaseSchemas = coreSchemas()): string {
  return `SELECT l.*,UNIX_TIMESTAMP(l.issued_at)*1000 issued_ms,
  UNIX_TIMESTAMP(l.expires_at)*1000 expiry_ms,d.result_json consent_json,d.model consent_model,
  UNIX_TIMESTAMP(d.committed_at)*1000 consent_ms,p.scope_json plan_scope,p.parent_decision_id parent_id,
  t.event_id trigger_id,t.occurred_at_ms trigger_ms,t.source_boot_id trigger_boot,t.actor_soul_id trigger_actor,
  t.actor_generation trigger_generation,t.source_identity trigger_source,t.source_kind trigger_kind,t.authority trigger_authority,
  e.event_id terminal_id,e.event_kind terminal_kind,e.source_kind terminal_source_kind,e.source_identity terminal_source,
  e.source_boot_id terminal_boot,e.actor_soul_id terminal_actor,e.actor_generation terminal_generation,
  e.authority terminal_authority,e.audience terminal_audience,e.occurred_at_ms terminal_ms,e.observed_at_ms terminal_observed_ms,
  JSON_EXTRACT(e.payload_json,'$.native_quest_witness') reward_witness,
  JSON_UNQUOTE(JSON_EXTRACT(e.payload_json,'$.evidence_source')) reward_source,
  JSON_UNQUOTE(JSON_EXTRACT(e.payload_json,'$.execution_lease_id')) event_lease_id,
  JSON_UNQUOTE(JSON_EXTRACT(e.payload_json,'$.activity_id')) event_activity_id,
  JSON_EXTRACT(e.payload_json,'$.activity_version') event_activity_version,
  JSON_EXTRACT(e.payload_json,'$.quest_id') event_quest_id,
  (SELECT JSON_OBJECT('at',a.occurred_at_ms,'guid',JSON_EXTRACT(a.payload_json,'$.character_guid'))
    FROM soul_life_event a WHERE a.source_kind='native' AND a.source_identity='worldserver.quest'
      AND a.source_boot_id=l.boot_id AND a.actor_soul_id=l.soul_id AND a.actor_generation=l.actor_generation
      AND a.authority='observed' AND a.audience='self' AND a.event_kind='quest.accepted'
      AND JSON_UNQUOTE(JSON_EXTRACT(a.payload_json,'$.execution_lease_id'))=l.lease_id
      AND JSON_UNQUOTE(JSON_EXTRACT(a.payload_json,'$.activity_id'))=l.activity_id
      AND JSON_EXTRACT(a.payload_json,'$.activity_version')=l.activity_version
      AND JSON_EXTRACT(a.payload_json,'$.quest_id')=l.target_id
      AND a.occurred_at_ms>=UNIX_TIMESTAMP(l.issued_at)*1000 AND a.occurred_at_ms<UNIX_TIMESTAMP(l.expires_at)*1000
      AND a.observed_at_ms>=a.occurred_at_ms AND a.observed_at_ms<=?
    ORDER BY a.occurred_at_ms,a.event_id LIMIT 1) acceptance,
  (SELECT MAX(UNIX_TIMESTAMP(r.committed_at)*1000) FROM soul_life_decision r
    WHERE r.trigger_event_id=e.event_id AND r.soul_id=l.soul_id AND r.state='committed' AND r.model='gpt-5.6-luna'
      AND UNIX_TIMESTAMP(r.committed_at)*1000>=e.observed_at_ms
      AND JSON_CONTAINS(JSON_EXTRACT(r.result_json,'$.evidence'),JSON_QUOTE(e.event_id))) reassessed_ms,
  EXISTS(SELECT 1 FROM ${schemas.characters}.character_queststatus_rewarded q
    WHERE q.guid=l.character_guid AND q.quest=l.target_id) retained_rewarded,
  c.level persisted_level,c.xp persisted_xp
  FROM soul_activity_execution_lease l JOIN soul_life_decision d ON d.decision_id=l.decision_id
    AND d.soul_id=l.soul_id AND d.state='committed'
  JOIN soul_activity_plan p ON p.activity_id=l.activity_id AND p.version=l.activity_version AND p.soul_id=l.soul_id
  JOIN soul_life_event t ON t.event_id=d.trigger_event_id
  LEFT JOIN soul_life_event e ON e.event_id=l.terminal_event_id
  LEFT JOIN ${schemas.characters}.characters c ON c.guid=l.character_guid
  WHERE l.adapter='quest' AND l.boot_id=? AND l.soul_id IN (?)
    AND l.issued_at>=FROM_UNIXTIME(?/1000) AND l.issued_at<=FROM_UNIXTIME(?/1000)
    AND (l.state='completed' OR EXISTS(SELECT 1 FROM soul_life_event a WHERE a.source_kind='native'
      AND a.source_identity='worldserver.quest' AND a.source_boot_id=l.boot_id AND a.actor_soul_id=l.soul_id
      AND a.actor_generation=l.actor_generation AND a.authority='observed' AND a.audience='self'
      AND a.event_kind='quest.accepted' AND JSON_UNQUOTE(JSON_EXTRACT(a.payload_json,'$.execution_lease_id'))=l.lease_id))
  ORDER BY l.issued_at,l.lease_id LIMIT 1001`;
}
export const QUEST_LIFECYCLE_SQL = questLifecycleSql();

export async function inspectQuestLifecycles(db: Pick<Pool, "query">, window: Window) {
  validateWindow(window);
  const [rows] = await db.query<RowDataPacket[]>(questLifecycleSql(),
    [window.toMs, window.bootId, window.cohort, window.fromMs, window.toMs]);
  return summarizeQuestLifecycles(rows, window);
}
