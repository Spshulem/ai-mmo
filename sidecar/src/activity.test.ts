import { describe, expect, test } from "bun:test";
import { drainSoulActivity, purgeSoulActivity, recordSoulActivity } from "./activity.ts";

describe("soul activity recorder", () => {
  test("stores bounded metadata without player identifiers", async () => {
    const calls: unknown[][] = [];
    const db = { execute: async (...args: unknown[]) => { calls.push(args); return [[], []]; } };
    const id = await recordSoulActivity(db as never, {
      eventType: "conversation.soul_reply",
      source: "conversation",
      soulId: 7,
      playerPresent: true,
      summary: ` answer\n${"x".repeat(700)}`,
      detail: { model: "test", tokens_out: 12 },
    });
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(calls).toHaveLength(1);
    const params = calls[0][1] as unknown[];
    expect(params).toHaveLength(8);
    expect(String(params[6]).length).toBeLessThanOrEqual(500);
    expect(JSON.stringify(params)).not.toContain("player_guid");
  });

  test("fails open when the ledger is unavailable", async () => {
    const db = { execute: async () => { throw new Error("missing table"); } };
    expect(await recordSoulActivity(db as never, {
      eventType: "world.observed",
      source: "observation",
      summary: "event",
    })).toBeNull();
  });

  test("purges only a bounded retention batch", async () => {
    const calls: unknown[][] = [];
    const db = { execute: async (...args: unknown[]) => { calls.push(args); return [{ affectedRows: 17 }, []]; } };
    expect(await purgeSoulActivity(db as never, 900, 999_999)).toBe(17);
    expect(calls[0][1]).toEqual([-365, 50_000]);
    expect(String(calls[0][0])).toContain("TIMESTAMPADD(DAY, ?, NOW())");
    expect(String(calls[0][0])).not.toContain("INTERVAL ?");
    expect(String(calls[0][0])).toContain("ORDER BY occurred_at LIMIT ?");
  });

  test("drains every expired batch before returning", async () => {
    const affectedRows = [5_000, 5_000, 23];
    let calls = 0;
    const db = { execute: async () => [{ affectedRows: affectedRows[calls++] }, []] };
    expect(await drainSoulActivity(db as never)).toBe(10_023);
    expect(calls).toBe(3);
  });
});
