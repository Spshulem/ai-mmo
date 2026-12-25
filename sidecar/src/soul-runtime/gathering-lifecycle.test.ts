import { expect, test } from "bun:test";
import { GATHERING_LIFECYCLE_SQL, inspectGatheringLifecycles, summarizeGatheringLifecycles } from "./gathering-lifecycle.ts";

function fixture() {
  const boot = crypto.randomUUID(), lease = crypto.randomUUID(), activity = crypto.randomUUID();
  const decision = crypto.randomUUID(), trigger = crypto.randomUUID(), terminal = crypto.randomUUID(), reassessment = crypto.randomUUID();
  const node = { node_guid: 9, spawn_id: 15, entry: 1731, map_id: 0, phase_mask: 1, actor_phase_mask: 1,
    native_generation: 7, skill_id: 186, required_skill: 1, skill_value: 75, spell_id: 2575,
    distance_yards: 30, execution_available: true, inventory_capacity_verified: false, evidence_source: "native_gathering_node" };
  const scope = { objective: "Harvest the observed node", target_ids: [15], participant_soul_ids: [],
    item_id: null, quantity: null, max_price_copper: null, constraints: [] };
  const choice = { decision_id: decision, disposition: "commit", motivation: { change: "retain", evidence: [trigger] },
    relationships: [], activity: { activity_id: activity, adapter: "gather", purpose: "Harvest the observed node", scope,
      review_after_ms: 30000, expires_after_ms: 60000 }, speech: null,
    attention: { routine_event_kinds: [], review_after_ms: 30000 }, rationale: "private reasoning not for monitor output", evidence: [trigger] };
  const event = { event_id: trigger, soul_id: 1, source: { kind: "native", identity: "worldserver.quest", boot_id: boot },
    dedupe_key: trigger, kind: "quest.snapshot", actor_soul_id: 1, actor_generation: 2, occurred_at_ms: 1000,
    observed_at_ms: 1100, audience: "self", authority: "observed", payload_version: 1,
    payload: { gathering_observations: [node], available_adapters: ["gather"] } };
  const receipt = { lease_id: lease, phase: "completed", reason: "native_resource_inventory_acquisition", node_guid: 9,
    spawn_id: 15, entry: 1731, map_id: 0, actor_phase_mask: 1, native_generation: 7, expires_at_ms: 62000,
    acquired: [{ item_id: 2770, quantity: 2, item_guid: "80000000000000001", acquired_at_ms: 31050, in_inventory: true }],
    evidence_source: "native_resource_inventory_acquisition" };
  const row: Record<string, any> = { lease_id: lease, activity_id: activity, activity_version: 1, adapter: "gather",
    state: "completed", soul_id: 1, character_guid: 101, mapped_guid: 101, target_id: 15, boot_id: boot, actor_generation: 2,
    issued_ms: 2000, expiry_ms: 62000, consent_ms: 1500, plan_expiry_ms: 63000, decision_id: decision, parent_id: decision,
    plan_scope: scope, consent_state: "committed", consent_model: "gpt-5.6-luna", consent_json: choice, trigger_event: event,
    terminal_id: terminal, terminal_event: { ...event, event_id: terminal, dedupe_key: terminal, kind: "gathering.completed",
      occurred_at_ms: 31000, observed_at_ms: 32000, payload: { execution_lease_id: lease, activity_id: activity, activity_version: 1,
        resource_spawn_id: 15, native_admission_status: "admitted", gathering_receipt: receipt, evidence_source: receipt.evidence_source } },
    reassessment: { decision_id: reassessment, soul_id: 1, model: "gpt-5.6-luna", state: "committed",
      trigger_event_id: terminal, committed_ms: 33000, result: { ...choice, decision_id: reassessment, disposition: "wait",
        activity: null, motivation: { change: "retain", evidence: [terminal] }, evidence: [terminal] } } };
  return { row, window: { fromMs: 0, toMs: 100000, bootId: boot, cohort: Array.from({ length: 100 }, (_, i) => i + 1) } };
}

test("joins original consent and exact native resource inventory with own Luna reassessment", () => {
  const { row, window } = fixture();
  const result = summarizeGatheringLifecycles([row], window);
  expect(result).toMatchObject({ committed_scoped_leases: 1, native_harvest_terminals: 1, native_inventory_acquisitions: 1,
    acquired_item_units: 2, own_luna_reassessments: 1, joined_reassessed_lifecycles: 1, rejected_witnesses: 0,
    duplicate_leases: 0, reused_native_receipts: 0, lifecycle_certified: true, truncated: false });
  expect(result.evidence[0]?.terminal_event_id).toBe(row.terminal_id);
  expect(result.custody_scope).toContain("not current stock, farming combat, auction sale");
  expect(JSON.stringify(result)).not.toContain("private reasoning");
  for (const model of ["gpt-6-luna:decisions", "jev-1.13.0"]) {
    row.consent_model = model;
    expect(summarizeGatheringLifecycles([row], window).lifecycle_certified).toBe(true);
  }
});

