import { expect, test } from "bun:test";
import type { Pool } from "mysql2/promise";
import { createSoulObserveRoute } from "./routes/soul-observe.ts";
const base = { player_guid: 42, player_name: "Testplayer", map: 0, x: 0, y: 0, event_kind: "quest", observation: "finished a quest" };
test("legacy and stale observations do not query or write guessed witnesses", async () => {
  const route = createSoulObserveRoute(() => { throw new Error("must not touch database"); }, () => 100_000);
  for (const witnesses of [undefined, { captured_at_ms: 0, instance: 1, phase: 1, character_guids: [7], creature_guids: [] }]) {
    const response = await route.request("/", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...base, witnesses }) });
    expect(response.status).toBe(200);
    expect((await response.json() as { observers_notified: number }).observers_notified).toBe(0);
  }
});
test("only explicitly witnessed mapped actors receive memories", async () => {
  const memories: unknown[][] = [];
  const db = { execute: async (sql: string, args: unknown[]) => {
    if (sql.startsWith("SELECT")) { expect(args).toEqual([7]); return [[{ id: 3 }], []]; }
    if (sql.startsWith("INSERT INTO memory")) memories.push(args);
    return [{ affectedRows: 1 }, []];
  } } as unknown as Pool;
  const route = createSoulObserveRoute(() => db, () => 100_000);
  const response = await route.request("/", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({
    ...base, witnesses: { captured_at_ms: 100_000, instance: 5, phase: 1, character_guids: [7, 7], creature_guids: [] },
  }) });
  expect((await response.json() as { observers_notified: number }).observers_notified).toBe(1);
  expect(memories).toHaveLength(1);
  expect(memories[0]?.[1]).toBe(3);
});
