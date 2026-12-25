import { expect, test } from "bun:test";
import type { PoolConnection } from "mysql2/promise";
import { settleDungeonPreparationTerminal } from "./dungeon-preparation-terminal-store.ts";
import { encodeDungeonPreparation } from "./dungeon-native-transport.ts";
import type { DungeonDispatchCommit } from "./dungeon-consent-store.ts";
import { SoulLifeEventSchema } from "./continuous-life.ts";

function fixture(phase: "preparation_ended" | "expired" = "preparation_ended") {
  // Historical authority is intentional: delivery time is not execution time.
  const issued = 1000, expires = 241000;
  const dispatch: DungeonDispatchCommit = { dispatch_id: crypto.randomUUID(), boot_id: crypto.randomUUID(),
    native_execution_observed: false, run: { run_constraint: `dungeon_run:${crypto.randomUUID()}`,
      execution_available: false, team_id: 0, bindings: [1, 2, 3, 4, 5].map((soul, i) => ({
        lease_id: crypto.randomUUID(), soul_id: soul, activity_id: crypto.randomUUID(), activity_version: 1,
        character_guid: soul + 100, actor_generation: 7, native_generation: 22 + i,
        expires_at_ms: expires, native_role: i === 0 ? "tank" : i === 1 ? "healer" : "damage" })) } };
  const native = encodeDungeonPreparation(dispatch, issued), own = native.members[0]!;
  const at = phase === "expired" ? expires : expires - 1;
  const reason = phase === "expired" ? "preparation_lease_expired" : "formed_group_or_instance_observed";
  const event = SoulLifeEventSchema.parse({ event_id: crypto.randomUUID(), soul_id: own.soul_id,
    source: { kind: "native", identity: "worldserver.quest", boot_id: dispatch.boot_id },
    dedupe_key: crypto.randomUUID(), kind: phase === "expired" ? "dungeon.preparation.failed" : "dungeon.preparation.ended",
    actor_soul_id: own.soul_id, actor_generation: own.actor_generation, occurred_at_ms: at,
    observed_at_ms: expires + 30000, audience: "self", authority: "observed", payload_version: 1,
    payload: { execution_lease_id: own.lease_id, activity_id: own.activity_id, activity_version: 1, dungeon_id: 6, reason,
      dungeon_preparation_receipt: { lease_id: own.lease_id, run_id: native.run_id, dispatch_id: native.dispatch_id,
        boot_id: native.boot_id, character_guid: own.character_guid, native_generation: own.native_generation,
        expires_at_ms: expires, observed_at_ms: at, queued_at_ms: issued + 1, phase, reason,
        evidence_source: "native_dungeon_preparation", gameplay_completion_observed: false } } });
  const row: Record<string, any> = { ...own, adapter: "dungeon", target_id: 6, boot_id: dispatch.boot_id,
    mapped_guid: own.character_guid, state: "expired", terminal_event_id: null,
    // MySQL DECIMAL millisecond expressions are commonly strings.
    issued_ms: String(issued), expiry_ms: String(expires),
    claim_detail: { run_json: JSON.stringify(dispatch.run), native_outcome_observed: false },
    dispatch_detail: { run_json: JSON.stringify(dispatch.run), dispatch_id: native.dispatch_id,
      boot_id: native.boot_id, native_outcome_observed: false } };
  const writes: Array<{ sql: string; args: any[] }> = [];
  const connection = { execute: async (sql: string, args: any[]) => {
    if (sql.includes("SELECT l.*")) return [[row], []];
    writes.push({ sql, args }); return [{ affectedRows: 1 }, []];
  } } as unknown as PoolConnection;
  return { connection, event, row, writes, dispatch };
}

test("delayed preparation and expiry receipts settle original scope after its deadline", async () => {
  for (const phase of ["preparation_ended", "expired"] as const) {
    const f = fixture(phase);
    await settleDungeonPreparationTerminal(f.connection, f.event);
    expect(f.writes).toHaveLength(3);
    expect(f.writes[0]!.args).toEqual(["failed", f.event.event_id, f.row.lease_id]);
    expect(f.writes[1]!.args[0]).toBe(phase === "expired" ? "failed" : "suspended");
    expect(f.writes.every(w => !/INSERT|expires_at\s*=/i.test(w.sql))).toBe(true);
    // Historical reconstruction must not make this expired dispatch executable.
    expect(() => encodeDungeonPreparation(f.dispatch)).toThrow("dungeon_native_transport_unavailable");
  }
});

test("same terminal remains idempotent after expiry; another terminal cannot replace it", async () => {
  const f = fixture(); f.row.terminal_event_id = f.event.event_id; f.row.state = "failed";
  await settleDungeonPreparationTerminal(f.connection, f.event);
  expect(f.writes).toEqual([]);
  await expect(settleDungeonPreparationTerminal(f.connection, { ...f.event, event_id: crypto.randomUUID() }))
    .rejects.toThrow("dungeon_preparation_terminal_conflict");
  expect(f.writes).toEqual([]);
});

test("historical reconstruction rejects invalid original windows and substituted identities", async () => {
  for (const mutate of [
    (f: ReturnType<typeof fixture>) => { f.row.issued_ms = "invalid"; },
    (f: ReturnType<typeof fixture>) => { f.row.issued_ms = "-1"; },
    (f: ReturnType<typeof fixture>) => { f.row.issued_ms = f.row.expiry_ms; },
    (f: ReturnType<typeof fixture>) => { f.row.issued_ms = "241001"; },
    (f: ReturnType<typeof fixture>) => { f.row.expiry_ms = "241001"; },
    (f: ReturnType<typeof fixture>) => { f.row.actor_generation++; },
    (f: ReturnType<typeof fixture>) => { f.row.mapped_guid++; },
    (f: ReturnType<typeof fixture>) => { f.row.dispatch_detail.boot_id = crypto.randomUUID(); },
    (f: ReturnType<typeof fixture>) => { f.row.dispatch_detail.run_json = "{}"; },
    (f: ReturnType<typeof fixture>) => { f.row.activity_id = crypto.randomUUID(); },
  ]) {
    const f = fixture(); mutate(f);
    await expect(settleDungeonPreparationTerminal(f.connection, f.event)).rejects.toThrow();
    expect(f.writes).toEqual([]);
  }
  const f = fixture();
  const r = f.event.payload.dungeon_preparation_receipt as any;
  r.observed_at_ms = r.expires_at_ms; f.event.occurred_at_ms = r.observed_at_ms;
  await expect(settleDungeonPreparationTerminal(f.connection, f.event))
    .rejects.toThrow("dungeon_preparation_terminal_scope_mismatch");
  expect(f.writes).toEqual([]);
});
