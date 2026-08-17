import { describe, expect, test } from "bun:test";
import { createRtsV2Route } from "../routes/rts-v2.ts";
import { InMemoryRtsStore } from "./store.ts";
import { DeterministicIdFactory, ManualClock } from "./testing.ts";

const TOKEN = "test-rts-token";
const MATCH_ID = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";

function headers(extra: Record<string, string> = {}): Record<string, string> {
  return {
    authorization: `Bearer ${TOKEN}`,
    "content-type": "application/json",
    "x-rts-actor-id": "player:api-a",
    "idempotency-key": MATCH_ID,
    ...extra,
  };
}

describe("authenticated RTS v2 HTTP contract", () => {
  test("rejects unauthenticated requests and creates an idempotent solo match", async () => {
    const route = createRtsV2Route({
      store: new InMemoryRtsStore(), token: TOKEN,
      clock: new ManualClock(1_700_000_000_000),
      idFactory: new DeterministicIdFactory("ffffffff-ffff-4fff-8fff"),
    });
    const unauthorized = await route.request("/matches/solo", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ arena_id: 1 }),
    });
    expect(unauthorized.status).toBe(401);

    const first = await route.request("/matches/solo", {
      method: "POST", headers: headers(), body: JSON.stringify({ arena_id: 1, difficulty: "normal", seed: 12 }),
    });
    const duplicate = await route.request("/matches/solo", {
      method: "POST", headers: headers(), body: JSON.stringify({ arena_id: 1, difficulty: "normal", seed: 12 }),
    });
    expect(first.status).toBe(201);
    expect(duplicate.status).toBe(201);
    const firstBody = await first.json() as { match_id: string; status: string; snapshot: { entities: Record<string, unknown> } };
    const duplicateBody = await duplicate.json() as { match_id: string };
    expect(firstBody.match_id).toBe(MATCH_ID);
    expect(duplicateBody.match_id).toBe(MATCH_ID);
    expect(firstBody.status).toBe("provisioning");
    expect(Object.keys(firstBody.snapshot.entities)).toHaveLength(0);
  });

  test("closes the intent union and binds actor plus idempotency headers", async () => {
    const route = createRtsV2Route({
      store: new InMemoryRtsStore(), token: TOKEN,
      clock: new ManualClock(1_700_000_000_000),
    });
    await route.request("/matches/solo", {
      method: "POST", headers: headers(), body: JSON.stringify({ arena_id: 1 }),
    });
    const commandId = "abababab-abab-4bab-8bab-abababababab";
    const invalidDamage = await route.request(`/matches/${MATCH_ID}/commands`, {
      method: "POST",
      headers: headers({ "idempotency-key": commandId }),
      body: JSON.stringify({
        command_id: commandId, epoch: 1, actor_id: "player:api-a",
        expected_version: 0, intent: { type: "damage", amount: 2_000 },
      }),
    });
    expect(invalidDamage.status).toBe(400);

    const mismatchedActor = await route.request(`/matches/${MATCH_ID}/commands`, {
      method: "POST",
      headers: headers({ "idempotency-key": commandId, "x-rts-actor-id": "player:someone-else" }),
      body: JSON.stringify({
        command_id: commandId, epoch: 1, actor_id: "player:api-a",
        expected_version: 0, intent: { type: "surrender" },
      }),
    });
    expect(mismatchedActor.status).toBe(401);
  });
});
