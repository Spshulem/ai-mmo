import { z } from "zod";
import type { Pool, RowDataPacket } from "mysql2/promise";
import { lifeDigest, SoulLifeDecisionSchema, SoulLifeEventSchema, validateDecisionCapabilities } from "./continuous-life.ts";
import { gatheringOpportunity, GatheringReceiptSchema } from "./gathering.ts";
import { fixedCohortSize } from "../jev.ts";

const LIMIT = 1000;
type Row = Record<string, any>;
type Window = { fromMs: number; toMs: number; bootId: string; cohort: number[] };
const decode = (v: unknown): any => { try { return typeof v === "string" ? JSON.parse(v) : v; } catch { return null; } };
const integer = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v);
const soloModels = new Set(["gpt-5.6-luna", "gpt-6-luna:decisions", "jev-1.13.0"]);

function validateWindow(w: Window) {
  if (!integer(w.fromMs) || !integer(w.toMs) || w.fromMs < 0 || w.fromMs >= w.toMs || w.toMs - w.fromMs > 86400000 ||
      !z.string().uuid().safeParse(w.bootId).success || w.cohort.length !== fixedCohortSize() || new Set(w.cohort).size !== fixedCohortSize() ||
      w.cohort.some(id => !integer(id) || id <= 0)) throw Error("invalid_gathering_window");
}

