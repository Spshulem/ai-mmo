import { describe, expect, test } from "bun:test";
import type { Pool } from "mysql2/promise";
import { addonSnapshotPayload, createRtsAdapterRoute } from "../routes/rts-adapter.ts";
import { RtsDomain } from "./domain.ts";
import { makeSimulationFixture } from "./fixtures.ts";
import { activateSimulation } from "./simulation.ts";
import { InMemoryRtsStore } from "./store.ts";

function decoded(payload: string): Record<string, string> {
  return Object.fromEntries(payload.split(";").map((pair) => {
    const at = pair.indexOf("=");
    return [decodeURIComponent(pair.slice(0, at)), decodeURIComponent(pair.slice(at + 1))];
  }));
}

async function activateSolo(store: InMemoryRtsStore, matchId: string) {
  return store.transact(matchId, null, ({ state }) => {
    const events = activateSimulation(state, Date.now());
    state.stateVersion += 1;
    return { value: state, state, events };
  });
}

describe("AIRTSHud runtime adapter", () => {
  test("derives actor-specific resources and bounded logical entities from an authoritative snapshot", () => {
    const fixture = makeSimulationFixture({ solo: true });
    fixture.state.teams.team_a.resources.gold = 321;
    fixture.state.teams.team_b.resources.gold = 654;
    const a = decoded(addonSnapshotPayload(fixture.state, fixture.actorA, fixture.clock.now()));
    const b = decoded(addonSnapshotPayload(fixture.state, fixture.actorB, fixture.clock.now()));
    expect(a.gold).toBe("321");
    expect(b.gold).toBe("654");
    expect(a.units).toContain(encodeURIComponent(fixture.state.matchId));
    expect(a.buildings).toContain("town_hall");
    expect(a.nodes).toContain("gold_mine");
    expect(a).not.toHaveProperty("native_guid");
    expect(a).not.toHaveProperty("actor_id");
  });

  test("escapes delimiter-bearing values without emitting executable JSON or SQL", () => {
    const fixture = makeSimulationFixture({ solo: true });
    const payload = addonSnapshotPayload(fixture.state, fixture.actorA, fixture.clock.now());
    expect(payload).not.toContain("{");
    expect(payload).not.toContain("SELECT ");
    expect(payload).not.toContain("Bearer ");
    const values = decoded(payload);
    expect(decodeURIComponent(values.units)).toContain(":entity:");
  });

  test("records command acknowledgement latency without making telemetry authoritative", async () => {
    const matchId = "10000000-0000-4000-8000-000000000001";
    const actorId = "player:telemetry";
    const store = new InMemoryRtsStore();
    const domain = new RtsDomain({ store });
    await domain.createMatch({
      matchId, actorId, mode: "solo", arenaId: 1, difficulty: "normal", seed: 7,
    });
    const initial = await activateSolo(store, matchId);
    const inserts: unknown[][] = [];
    const database = {
      execute: async (_sql: string, values?: unknown[]) => {
        inserts.push(values ?? []);
        return [{ affectedRows: 1 }, []];
      },
    } as unknown as Pool;
    const route = createRtsAdapterRoute({ database: () => database, store, token: "test-token" });
    const response = await route.request("/command", {
      method: "POST",
      headers: { authorization: "Bearer test-token", "content-type": "application/json" },
      body: JSON.stringify({
        command_id: "20000000-0000-4000-8000-000000000002",
        actor_id: actorId,
        match_id: matchId,
        epoch: initial.epoch,
        expected_version: initial.stateVersion,
        intent: { type: "surrender" },
      }),
    });
    expect(response.status).toBe(200);
    expect(inserts).toHaveLength(1);
    expect(inserts[0]?.[0]).toBe("command_ack_ms");
    expect(inserts[0]?.[1]).toBe(matchId);
    expect(inserts[0]?.[2]).toBe(initial.epoch);
    expect(Number(inserts[0]?.[3])).toBeGreaterThanOrEqual(0);
  });

  test("returns the accepted command when metric persistence is unavailable", async () => {
    const matchId = "30000000-0000-4000-8000-000000000003";
    const actorId = "player:metric-outage";
    const store = new InMemoryRtsStore();
    const domain = new RtsDomain({ store });
    await domain.createMatch({
      matchId, actorId, mode: "solo", arenaId: 2, difficulty: "easy", seed: 9,
    });
    const initial = await activateSolo(store, matchId);
    const database = {
      execute: async () => { throw new Error("telemetry unavailable"); },
    } as unknown as Pool;
    const route = createRtsAdapterRoute({ database: () => database, store, token: "test-token" });
    const response = await route.request("/command", {
      method: "POST",
      headers: { authorization: "Bearer test-token", "content-type": "application/json" },
      body: JSON.stringify({
        command_id: "40000000-0000-4000-8000-000000000004",
        actor_id: actorId,
        match_id: matchId,
        epoch: initial.epoch,
        expected_version: initial.stateVersion,
        intent: { type: "surrender" },
      }),
    });
    expect(response.status).toBe(200);
    const responseBody = await response.json() as { status: string };
    expect(responseBody.status).toBe("accepted");
  });
});