test("historical acquisition stays bounded even if its native terminal exports after lease expiry", () => {
  const { row, window } = fixture();
  row.terminal_event.occurred_at_ms = 64000; row.terminal_event.observed_at_ms = 65000; row.reassessment.committed_ms = 66000;
  expect(summarizeGatheringLifecycles([row], window).lifecycle_certified).toBe(true);
  row.terminal_event.payload.gathering_receipt.acquired[0].acquired_at_ms = 62000;
  expect(summarizeGatheringLifecycles([row], window).lifecycle_certified).toBe(false);
});

test("same-second Lua terminal observed_at_ms accepts sub-second native item acquisition", () => {
  const { row, window } = fixture();
  row.terminal_event.occurred_at_ms = 31000; row.terminal_event.observed_at_ms = 31000;
  row.terminal_event.payload.gathering_receipt.acquired[0].acquired_at_ms = 31827;
  expect(summarizeGatheringLifecycles([row], window).lifecycle_certified).toBe(true);
  row.terminal_event.payload.gathering_receipt.acquired[0].acquired_at_ms = 32000;
  expect(summarizeGatheringLifecycles([row], window).lifecycle_certified).toBe(false);
});

test("mismatched consent, scope, body, boot, node and lease cannot certify gathering", () => {
  for (const mutate of [
    (r: any) => r.soul_id = 101, (r: any) => r.character_guid++, (r: any) => r.actor_generation++,
    (r: any) => r.boot_id = crypto.randomUUID(), (r: any) => r.adapter = "quest",
    (r: any) => r.lease_id = "bad", (r: any) => r.parent_id = crypto.randomUUID(),
    (r: any) => r.consent_state = "proposed", (r: any) => r.consent_model = "unknown",
    (r: any) => r.consent_json.disposition = "investigate", (r: any) => r.consent_json.evidence = [crypto.randomUUID()],
    (r: any) => r.plan_scope = { ...r.plan_scope, target_ids: [16] },
    (r: any) => r.consent_json.activity.scope.participant_soul_ids = [2],
    (r: any) => r.consent_json.activity.scope.item_id = 2770, (r: any) => r.consent_json.activity.scope.quantity = 2,
    (r: any) => r.consent_json.activity.scope.max_price_copper = 100,
    (r: any) => r.consent_ms = 2100, (r: any) => r.consent_ms = 1000,
    (r: any) => r.expiry_ms = 122001, (r: any) => r.expiry_ms = 2000, (r: any) => r.plan_expiry_ms = 61000,
    (r: any) => r.issued_ms = 100001, (r: any) => r.trigger_event.actor_soul_id++,
    (r: any) => r.trigger_event.source.kind = "model", (r: any) => r.trigger_event.source.identity = "unknown",
    (r: any) => r.trigger_event.authority = "interpreted", (r: any) => r.trigger_event.kind = "chat.observed",
    (r: any) => r.trigger_event.source.boot_id = crypto.randomUUID(),
    (r: any) => r.trigger_event.payload.gathering_observations[0].execution_available = false,
    (r: any) => r.trigger_event.payload.gathering_observations[0].native_generation++,
    (r: any) => r.trigger_event.payload.gathering_observations[0].spawn_id++,
    (r: any) => r.trigger_event.payload.gathering_observations[0].node_guid++,
    (r: any) => r.trigger_event.payload.gathering_observations[0].map_id++,
    (r: any) => r.trigger_event.payload.gathering_observations[0].actor_phase_mask++,
  ]) { const { row, window } = fixture(); mutate(row);
    expect(summarizeGatheringLifecycles([row], window).lifecycle_certified).toBe(false); }
});

test("casts, loot windows, failed leases, invented inventory and wrong terminals are incomplete", () => {
  for (const mutate of [
    (r: any) => r.state = "failed", (r: any) => r.state = "expired", (r: any) => r.terminal_event = null,
    (r: any) => r.terminal_event.kind = "gathering.failed", (r: any) => r.terminal_id = crypto.randomUUID(),
    (r: any) => r.terminal_event.source.kind = "system", (r: any) => r.terminal_event.source.boot_id = crypto.randomUUID(),
    (r: any) => r.terminal_event.actor_generation++, (r: any) => r.terminal_event.actor_soul_id++,
    (r: any) => r.terminal_event.observed_at_ms = 100001,
    (r: any) => r.terminal_event.payload.execution_lease_id = crypto.randomUUID(),
    (r: any) => r.terminal_event.payload.activity_version++, (r: any) => r.terminal_event.payload.resource_spawn_id++,
    (r: any) => r.terminal_event.payload.native_admission_status = "unobserved",
    (r: any) => r.terminal_event.payload.evidence_source = "inferred",
    ...["casting", "looting", "failed"].map(phase => (r: any) => r.terminal_event.payload.gathering_receipt.phase = phase),
    (r: any) => r.terminal_event.payload.gathering_receipt.expires_at_ms++,
    (r: any) => r.terminal_event.payload.gathering_receipt.acquired = [],
    (r: any) => r.terminal_event.payload.gathering_receipt.acquired[0].in_inventory = false,
    (r: any) => r.terminal_event.payload.gathering_receipt.acquired[0].acquired_at_ms = 1999,
    (r: any) => r.terminal_event.payload.gathering_receipt.acquired[0].acquired_at_ms = 32000,
    (r: any) => r.terminal_event.payload.gathering_receipt.acquired[0].quantity = 0,
    (r: any) => r.terminal_event.payload.gathering_receipt.acquired[0].item_guid = 80000000000000001,
    (r: any) => r.terminal_event.payload.gathering_receipt.acquired.push({ ...r.terminal_event.payload.gathering_receipt.acquired[0] }),
  ]) { const { row, window } = fixture(); mutate(row);
    expect(summarizeGatheringLifecycles([row], window).lifecycle_certified).toBe(false); }
});