/** Historical custody at the native terminal, not current stock or auction authority. */
export function summarizeGatheringLifecycles(rows: Row[], window: Window) {
  validateWindow(window);
  const seen = new Set<string>(), duplicates = new Set<string>(), terminalIds = new Set<string>(), acquisitions = new Set<string>();
  for (const row of rows.slice(0, LIMIT)) { if (seen.has(row.lease_id)) duplicates.add(row.lease_id); seen.add(row.lease_id); }
  let committed = 0, harvested = 0, inventory = 0, reassessed = 0, units = 0, rejected = 0, reusedReceipts = 0;
  const evidence: Array<{ lease_id: string; terminal_event_id: string; reassessment_decision_id: string;
    resource_spawn_id: number; acquired_units: number; native_inventory_custody: true }> = [];
  for (const row of rows.slice(0, LIMIT)) {
    if (duplicates.has(row.lease_id)) continue;
    try {
      const d = SoulLifeDecisionSchema.parse(decode(row.consent_json));
      const trigger = SoulLifeEventSchema.parse(decode(row.trigger_event));
      const issued = Number(row.issued_ms), expiry = Number(row.expiry_ms), consent = Number(row.consent_ms);
      const planExpiry = Number(row.plan_expiry_ms);
      if (![row.soul_id,row.character_guid,row.target_id,row.activity_version].every(v => v != null && integer(Number(v)) && Number(v)>0) ||
          row.actor_generation == null || !integer(Number(row.actor_generation)) || Number(row.actor_generation)<0 ||
          !z.string().uuid().safeParse(row.lease_id).success || ![issued,expiry,consent,planExpiry].every(integer) ||
          issued < window.fromMs || issued > window.toMs || expiry <= issued || expiry-issued > 120000 || expiry > planExpiry ||
          row.boot_id !== window.bootId || !window.cohort.includes(Number(row.soul_id)) || row.adapter !== "gather" ||
          Number(row.mapped_guid) !== Number(row.character_guid) || row.consent_state !== "committed" || !soloModels.has(row.consent_model) ||
          row.parent_id !== row.decision_id || d.decision_id !== row.decision_id || d.disposition !== "commit" ||
          d.activity === null || d.activity.activity_id !== row.activity_id || d.activity.adapter !== "gather" ||
          lifeDigest(d.activity.scope) !== lifeDigest(decode(row.plan_scope)) || d.activity.scope.target_ids[0] !== Number(row.target_id) ||
          !d.evidence.includes(trigger.event_id) || trigger.source.boot_id !== row.boot_id || trigger.source.kind !== "native" ||
          trigger.source.identity !== "worldserver.quest" || trigger.authority !== "observed" || trigger.audience !== "self" ||
          trigger.soul_id !== Number(row.soul_id) || trigger.actor_soul_id !== trigger.soul_id ||
          trigger.actor_generation !== Number(row.actor_generation) || trigger.kind !== "quest.snapshot" ||
          consent < trigger.observed_at_ms || consent > issued || issued-trigger.occurred_at_ms > 300000)
        throw Error("gathering_scope_mismatch");
      validateDecisionCapabilities(d, trigger);
      const node = gatheringOpportunity(trigger, Number(row.target_id));
      if (!node) throw Error("gathering_origin_missing");
      committed++;
      if (row.state !== "completed" || !row.terminal_event) continue;
      const terminal = SoulLifeEventSchema.parse(decode(row.terminal_event)), payload = terminal.payload;
      const receipt = GatheringReceiptSchema.parse(payload.gathering_receipt);
      if (terminal.event_id !== row.terminal_id || terminal.source.kind !== "native" ||
          terminal.source.identity !== "worldserver.quest" || terminal.source.boot_id !== row.boot_id ||
          terminal.authority !== "observed" || terminal.audience !== "self" || terminal.kind !== "gathering.completed" ||
          terminal.soul_id !== Number(row.soul_id) || terminal.actor_soul_id !== terminal.soul_id ||
          terminal.actor_generation !== Number(row.actor_generation) || terminal.occurred_at_ms+999 < issued ||
          terminal.observed_at_ms > window.toMs || payload.execution_lease_id !== row.lease_id ||
          payload.activity_id !== row.activity_id || payload.activity_version !== Number(row.activity_version) ||
          payload.resource_spawn_id !== Number(row.target_id) || payload.native_admission_status !== "admitted" ||
          payload.evidence_source !== "native_resource_inventory_acquisition" || receipt.phase !== "completed" ||
          receipt.reason !== "native_resource_inventory_acquisition" || receipt.lease_id !== row.lease_id ||
          receipt.expires_at_ms !== expiry || receipt.spawn_id !== node.spawn_id || receipt.node_guid !== node.node_guid ||
          receipt.entry !== node.entry || receipt.map_id !== node.map_id || receipt.actor_phase_mask !== node.actor_phase_mask ||
          receipt.native_generation !== node.native_generation) throw Error("gathering_terminal_mismatch");
      const itemGuids = new Set<string>();
      const keys = receipt.acquired.map(item => {
        if (!integer(item.item_id) || !integer(item.quantity) || item.item_id > 0xffffffff || item.quantity > 0xffffffff ||
            !item.in_inventory || !integer(item.acquired_at_ms) || item.acquired_at_ms < issued || item.acquired_at_ms >= expiry ||
            item.acquired_at_ms > terminal.occurred_at_ms+999 || item.acquired_at_ms > terminal.observed_at_ms+999 ||
            item.acquired_at_ms > window.toMs ||
            itemGuids.has(item.item_guid)) throw Error("gathering_inventory_not_attributed");
        itemGuids.add(item.item_guid);
        return `${row.boot_id}:${row.character_guid}:${item.item_guid}:${item.item_id}:${item.quantity}:${item.acquired_at_ms}`;
      });
      if (terminalIds.has(terminal.event_id) || keys.some(key => acquisitions.has(key))) { reusedReceipts++; continue; }
      terminalIds.add(terminal.event_id); keys.forEach(key => acquisitions.add(key));
      harvested++; inventory++;
      const acquiredUnits = receipt.acquired.reduce((sum,item) => sum+item.quantity,0); units += acquiredUnits;
      const r = decode(row.reassessment);
      if (!r) continue;
      const reconsideration = SoulLifeDecisionSchema.parse(decode(r.result));
      if (r.soul_id !== Number(row.soul_id) || r.model !== "gpt-5.6-luna" || r.state !== "committed" ||
          r.trigger_event_id !== terminal.event_id || r.decision_id !== reconsideration.decision_id ||
          r.decision_id === row.decision_id || !reconsideration.evidence.includes(terminal.event_id) ||
          !integer(r.committed_ms) || r.committed_ms < terminal.observed_at_ms || r.committed_ms > window.toMs)
        throw Error("gathering_reassessment_mismatch");
      reassessed++;
      evidence.push({ lease_id: row.lease_id, terminal_event_id: terminal.event_id, reassessment_decision_id: r.decision_id,
        resource_spawn_id: node.spawn_id, acquired_units: acquiredUnits, native_inventory_custody: true });
    } catch { rejected++; }
  }
  const truncated = rows.length > LIMIT;
  const complete = evidence.length > 0 && !truncated && !duplicates.size && !rejected && !reusedReceipts;
  return { status: complete ? "native_lifecycle_observed" : "native_lifecycle_incomplete",
    committed_scoped_leases: committed, native_harvest_terminals: harvested, native_inventory_acquisitions: inventory,
    acquired_item_units: units, own_luna_reassessments: reassessed, joined_reassessed_lifecycles: evidence.length,
    rejected_witnesses: rejected, duplicate_leases: duplicates.size, reused_native_receipts: reusedReceipts,
    truncated, lifecycle_certified: complete, evidence: evidence.slice(0,20),
    custody_scope: "owned native resource inventory at the terminal; not current stock, farming combat, auction sale or new permission",
    missing_witnesses: complete ? [] : ["joined_native_harvest_inventory_and_own_reassessment"] };
}

