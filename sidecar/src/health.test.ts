import { describe, expect, test } from "bun:test";
import { createHealthRoute } from "./routes/health.ts";
import { readdirSync } from "node:fs";

function databaseAt(filename: string) {
  let query = 0;
  return {
    execute: async () => query++ === 0 ? [[], []] : [[{ filename }], []],
  };
}

describe("sidecar schema health", () => {
  test('the latest checked-in migration is explicitly supported by runtime health',async()=>{
    const latest=readdirSync(new URL('../../sql/ai_mmo/',import.meta.url))
      .filter(name=>/^\d{3}_.+\.sql$/.test(name)).sort().at(-1)!;
    const db=databaseAt(latest);
    const response=await createHealthRoute(()=>db as never).request('/');
    expect(response.status).toBe(200);
    const body=await response.json() as {schema_revision:string};
    expect(body.schema_revision).toBe(latest);
  });
  for(const revision of ['029_profession_preferences.sql','030_item_demand.sql','031_craft_demand_reservation.sql','032_craft_delivery.sql','033_rendezvous_lossless_evidence.sql','034_lossless_commitment_terms.sql','035_meeting_choice.sql']){
    test(`accepts known additive schema ${revision}`,async()=>{
      const db=databaseAt(revision);
      expect((await createHealthRoute(()=>db as never).request('/')).status).toBe(200);
    });
  }
  test('rejects unrecognized future schemas',async()=>{
    const db=databaseAt('031_unknown.sql');
    expect((await createHealthRoute(()=>db as never).request('/')).status).toBe(503);
  });
  test("accepts the additive native session schema", async () => {
    const db=databaseAt("028_native_actor_sessions.sql");
    expect((await createHealthRoute(()=>db as never).request("/")).status).toBe(200);
  });
  test("accepts the additive commitment schema", async () => {
    const db=databaseAt("027_living_world_commitments.sql");
    const response=await createHealthRoute(()=>db as never).request("/");
    expect(response.status).toBe(200);
  });
  test("accepts the current migration revision", async () => {
    const db = databaseAt("026_soul_duel_commitments.sql");
    const response = await createHealthRoute(() => db as never).request("/");
    expect(response.status).toBe(200);
    const body = await response.json() as { schema_revision: string };
    expect(body.schema_revision).toBe("026_soul_duel_commitments.sql");
  });

  test("rejects the prior migration revision", async () => {
    const db = databaseAt("025_living_world_work.sql");
    const response = await createHealthRoute(() => db as never).request("/");
    expect(response.status).toBe(503);
  });
});
