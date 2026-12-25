// Port of lua/tests/continuous_life_delivery_recovery_test.lua and
// party_departure_delivery_test.lua: the bounded native life-event FIFO.

import { afterEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { createAdapterRuntime } from "./controllers/index.ts";
import { featureRoutes } from "./feature-routes.ts";
import { enqueueLifeEvent, lifeEventStatus, LIFE_QUEUE_MAX } from "./life-events.ts";

const BOOT = "11111111-1111-4111-8111-111111111111";
const original = { ...featureRoutes };
afterEach(() => Object.assign(featureRoutes, original));

function harness(statuses: number[]) {
  let t = 1_000_000;
  const sent: Array<Record<string, any>> = [];
  const route = new Hono();
  route.post("/events", async (c) => {
    sent.push(await c.req.json());
    const status = statuses.length ? statuses.shift()! : 202;
    return c.json({}, status as 202);
  });
  featureRoutes.continuousLife = route;
  const runtime = createAdapterRuntime({ clock: () => t, sleep: async (ms) => { t += ms; } });
  const ctx = (runtime as unknown as { context(core: string, sink: null): never }).context("forever", null);
  return { runtime, ctx, sent, now: () => t, advance: (ms: number) => { t += ms; } };
}

const actor = { guid: 101, generation: 7, boot_id: BOOT };
const quiet = () => {
  const warn = console.warn;
  console.warn = () => {};
  return () => { console.warn = warn; };
};

describe("native life-event delivery", () => {
  test("strict FIFO, exact retries, permanent rejection and bounded exhaustion", async () => {
    const restore = quiet();
    try {
      const h = harness([503, 202, 202, 400]);
      expect(enqueueLifeEvent(h.ctx, actor, 42, "quest.snapshot", "snapshot:1", { eligible_target_ids: [], available_adapters: [] })).toBe(true);
      expect(enqueueLifeEvent(h.ctx, actor, 42, "quest.snapshot", "snapshot:2", { eligible_target_ids: [], available_adapters: [] })).toBe(true);
      expect(enqueueLifeEvent(h.ctx, actor, 42, "quest.snapshot", "snapshot:3", { eligible_target_ids: [], available_adapters: [] })).toBe(true);
      await h.runtime.settle();
      expect(h.sent.map((b) => b.dedupe_key)).toEqual(["snapshot:1", "snapshot:1", "snapshot:2", "snapshot:3"]);
      expect(h.sent[0]).toEqual(h.sent[1]); // a retry is the exact idempotent event
      expect(h.sent[0]).toMatchObject({ soul_id: 42, actor_soul_id: 42, actor_generation: 7, kind: "quest.snapshot",
        source: { kind: "native", identity: "worldserver.quest", boot_id: BOOT }, audience: "self", authority: "observed",
        payload_version: 1 });
      expect(lifeEventStatus(h.ctx)).toMatchObject({ queued: 0, accepted: 2, failed: 2 });

      const ex = harness(Array(20).fill(0).map(() => 503));
      enqueueLifeEvent(ex.ctx, actor, 42, "quest.snapshot", "snapshot:x", {});
      await ex.runtime.settle();
      expect(ex.sent).toHaveLength(10); // retry exhaustion is terminal
      expect(lifeEventStatus(ex.ctx).queued).toBe(0);
    } finally {
      restore();
    }
  });

  test("a native instant needs its own terminal receipt", async () => {
    const h = harness([]);
    const precise = h.now() - 877;
    expect(enqueueLifeEvent(h.ctx, actor, 42, "duel.completed", "duel-invalid",
      { duel_receipt: { ended_at_ms: precise }, peer_duel_receipt: { ended_at_ms: precise - 1 } }, precise)).toBe(false);
    expect(enqueueLifeEvent(h.ctx, actor, 42, "duel.completed", "duel-terminal",
      { duel_receipt: { ended_at_ms: precise }, peer_duel_receipt: { ended_at_ms: precise } }, precise)).toBe(true);
    await h.runtime.settle();
    expect(h.sent[0]).toMatchObject({ occurred_at_ms: precise });
    expect(h.sent[0]!.observed_at_ms).toBeGreaterThanOrEqual(precise);
  });

  test("party departure: only a bound, non-future receipt instant", async () => {
    const h = harness([]);
    const at = h.now() + 123;
    const payload = { party_departure_receipt: { departed_at_ms: at } };
    expect(enqueueLifeEvent(h.ctx, actor, 1, "party.departed", "native:precise", payload, at)).toBe(true);
    await h.runtime.settle();
    expect(h.sent[0]!.occurred_at_ms).toBe(at);
    expect(h.sent[0]!.observed_at_ms).toBeGreaterThanOrEqual(at);
    expect(enqueueLifeEvent(h.ctx, actor, 1, "party.departed", "native:future", { party_departure_receipt: { departed_at_ms: at + 2000 } }, at + 2000)).toBe(false);
    expect(enqueueLifeEvent(h.ctx, actor, 1, "quest.completed", "wrong:adapter", payload, at)).toBe(false);
  });

  test("the queue is bounded and needs a boot", () => {
    const restore = quiet();
    try {
      const h = harness([]);
      expect(enqueueLifeEvent(h.ctx, { guid: 1, generation: 1 }, 1, "quest.snapshot", "no-boot", {})).toBe(false);
      for (let i = 0; i < LIFE_QUEUE_MAX; i++) enqueueLifeEvent(h.ctx, actor, 1, "quest.snapshot", `k${i}`, {});
      expect(enqueueLifeEvent(h.ctx, actor, 1, "quest.snapshot", "overflow", {})).toBe(false);
      expect(enqueueLifeEvent(h.ctx, { ...actor, occurred_at_ms: h.now() + 1000 }, 1, "quest.snapshot", "future", {})).toBe(false);
    } finally {
      restore();
    }
  });
});
