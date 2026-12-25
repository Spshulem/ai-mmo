import "../test-env.ts";
import { expect, test } from "bun:test";
import { gatheringOpportunity, GatheringObservationSchema, GatheringReceiptSchema, sameGatheringNode, validateGatheringTerminal } from "./gathering.ts";
import { validateDecisionCapabilities, type SoulLifeDecision, type SoulLifeEvent } from "./continuous-life.ts";

export const node = { node_guid: 9, spawn_id: 15, entry: 1731, map_id: 0, phase_mask: 1, actor_phase_mask: 1,
  native_generation: 7, skill_id: 186 as const, required_skill: 1, skill_value: 75, spell_id: 2575 as const,
  distance_yards: 30, execution_available: true, inventory_capacity_verified: false as const, evidence_source: "native_gathering_node" as const };
const event = { soul_id: 1, actor_soul_id: 1, actor_generation: 2, kind: "quest.snapshot", authority: "observed",
  source: { kind: "native", identity: "worldserver.quest", boot_id: "boot" },
  payload: { gathering_observations: [node], available_adapters: ["gather"] } } as unknown as SoulLifeEvent;
const decision = { activity: { adapter: "gather", scope: { target_ids: [15], participant_soul_ids: [],
  item_id: null, quantity: null, max_price_copper: null } } } as unknown as SoulLifeDecision;
const lease = "00000000-0000-4000-8000-000000000001";
const receipt = { lease_id: lease, phase: "completed", reason: "native_resource_inventory_acquisition",
  node_guid: 9, spawn_id: 15, entry: 1731, map_id: 0, actor_phase_mask: 1, native_generation: 7, expires_at_ms: 10000,
  acquired: [{ item_id: 2770, quantity: 2, item_guid: "80000000000000001", acquired_at_ms: 5000, in_inventory: true }],
  evidence_source: "native_resource_inventory_acquisition" };
test("gathering offers only exact authenticated native skill-capable nodes", () => {
  expect(GatheringObservationSchema.parse(node)).toEqual(node);
  // The gathering spell is the body's own (Forever derives it from its spell data); it must still be a real spell id.
  expect(GatheringObservationSchema.safeParse({ ...node, spell_id: 2576 }).success).toBe(true);
  expect(GatheringObservationSchema.safeParse({ ...node, spell_id: 0 }).success).toBe(false);
  expect(GatheringObservationSchema.safeParse({ ...node, spell_id: 2575.5 }).success).toBe(false);
  expect(GatheringObservationSchema.safeParse({ ...node, skill_id: 393 }).success).toBe(false);
  expect(GatheringObservationSchema.safeParse({ ...node, skill_value: 0 }).success).toBe(false);
  expect(GatheringObservationSchema.safeParse({ ...node, distance_yards: 81 }).success).toBe(false);
  expect(gatheringOpportunity(event, 15)).toEqual(node);
  expect(gatheringOpportunity(event, 9)).toBeNull(); // Runtime GUID is not the approved spawn target.
  expect(gatheringOpportunity({ ...event, source: { ...event.source, kind: "model" } }, 15)).toBeNull();
  expect(gatheringOpportunity({ ...event, payload: { gathering_observations: [{ ...node, execution_available: false }] } }, 15)).toBeNull();
});
test("finite gathering scope cannot broaden to peers, items, prices or other nodes", () => {
  expect(() => validateDecisionCapabilities(decision, event)).not.toThrow();
  for (const scope of [{ target_ids: [16] }, { target_ids: [15, 16] }, { participant_soul_ids: [2] },
    { quantity: 100 }, { item_id: 2770 }, { max_price_copper: 0 }]) {
    expect(() => validateDecisionCapabilities({ ...decision, activity: { ...decision.activity!,
      scope: { ...decision.activity!.scope, ...scope } } }, event)).toThrow("gathering_requires_exact_native_resource");
  }
});
test("claims revalidate native body, resource identity and executor availability", () => {
  expect(sameGatheringNode(node, { ...node, distance_yards: 3, skill_value: 80 })).toBe(true);
  for (const change of [{ native_generation: 8 }, { actor_phase_mask: 2 }, { phase_mask: 2 }, { map_id: 1 },
    { spawn_id: 16 }, { entry: 1732 }, { node_guid: 10 }, { execution_available: false }])
    expect(sameGatheringNode(node, { ...node, ...change })).toBe(false);
});
test("terminal completion needs actual native acquisition, not a cast or loot window", () => {
  const terminal = { ...event, kind: "gathering.completed", payload: { execution_lease_id: lease, resource_spawn_id: 15, gathering_receipt: receipt } };
  expect(validateGatheringTerminal(terminal)!.acquired[0].quantity).toBe(2);
  expect(GatheringReceiptSchema.safeParse({ ...receipt, acquired: [] }).success).toBe(false);
  for (const change of [{ phase: "casting" }, { lease_id: crypto.randomUUID() }, { spawn_id: 16 }])
    expect(() => validateGatheringTerminal({ ...terminal, payload: { ...terminal.payload, gathering_receipt: { ...receipt, ...change } } })).toThrow();
  expect(validateGatheringTerminal({ ...terminal, kind: "gathering.failed", payload: { native_admission_status: "unobserved" } })).toBeNull();
  expect(() => validateGatheringTerminal({ ...terminal, payload: { native_admission_status: "unobserved" } })).toThrow();
});