test("reassessment must be the original soul's committed generative choice about this terminal", () => {
  for (const mutate of [
    (r: any) => r.reassessment = null, (r: any) => r.reassessment.soul_id++,
    (r: any) => r.reassessment.model = "gpt-6-luna:decisions", (r: any) => r.reassessment.state = "failed",
    (r: any) => r.reassessment.trigger_event_id = crypto.randomUUID(),
    (r: any) => r.reassessment.result.evidence = [crypto.randomUUID()],
    (r: any) => r.reassessment.committed_ms = 31999, (r: any) => r.reassessment.committed_ms = 100001,
    (r: any) => r.reassessment.result = { evidence: [r.terminal_id] },
  ]) { const { row, window } = fixture(); mutate(row);
    expect(summarizeGatheringLifecycles([row], window).lifecycle_certified).toBe(false); }
});

test("empty, duplicate, malformed or truncated evidence is not a lifecycle pass", () => {
  const { row, window } = fixture();
  expect(summarizeGatheringLifecycles([], window)).toMatchObject({ lifecycle_certified: false, committed_scoped_leases: 0 });
  expect(summarizeGatheringLifecycles([row, row], window)).toMatchObject({ lifecycle_certified: false, duplicate_leases: 1 });
  expect(summarizeGatheringLifecycles(Array(1001).fill(row), window)).toMatchObject({ lifecycle_certified: false, truncated: true });
  for (const field of ["consent_json", "plan_scope", "trigger_event", "terminal_event", "reassessment"])
    expect(summarizeGatheringLifecycles([{ ...row, [field]: "broken" }], window).lifecycle_certified).toBe(false);
  // mysql2 may supply JSON strings and decimal timestamp strings; numeric GUIDs remain strings.
  for (const field of ["consent_json", "plan_scope", "trigger_event", "terminal_event", "reassessment"])
    row[field] = JSON.stringify(row[field]);
  for (const field of ["issued_ms", "expiry_ms", "consent_ms", "plan_expiry_ms"]) row[field] = String(row[field]);
  expect(summarizeGatheringLifecycles([row], window).lifecycle_certified).toBe(true);
});

test("acquisition receipts cannot be reused across leases or lose high GUID precision", () => {
  const { row, window } = fixture(), other = fixture().row;
  other.boot_id = window.bootId; other.trigger_event.source.boot_id = window.bootId; other.terminal_event.source.boot_id = window.bootId;
  expect(summarizeGatheringLifecycles([row, other], window)).toMatchObject({ reused_native_receipts: 1, lifecycle_certified: false });
  other.terminal_event.payload.gathering_receipt.acquired[0].item_guid = "80000000000000002";
  expect(summarizeGatheringLifecycles([row, other], window)).toMatchObject({ joined_reassessed_lifecycles: 2, lifecycle_certified: true });
});

test("real query is bounded read-only, parameterized and refuses invalid scopes before querying", async () => {
  const { row, window } = fixture(); let values: unknown;
  const db = { query: async (sql: string, params: unknown) => { expect(sql).toBe(GATHERING_LIFECYCLE_SQL); values = params; return [[row], []]; } };
  expect((await inspectGatheringLifecycles(db as never, window)).lifecycle_certified).toBe(true);
  expect(values).toEqual([window.toMs, window.bootId, window.cohort, window.fromMs, window.toMs]);
  for (const required of ["LIMIT 1001", "d.soul_id=l.soul_id", "p.version=l.activity_version", "l.boot_id=?",
    "b.soul_id=l.soul_id", "r.soul_id=l.soul_id", "r.model='gpt-5.6-luna'", "JSON_CONTAINS", "e.event_id=l.terminal_event_id"])
    expect(GATHERING_LIFECYCLE_SQL).toContain(required);
  expect(GATHERING_LIFECYCLE_SQL).not.toMatch(/\b(INSERT|UPDATE|DELETE|CALL)\b/);
  for (const change of [{ cohort: [] }, { cohort: Array(100).fill(1) }, { bootId: "bad" }, { fromMs: -1 }, { toMs: 86400001 }]) {
    let called = false;
    await expect(inspectGatheringLifecycles({ query: async () => { called = true; return [[], []]; } } as never,
      { ...window, ...change })).rejects.toThrow("invalid_gathering_window");
    expect(called).toBe(false);
  }
});
