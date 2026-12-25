import "../test-env.ts";
import { expect, test } from "bun:test";
import { readDecisionLifeContext } from "./decision-life-context.ts";

test("dialogue self-state includes current motivation and bounded execution evidence", async () => {
  const queries: string[] = [];
  const db = { execute: async (sql: string, args: unknown[]) => {
    queries.push(sql); expect(args).toEqual([7]);
    if (sql.includes("FROM soul_life_state")) return [[{
      motivation: '{"summary":"Help friends finish quests"}', activity_id: "active",
      current_purpose: "Collect supplies", current_scope: '{"target_ids":[45]}',
      activity_state: "active", expires_at_ms: 123456,
    }], []];
    return [[], []];
  } } as never;
  expect(await readDecisionLifeContext(db, 7)).toMatchObject({
    persistent_motivation: { summary: "Help friends finish quests" },
    current_activity: { purpose: "Collect supplies", scope: { target_ids: [45] }, state: "active", expires_at_ms: 123456 },
    execution_experience: { source: "persisted_execution_leases_and_native_receipts", attempts: [] },
  });
  expect(queries[0]).toContain("a.state IN ('approved','active') AND a.expires_at>NOW(3)");
  expect(queries.every(sql => !sql.includes("FROM memory"))).toBe(true);
});

test("missing self-state stays unknown and a retired activity is not presented as current work", async () => {
  let calls = 0;
  expect(await readDecisionLifeContext({ execute: async () => { calls++; return [[], []]; } } as never, 7))
    .toEqual({ persistent_motivation: null, current_activity: null, execution_experience: null });
  expect(calls).toBe(1);
  expect(await readDecisionLifeContext({ execute: async (sql: string) => [sql.includes("FROM soul_life_state")
    ? [{ motivation: { summary: "I enjoy questing" }, activity_id: null }] : [], []] } as never, 7))
    .toMatchObject({ persistent_motivation: { summary: "I enjoy questing" }, current_activity: null });
});
