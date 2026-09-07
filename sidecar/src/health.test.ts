import { describe, expect, test } from "bun:test";
import { createHealthRoute } from "./routes/health.ts";

function databaseAt(filename: string) {
  let query = 0;
  return {
    execute: async () => query++ === 0 ? [[], []] : [[{ filename }], []],
  };
}

describe("sidecar schema health", () => {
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
