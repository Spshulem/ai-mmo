import { describe, expect, test } from "bun:test";
import { createInspectorRoute } from "./routes/inspector.ts";

function fakeDb() {
  const results = [
    [[{ event_type: "conversation.soul_reply", count: 3 }], []],
    [[{ total_souls: 1000, online_bodies: 80, simulated_count: 900, embodied_count: 20, hot_count: 80,
      player_like_count: 700, mixed_count: 220, character_rp_count: 80 }], []],
    [[{
      id: 1, name: "Beryl", spawn_zone: "Elwynn", primary_goal: "Find a group",
      persona_json: { temperament: "cautious", secret: "not exposed" },
      program_json: { objective: { kind: "quest", target_text: "Help at the abbey" }, dispositions: { bravery: 0.2 }, pb_strategies: { enable: ["quest"], disable: ["pvp"] } },
      compiled_at: "2026-08-17T00:00:00Z", model: "test", character_name: "Beryl",
      level: 10, online: 1, last_activity: "2026-08-17T01:00:00Z",
      profile_mode: "player_like", fictional_region: "US Midwest", age_band: "25_34",
      fictional_occupation: "teacher", life_context: "plays after work", chat_style: "brief",
      rp_intensity: 10, disclosure_label: "AI-controlled synthetic player",
      population_tier: "hot", admission_reason: "near_human", priority_score: 800,
    }], []],
    [[{
      event_id: "11111111-1111-4111-8111-111111111111", occurred_at: "2026-08-17T01:00:00Z",
      event_type: "conversation.soul_reply", source: "conversation", soul_id: 1,
      soul_name: "Beryl", player_present: 1, correlation_id: null, summary: "Beryl replied.",
      detail_json: { model: "test", authorization: "Bearer secret", player_guid: 99 },
    }], []],
    [[{ hour: "2026-08-17T01:00:00Z", count: 3 }], []],
    [[{ scenario: "cross_session_memory", status: "pending", evidence_note: null, verified_at: null }], []],
    [[{ input_tokens: "1200", output_tokens: "300", estimated_cost_usd: "0.00060000" }], []],
  ];
  return { execute: async () => results.shift() ?? [[], []] };
}

describe("Soul Inspector", () => {
  test("serves a data-free static shell", async () => {
    const response = await createInspectorRoute(() => fakeDb() as never).request("/");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/html");
    expect(await response.text()).toContain("Soul Inspector");
  });

  test("returns bounded public fields and strips unsafe detail", async () => {
    const queries: unknown[][] = [];
    const fixtureDb = fakeDb();
    const db = { execute: async (...args: unknown[]) => {
      queries.push(args);
      return fixtureDb.execute();
    } };
    const response = await createInspectorRoute(() => db as never).request("/api/snapshot?hours=24&limit=50");
    expect(response.status).toBe(200);
    const body = await response.json() as any;
    expect(body.counts["conversation.soul_reply"]).toBe(3);
    expect(body.population).toEqual({
      total_souls: 1000, online_bodies: 80,
      tiers: { simulated: 900, embodied: 20, hot: 80 },
      profiles: { player_like: 700, mixed: 220, character_rp: 80 },
    });
    expect(body.souls[0].persona).toEqual({ temperament: "cautious" });
    expect(body.souls[0].program.pb_strategies).toEqual({ enable: ["quest"], disable: ["pvp"] });
    expect(body.souls[0].player_profile).toMatchObject({ mode: "player_like", fictional_region: "US Midwest", rp_intensity: 10 });
    expect(body.souls[0].population).toEqual({ tier: "hot", reason: "near_human", priority: 800 });
    expect(body.events[0].detail).toEqual({ model: "test" });
    expect(body.model_usage).toEqual({
      input_tokens: 1200, output_tokens: 300, estimated_cost_usd: 0.0006, estimate_only: true,
    });
    expect(JSON.stringify(body)).not.toContain("player_guid");
    expect(JSON.stringify(body)).not.toContain("Bearer secret");
    expect(JSON.stringify(body)).not.toContain("generation_seed");
    expect(queries.every(([sql]) => !String(sql).includes("INTERVAL ?"))).toBeTrue();
    expect([...queries.slice(0, 1), ...queries.slice(2, 5), queries[6]!].every(([sql]) => String(sql).includes("TIMESTAMPADD(HOUR, ?, NOW())"))).toBeTrue();
    expect(String(queries[3]?.[0])).toContain("LIMIT 50");
    expect(queries[3]?.[1]).toEqual([-24]);
  });

  test("rejects unbounded query windows", async () => {
    const response = await createInspectorRoute(() => fakeDb() as never).request("/api/snapshot?hours=999&limit=5000");
    expect(response.status).toBe(400);
  });

  test("records only an allowlisted operator-attested scenario", async () => {
    const queries: unknown[][] = [];
    const db = { execute: async (...args: unknown[]) => { queries.push(args); return [[], []]; } };
    const route = createInspectorRoute(() => db as never);
    const accepted = await route.request("/api/evidence", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ scenario: "opposite_personas", status: "passed", evidence_note: "client capture 12" }),
    });
    expect(accepted.status).toBe(200);
    expect(queries).toHaveLength(1);
    const rejected = await route.request("/api/evidence", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ scenario: "made_up", status: "passed", evidence_note: "trust me" }),
    });
    expect(rejected.status).toBe(400);
  });
});