const eventJson = (alias: "t" | "e") => `JSON_OBJECT('event_id',${alias}.event_id,'soul_id',l.soul_id,
  'source',JSON_OBJECT('kind',${alias}.source_kind,'identity',${alias}.source_identity,'boot_id',${alias}.source_boot_id),
  'dedupe_key',${alias}.dedupe_key,'kind',${alias}.event_kind,'actor_soul_id',${alias}.actor_soul_id,
  'actor_generation',${alias}.actor_generation,'occurred_at_ms',${alias}.occurred_at_ms,'observed_at_ms',${alias}.observed_at_ms,
  'audience',${alias}.audience,'authority',${alias}.authority,'payload_version',${alias}.payload_version,'payload',${alias}.payload_json)`;

export const GATHERING_LIFECYCLE_SQL = `SELECT l.*,UNIX_TIMESTAMP(l.issued_at)*1000 issued_ms,
  UNIX_TIMESTAMP(l.expires_at)*1000 expiry_ms,d.result_json consent_json,d.state consent_state,d.model consent_model,
  UNIX_TIMESTAMP(d.committed_at)*1000 consent_ms,p.scope_json plan_scope,p.parent_decision_id parent_id,
  UNIX_TIMESTAMP(p.expires_at)*1000 plan_expiry_ms,b.character_guid mapped_guid,
  ${eventJson("t")} trigger_event,e.event_id terminal_id,
  CASE WHEN e.event_id IS NOT NULL THEN ${eventJson("e")} ELSE NULL END terminal_event,
  (SELECT JSON_OBJECT('decision_id',r.decision_id,'soul_id',r.soul_id,'model',r.model,'state',r.state,
    'trigger_event_id',r.trigger_event_id,'committed_ms',UNIX_TIMESTAMP(r.committed_at)*1000,'result',r.result_json)
    FROM soul_life_decision r WHERE r.trigger_event_id=e.event_id AND r.soul_id=l.soul_id
      AND r.state='committed' AND r.model='gpt-5.6-luna'
      AND UNIX_TIMESTAMP(r.committed_at)*1000>=e.observed_at_ms AND UNIX_TIMESTAMP(r.committed_at)*1000<=?
      AND JSON_CONTAINS(JSON_EXTRACT(r.result_json,'$.evidence'),JSON_QUOTE(e.event_id))
    ORDER BY r.committed_at DESC,r.decision_id LIMIT 1) reassessment
  FROM soul_activity_execution_lease l JOIN soul_life_decision d ON d.decision_id=l.decision_id
    AND d.soul_id=l.soul_id AND d.state='committed'
  JOIN soul_activity_plan p ON p.activity_id=l.activity_id AND p.version=l.activity_version AND p.soul_id=l.soul_id
  JOIN soul_playerbot b ON b.soul_id=l.soul_id
  JOIN soul_life_event t ON t.event_id=d.trigger_event_id
  LEFT JOIN soul_life_event e ON e.event_id=l.terminal_event_id
  WHERE l.adapter='gather' AND l.boot_id=? AND l.soul_id IN (?)
    AND l.issued_at>=FROM_UNIXTIME(?/1000) AND l.issued_at<=FROM_UNIXTIME(?/1000)
  ORDER BY l.issued_at,l.lease_id LIMIT 1001`;

export async function inspectGatheringLifecycles(db: Pick<Pool,"query">, window: Window) {
  validateWindow(window);
  const [rows] = await db.query<RowDataPacket[]>(GATHERING_LIFECYCLE_SQL,
    [window.toMs,window.bootId,window.cohort,window.fromMs,window.toMs]);
  return summarizeGatheringLifecycles(rows,window);
}
