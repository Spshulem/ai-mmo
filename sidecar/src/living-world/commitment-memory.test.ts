import { expect, test } from "bun:test";
import type { Pool } from "mysql2/promise";
import { commitmentMemory } from "./commitment-memory.ts";
import { payloadHash } from "./actions.ts";
import { questTermsHash } from "./quest-evidence.ts";
import { ProposalSchema } from "./commitments.ts";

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

test("meeting recall exposes shared purpose but not delivery claims or internal identities", async () => {
  const meeting = ProposalSchema.parse({...proposal, terms: {kind: "rendezvous", supplier_soul_id: 24, recipient_soul_id: 40,
    craft_operation_id: proposal.commitment_id, demand_id: proposal.source_event_id, item_id: 41510, count: 1,
    meeting: {spawn_id: 999, map_id: 571, phase_mask: 1, x: 123.456, y: 234.567, z: 345.678}}});
  const context = await commitmentMemory(db([{...row, proposal_json: meeting, proposal_hash: payloadHash(meeting), state: "fulfilled"}]), 24, 400, 3000);
  expect(context).toContain('"own_role":"supplier"');
  expect(context).toContain('"agreed_count":1');
  expect(context).toContain("item delivery and payment are unknown from this record");
  for (const value of [proposal.commitment_id, proposal.source_event_id, "spawn_id", "123.456", "supplier_soul_id", "recipient_soul_id"])
    expect(context).not.toContain(value);
});

test("trade recall does not turn a fulfilled row into a receipt or expose private reserves", async () => {
  const trade = ProposalSchema.parse({...proposal, terms: {kind: "material_trade", supplier_soul_id: 40, recipient_soul_id: 24,
    craft_operation_id: proposal.commitment_id, demand_id: proposal.source_event_id, demand_version: 1,
    item_id: 41510, stack_guid: 123456, count: 1, price_copper: 100, supplier_reserve: 7, recipient_gold_reserve: 500}});
  const context = await commitmentMemory(db([{...row, proposal_json: trade, proposal_hash: payloadHash(trade), state: "fulfilled"}]), 24, 400, 3000);
  expect(context).toContain('"own_role":"recipient"');
  expect(context).toContain('"agreed_price_copper":100');
  expect(context).toContain("item delivery and payment require their own verified receipt");
  for (const value of ["stack_guid", "supplier_reserve", "recipient_gold_reserve", proposal.commitment_id, proposal.source_event_id])
    expect(context).not.toContain(value);
});

function observationRow() {
  const evidence = {format:"native-quest-commitment-v1",event_id:proposal.source_event_id,
    boot_id:"33333333-3333-4333-8333-333333333333",commitment_id:proposal.commitment_id,
    terms_hash:questTermsHash(ProposalSchema.parse(proposal)),expected_version:4,actor_soul_id:24,
    occurred_at_ms:2000,quest_id:12512,kind:"progress",
    members:[24,40].map(soul_id=>({soul_id,character_guid:soul_id*10,generation:1,is_bot:true,in_world:true,
      map:0,instance:0,phase:1,x:0,y:0,z:0,group_id:50,quest_status:"incomplete",decision:"none",
      objective_counts:[{entry:123,count:soul_id===24?2:987}]}))};
  const op={operation_id:"44444444-4444-4444-8444-444444444444",commitment_id:proposal.commitment_id,
    expected_version:4,actor_soul_id:24,evidence_id:evidence.event_id,action:"progress"};
  return {...row,version:5,observation_version:5,observation_operation:op,observation_operation_hash:payloadHash(op),
    observation_json:evidence,observation_hash:payloadHash(evidence)};
}
test("cross-session recall contains only own dated journal-linked credit",async()=>{
  const context=await commitmentMemory(db([observationRow()]),24,400,3000);
  expect(context).toContain('"own_objective_counts":[{"entry":123,"count":2}]');
  expect(context).not.toContain('987');
  expect(context).not.toContain('character_guid');
  expect(context).not.toContain('generation');
  expect(context).not.toContain(proposal.source_event_id);
  expect(context).toContain('"contribution_certified":false');
});
test("broken journal links and invalid native observations remain unknown",async()=>{
  const good=observationRow();
  for(const invalid of [
    {...good,observation_hash:"bad"}, {...good,observation_operation_hash:"bad"},
    {...good,observation_version:6}, {...good,version:undefined},
    ...[
      {...good.observation_json,quest_id:999},
      {...good.observation_json,occurred_at_ms:4000},
      {...good.observation_json,expected_version:3},
      {...good.observation_json,event_id:good.observation_json.boot_id},
      {...good.observation_json,members:[good.observation_json.members[0],good.observation_json.members[0]]},
    ].map(e=>({...good,observation_json:e,observation_hash:payloadHash(e)})),
  ]){
    const context=await commitmentMemory(db([invalid]),24,400,3000);
    expect(context).toContain('"own_last_observation":null');
    expect(context).not.toContain('"count":2');
  }
});
