import { expect, test } from "bun:test";
import { ActionInputSchema, ActionStore, payloadHash, receiptTransition, ReceiptSchema } from "./actions.ts";
import type { Pool } from "mysql2/promise";
const receipt = ReceiptSchema.parse({ receipt_id: "11111111-1111-4111-8111-111111111111", action_id: "22222222-2222-4222-8222-222222222222", worker_id: "realm-test", fence: 1, actor_generation: 3, status: "applied", evidence_id: "native:42" });
test("receipts require current worker, fence, actor generation and pending state", () => {
  const current = { state: "dispatched" as const, fence: 1, worker_id: "realm-test", actor_generation: 3 };
  expect(receiptTransition(current, receipt)).toBe("applied");
  expect(receiptTransition({ ...current, state: "indeterminate" }, receipt)).toBe("applied");
  for (const change of [{ fence: 2 }, { worker_id: "other" }, { actor_generation: 4 }, { state: "applied" as const }, { state: "queued" as const }]) {
    expect(() => receiptTransition({ ...current, ...change }, receipt)).toThrow();
  }
});
test("canonical payload hashes are independent of object key order", () => {
  expect(payloadHash({ a: 1, b: { y: 2, x: 3 } })).toBe(payloadHash({ b: { x: 3, y: 2 }, a: 1 }));
  expect(payloadHash({ a: [1, 2] })).not.toBe(payloadHash({ a: [2, 1] }));
});
test("arbitrary native commands and unverified capabilities fail before storage", async () => {
  const input = { intent_id: receipt.action_id, soul_id: 7, actor_generation: 3, command: { kind: "group.follow", leader_soul_id: 8 }, deadline_ms: 2000 };
  expect(ActionInputSchema.safeParse({ ...input, command: { kind: "sql", text: "anything" } }).success).toBe(false);
  const store = new ActionStore({ getConnection: () => { throw new Error("database must not be touched"); } } as unknown as Pool, () => 1000);
  await expect(store.enqueue(input, new Set())).rejects.toThrow("uncertified capability");
  await expect(store.enqueue({ ...input, deadline_ms: 900 }, new Set(["group.follow"]))).rejects.toThrow("invalid action deadline");
});
