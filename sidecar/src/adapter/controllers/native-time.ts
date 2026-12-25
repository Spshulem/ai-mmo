// Native update-interval receipts (F5), the Forever home of
// lua/scripts/13_native_time.lua. The engine samples each cohort bot on its
// PlayerbotV2 tick, keeps up to 16 completed minute buckets per body and sends
// them in `native.time`; this side records each bucket exactly once through the
// same ingestion /soul/life/native-time uses on 3.3.5. Buckets are acknowledged
// only after the store says recorded, so a lost write is retried with the same
// immutable row and never replays activity.

import { soulForBot } from "../bot-souls.ts";
import type { EventOf } from "../protocol.ts";
import type { AdapterContext, Controller } from "../runtime.ts";
import { currentBoot } from "../v2.ts";

export type NativeTimeIngest = (row: Record<string, unknown>) => Promise<{ recorded?: boolean } | null | undefined>;

let ingest: NativeTimeIngest = async (row) => {
  const [{ ingestNativeTime }, { pool }] = await Promise.all([
    import("../../soul-runtime/native-time.ts"),
    import("../../db.ts"),
  ]);
  return ingestNativeTime(pool(), row);
};

/** Tests swap the store; production uses ingestNativeTime. */
export function setNativeTimeIngest(fn: NativeTimeIngest | null): void {
  ingest = fn ?? ingest;
}

interface Ack { key: string; start: number }
interface Counters {
  reads: number; bodies_found: number; unmapped: number; empty_reads: number; native_rows: number;
  boot_mismatches: number; dependency_waits: number; accepted: number; failures: number; nextReport: number;
}

function acks(ctx: AdapterContext): Map<number, Ack> {
  return ctx.state("native-time-acks", () => new Map<number, Ack>());
}
function pending(ctx: AdapterContext): Set<number> {
  return ctx.state("native-time-pending", () => new Set<number>());
}
function counters(ctx: AdapterContext): Counters {
  return ctx.state<Counters>("native-time-counters", () => ({
    reads: 0, bodies_found: 0, unmapped: 0, empty_reads: 0, native_rows: 0, boot_mismatches: 0,
    dependency_waits: 0, accepted: 0, failures: 0, nextReport: 0,
  }));
}

async function record(ctx: AdapterContext, event: EventOf<"native.time">): Promise<void> {
  const guid = event.player.guid;
  const c = counters(ctx);
  c.reads++;
  const boot = currentBoot(ctx);
  if (!boot) { c.dependency_waits++; return; }
  const busy = pending(ctx);
  if (busy.has(guid)) return;
  c.bodies_found++;
  const soul = await soulForBot(ctx, guid);
  if (!soul) { c.unmapped++; return; }
  if (event.rows.length === 0) c.empty_reads++;
  const rows = [...event.rows].sort((a, b) => Number(a.start_ms) - Number(b.start_ms));
  busy.add(guid);
  try {
    for (const row of rows) {
      c.native_rows++;
      if (row.boot_id !== boot) { c.boot_mismatches++; continue; }
      const key = `${String(row.boot_id)}:${String(row.native_generation)}`;
      const ack = acks(ctx).get(guid);
      if (row.character_guid !== guid || typeof row.start_ms !== "number" ||
          (ack && ack.key === key && ack.start >= row.start_ms)) continue;
      let recorded = false;
      try {
        const result = await ingest({ ...row, soul_id: soul, actor_generation: event.player.generation ?? 0 });
        recorded = result?.recorded === true;
      } catch {
        recorded = false;
      }
      if (!recorded) { c.failures++; break; }
      acks(ctx).set(guid, { key, start: row.start_ms });
      c.accepted++;
    }
  } finally {
    busy.delete(guid);
  }
  // Aggregate diagnostics only: never a payload, identity, chat or error text.
  if (ctx.now() >= c.nextReport) {
    c.nextReport = ctx.now() + 60_000;
    console.log(`[ai-mmo] native_time reads=${c.reads} bodies_found=${c.bodies_found} unmapped=${c.unmapped} ` +
      `empty_reads=${c.empty_reads} native_rows=${c.native_rows} boot_mismatches=${c.boot_mismatches} ` +
      `dependency_waits=${c.dependency_waits} accepted=${c.accepted} failures=${c.failures}`);
  }
}

export const nativeTimeController: Controller<"native.time"> = {
  name: "native-time",
  feature: "native_time",
  kinds: ["native.time"],
  handle(ctx, event) {
    ctx.background("native-time", (bg) => record(bg, event));
  },
};
