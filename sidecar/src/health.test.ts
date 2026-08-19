import { describe, expect, test } from "bun:test";
import { createHealthRoute } from "./routes/health.ts";

function databaseAt(filename: string) {
  let query = 0;
  return {
    execute: async () => query++ === 0 ? [[], []] : [[{ filename }], []],
  };
}

describe("sidecar schema health", () => {
  test("accepts the current migration revision", async () => {
    const db = databaseAt("021_soul_activity.sql");
    const response = await createHealthRoute(() => db as never).request("/");
    expect(response.status).toBe(200);
    const body = await response.json() as { schema_revision: string };
    expect(body.schema_revision).toBe("021_soul_activity.sql");
  });

  test("rejects the prior migration revision", async () => {
    const db = databaseAt("020_rts_v2.sql");
    const response = await createHealthRoute(() => db as never).request("/");
    expect(response.status).toBe(503);
  });
});
