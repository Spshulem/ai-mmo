import { expect, test } from "bun:test";
import type { Pool } from "mysql2/promise";
import { commitmentMemory } from "./commitment-memory.ts";
import { payloadHash } from "./actions.ts";

const proposal = { commitment_id: "11111111-1111-4111-8111-111111111111", source_event_id: "22222222-2222-4222-8222-222222222222",
  participants: [24, 40], terms: { kind: "quest", quest_id: 12512 }, deadline_ms: 1000 };
const row = { proposal_json: proposal, proposal_hash: payloadHash(proposal), self_id: 24, partner_id: 40,
  state: "executing", updated_ms: 2000 };
function db(rows: unknown[]) {
  return { execute: async (sql: string, args: number[]) => {
    expect(sql).toContain("me.accepted=TRUE");
    expect(sql).toContain("other.accepted=TRUE");
    expect(sql).toContain("body.character_guid=?");
    expect(sql).toContain("LIMIT 3");
    expect(args).toEqual([24, 400]);
    return [rows];
  } } as unknown as Pool;
}
test("shared recall is dated, overdue and not a claim of contribution", async () => {
  const context = await commitmentMemory(db([row]), 24, 400, 3000);
  expect(context).toContain('"deadline_passed":true');
  expect(context).toContain("1970-01-01T00:00:02.000Z");
  expect(context).toContain("NOT current activity");
  expect(context).toContain("does not prove either participant contributed");
  expect(context).not.toContain(proposal.commitment_id);
});
test("nonparticipants and invalid evidence fail closed", async () => {
  for (const invalid of [ { ...row, self_id: 8 }, { ...row, partner_id: 8 },
    { ...row, proposal_hash: "wrong" }, { ...row, state: "proposed" },
    { ...row, updated_ms: 4000 }, { ...row, proposal_json: "invalid" } ]) {
    expect(await commitmentMemory(db([invalid]), 24, 400, 3000)).toBe("");
  }
  expect(await commitmentMemory(db([]), 24, 400, 3000)).toBe("");
});
test("invalid identity never queries storage", async () => {
  expect(await commitmentMemory({} as Pool, 0, 400)).toBe("");
});
