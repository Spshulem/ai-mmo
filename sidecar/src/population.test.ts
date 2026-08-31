import { describe, expect, test } from "bun:test";
import { createPopulationRoute } from "./routes/population.ts";

describe("population API", () => {
  test("persists deterministic hot admission and records a transition", async () => {
    const queries: string[] = [];
    const db = { execute: async (sql: string) => {
      queries.push(sql);
      if (sql.includes("SELECT tier")) return [[], []];
      return [[], []];
    } };
    const response = await createPopulationRoute(() => db as never).request("/admission", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ soul_id: 7, signals: { inLfg: true } }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ tier: "hot", reason: "lfg", priority: 850 });
    expect(queries.some((sql) => sql.includes("INSERT INTO soul_population_state"))).toBeTrue();
    expect(queries.some((sql) => sql.includes("last_transition_at=IF(?,"))).toBeTrue();
    expect(queries.some((sql) => sql.includes("INSERT INTO soul_activity_event"))).toBeTrue();
  });

  test("reconciles offline mapped bodies back to simulated with bounded writes", async () => {
    const queries: string[] = [];
    let call = 0;
    const db = { execute: async (sql: string) => {
      queries.push(sql);
      if (call++ === 0) return [[{ soul_id: 7, tier: "hot", admission_reason: "combat" }], []];
      if (sql.includes("UPDATE soul_population_state")) return [{ affectedRows: 1 }, []];
      return [[], []];
    } };
    const response = await createPopulationRoute(() => db as never).request("/reconcile", { method: "POST" });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ reconciled: 1, bounded: false });
    expect(queries[0]).toContain("ch.online = 0");
    expect(queries[0]).toContain("LIMIT 500");
    expect(queries.some((sql) => sql.includes("offline_reconciliation"))).toBeTrue();
  });

  test("reports bounded aggregate counts only", async () => {
    let call = 0;
    const db = { execute: async () => call++ === 0
      ? [[{ label: "simulated", count: 900 }, { label: "hot", count: 100 }], []]
      : [[{ label: "player_like", count: 700 }, { label: "mixed", count: 220 }, { label: "character_rp", count: 80 }], []] };
    const response = await createPopulationRoute(() => db as never).request("/status");
    expect(response.status).toBe(200);
    const body = await response.json() as any;
    expect(body.tiers).toEqual({ simulated: 900, hot: 100 });
    expect(body.profiles).toEqual({ player_like: 700, mixed: 220, character_rp: 80 });
    expect(JSON.stringify(body)).not.toContain("generation_seed");
  });
});
