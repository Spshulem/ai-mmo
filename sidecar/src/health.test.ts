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
    const db = databaseAt("024_population_scale_budget.sql");
    const response = await createHealthRoute(() => db as never).request("/");
    expect(response.status).toBe(200);
    const body = await response.json() as { schema_revision: string };
    expect(body.schema_revision).toBe("024_population_scale_budget.sql");
  });

  test("rejects the prior migration revision", async () => {
    const db = databaseAt("022_living_player_population.sql");
    const response = await createHealthRoute(() => db as never).request("/");
    expect(response.status).toBe(503);
  });
});
