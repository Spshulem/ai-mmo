// Decision assertions of lua/tests/native_time_test.lua for the Forever path:
// the engine sends every completed bucket in `native.time`; the sidecar records
// each immutable row once, retries only receipts, and logs aggregates only.

import { afterEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { createAdapterRuntime } from "./controllers/index.ts";
import { setNativeTimeIngest } from "./controllers/native-time.ts";
import { featureRoutes } from "./feature-routes.ts";

const BOOT = "6f1c2a4e-8d3b-4c5a-9e7f-0a1b2c3d4e5f";
const original = { ...featureRoutes };
afterEach(() => { Object.assign(featureRoutes, original); setNativeTimeIngest(null); });

function setup() {
  const route = new Hono();
  route.post("/lookup", (c) => c.json({ soul_id: 9 }));
  featureRoutes.playerbot = route;
  const posts: Record<string, unknown>[] = [];
  let reply: () => Promise<{ recorded?: boolean }> = async () => ({ recorded: true });
  setNativeTimeIngest(async (row) => { posts.push(row); return reply(); });
  let now = 1_000_000;
  const runtime = createAdapterRuntime({ clock: () => now });
  const ref = { guid: 1, name: "Kaelen", is_bot: true, generation: 4, team: 0 };
  // The boot comes from adapter.hello; set it without the config controller's database lookup.
  const send = async (rows: Record<string, unknown>[]) => {
    await runtime.dispatch("forever", [{ kind: "native.time", player: ref, rows }], ["native_time", "v2"]);
    await runtime.settle();
  };
  return { runtime, posts, send, setReply(r: typeof reply) { reply = r; }, advance(ms: number) { now += ms; } };
}

async function hello(runtime: ReturnType<typeof createAdapterRuntime>) {
  await runtime.dispatch("forever", [{ kind: "adapter.hello", adapter_version: 1, protocol: 2, boot_id: BOOT }], ["native_time"]);
}

const row = (start: number, boot = BOOT) => ({ format: "native-update-intervals-v5", boot_id: boot, native_generation: 3, character_guid: 1, start_ms: start });

describe("native time receipts", () => {
  test("one immutable receipt per bucket; only failed receipts retry", async () => {
    const t = setup();
    await hello(t.runtime);
    await t.send([row(120000)]);
    expect(t.posts.length).toBe(1);
    expect(t.posts[0]!.soul_id).toBe(9);
    expect(t.posts[0]!.actor_generation).toBe(4);
    await t.send([row(120000)]);
    expect(t.posts.length).toBe(1);
    t.setReply(async () => ({ recorded: false }));
    await t.send([row(120000), row(180000)]);
    expect(t.posts.length).toBe(2);
    t.setReply(async () => ({ recorded: true }));
    await t.send([row(120000), row(180000)]);
    expect(t.posts.length).toBe(3);
    expect(t.posts[2]!.start_ms).toBe(180000);
  });

  test("rows from another boot or before any boot are never posted", async () => {
    const t = setup();
    await t.send([row(120000)]);
    expect(t.posts.length).toBe(0);
    await hello(t.runtime);
    await t.send([row(120000, "7a2d3b5f-9e4c-4d6b-8f80-1b2c3d4e5f60")]);
    expect(t.posts.length).toBe(0);
  });

  test("aggregate diagnostics once a minute, without identities or payloads", async () => {
    const t = setup();
    const logs: string[] = [];
    const log = console.log;
    console.log = (line: string) => { logs.push(String(line)); };
    try {
      await hello(t.runtime);
      await t.send([]);
      await t.send([row(60000, "7a2d3b5f-9e4c-4d6b-8f80-1b2c3d4e5f60")]);
      t.advance(60_000);
      await t.send([]);
    } finally {
      console.log = log;
    }
    const lines = logs.filter((l) => l.includes("native_time"));
    expect(lines.length).toBe(2);
    expect(lines[1]).toContain("empty_reads=2");
    expect(lines[1]).toContain("boot_mismatches=1");
    expect(lines[1]).not.toContain("character_guid");
    expect(lines[1]).not.toContain("Kaelen");
  });
});
