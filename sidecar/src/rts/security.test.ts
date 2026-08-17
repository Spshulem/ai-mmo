import { describe, expect, test } from "bun:test";
import { createRtsV2Route } from "../routes/rts-v2.ts";
import { InMemoryRtsStore, type RtsStore } from "./store.ts";
import { DeterministicIdFactory, ManualClock } from "./testing.ts";

const TOKEN = "test-rts-v2-internal-token";
const MATCH_ID = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const ACTOR_ID = "player:security-a";

function requestHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    authorization: `Bearer ${TOKEN}`,
    "content-type": "application/json",
    "x-rts-actor-id": ACTOR_ID,
    "idempotency-key": MATCH_ID,
    ...extra,
  };
}

function commandId(index: number): string {
  return `aaaaaaaa-aaaa-4aaa-8aaa-${index.toString(16).padStart(12, "0")}`;
}

function commandBody(id: string, intent: unknown): Record<string, unknown> {
  return {
    command_id: id,
    epoch: 1,
    actor_id: ACTOR_ID,
    expected_version: 0,
    intent,
  };
}

class ThrowingStore implements RtsStore {
  constructor(private readonly failure: Error) {}

  async create(): Promise<never> {
    throw this.failure;
  }

  async get(): Promise<never> {
    throw this.failure;
  }

  async transact<T>(): Promise<T> {
    throw this.failure;
  }
}

describe("RTS v2 authentication and caller limits", () => {
  test("fails closed for missing, malformed, wrong, and unconfigured bearer tokens", async () => {
    const route = createRtsV2Route({
      store: new InMemoryRtsStore(),
      token: TOKEN,
      idFactory: new DeterministicIdFactory("11111111-1111-4111-8111"),
    });
    const attempts = [
      undefined,
      "Basic dGVzdDp0ZXN0",
      "Bearer wrong-token",
      `Bearer ${TOKEN} trailing-data`,
    ];
    for (const authorization of attempts) {
      const headers: Record<string, string> = {};
      if (authorization) headers.authorization = authorization;
      const response = await route.request(`/matches/${MATCH_ID}/snapshot`, { headers });
      const text = await response.text();
      expect(response.status).toBe(401);
      expect(text).not.toContain(TOKEN);
      expect(text).not.toContain("wrong-token");
    }

    const unconfigured = createRtsV2Route({
      store: new InMemoryRtsStore(), token: "",
      idFactory: new DeterministicIdFactory("22222222-2222-4222-8222"),
    });
    const response = await unconfigured.request(`/matches/${MATCH_ID}/snapshot`, {
      headers: { authorization: "Bearer anything" },
    });
    expect(response.status).toBe(401);
  });

  test("limits the authenticated principal across actor-header rotation and resets by clock", async () => {
    const clock = new ManualClock(1_700_000_000_000);
    const route = createRtsV2Route({
      store: new InMemoryRtsStore(), token: TOKEN, rateLimit: 2, clock,
      idFactory: new DeterministicIdFactory("33333333-3333-4333-8333"),
    });
    const request = (actor: string, authorization = `Bearer ${TOKEN}`) => route.request(
      `/matches/${MATCH_ID}/snapshot`,
      { headers: { authorization, "x-rts-actor-id": actor } },
    );

    expect((await request("player:unauthorized", "Bearer wrong")).status).toBe(401);
    expect((await request("player:first")).status).toBe(404);
    expect((await request("player:second")).status).toBe(404);
    const limited = await request("player:rotated-third");
    expect(limited.status).toBe(429);
    expect(await limited.json()).toMatchObject({ error: "rate_limited" });

    clock.advance(60_000);
    expect((await request("player:after-window")).status).toBe(404);
  });
});

describe("RTS v2 safe failures and body boundaries", () => {
  test("returns and logs only bounded metadata when storage throws a secret-bearing SQL error", async () => {
    const secret = ["mysql", "db-user", "db-password", "db.internal", "ai_mmo"].join(":");
    const route = createRtsV2Route({
      store: new ThrowingStore(new Error(`ER_PARSE_ERROR near ${secret}`)),
      token: TOKEN,
      idFactory: new DeterministicIdFactory("44444444-4444-4444-8444"),
    });
    const calls: unknown[][] = [];
    const originalError = console.error;
    console.error = (...values: unknown[]) => { calls.push(values); };
    try {
      const response = await route.request(`/matches/${MATCH_ID}/snapshot`, {
        headers: {
          authorization: `Bearer ${TOKEN}`,
          "x-request-id": secret,
          "x-rts-actor-id": ACTOR_ID,
        },
      });
      const body = await response.text();
      expect(response.status).toBe(503);
      expect(body).toContain("RTS service is temporarily unavailable");
      expect(body).not.toContain(secret);
      expect(body).not.toContain(TOKEN);
      expect(body).not.toContain("ER_PARSE_ERROR");
      expect(response.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/i);
    } finally {
      console.error = originalError;
    }
    const logged = JSON.stringify(calls);
    expect(logged).toContain("internal request failure");
    expect(logged).toContain("Error");
    expect(logged).not.toContain(secret);
    expect(logged).not.toContain(TOKEN);
    expect(logged).not.toContain("ER_PARSE_ERROR");
  });

  test("rejects oversized, malformed, and non-JSON bodies before domain execution", async () => {
    const route = createRtsV2Route({
      store: new InMemoryRtsStore(), token: TOKEN, maxBodyBytes: 128, rateLimit: 20,
      idFactory: new DeterministicIdFactory("55555555-5555-4555-8555"),
    });
    const oversizedSecret = "do-not-reflect-".repeat(30);
    const oversized = await route.request("/matches/solo", {
      method: "POST",
      headers: requestHeaders(),
      body: JSON.stringify({ arena_id: 1, padding: oversizedSecret }),
    });
    expect(oversized.status).toBe(413);
    expect(await oversized.text()).not.toContain(oversizedSecret);

    const malformed = await route.request("/matches/solo", {
      method: "POST", headers: requestHeaders(), body: "{not-json",
    });
    expect(malformed.status).toBe(400);

    const wrongType = await route.request("/matches/solo", {
      method: "POST",
      headers: requestHeaders({ "content-type": "text/plain" }),
      body: JSON.stringify({ arena_id: 1 }),
    });
    expect(wrongType.status).toBe(415);
  });
});

describe("RTS v2 command abuse and deterministic fuzz cases", () => {
  test("rejects authority injection, duplicate targets, oversized lists, and invalid envelopes", async () => {
    const route = createRtsV2Route({
      store: new InMemoryRtsStore(), token: TOKEN, rateLimit: 1_000,
      idFactory: new DeterministicIdFactory("66666666-6666-4666-8666"),
    });
    const oversizedTargets = Array.from({ length: 51 }, (_, index) => `unit:${index}`);
    const invalidBodies: Array<Record<string, unknown>> = [
      commandBody(commandId(1), { type: "damage", target_id: "enemy", amount: 99_999 }),
      commandBody(commandId(2), { type: "move", entity_ids: ["unit:1", "unit:1"], x: 0, y: 0 }),
      commandBody(commandId(3), { type: "attack", entity_ids: oversizedTargets, target_id: "enemy" }),
      commandBody(commandId(4), { type: "set_group", entity_ids: ["unit:1"], group: 11 }),
      commandBody(commandId(5), { type: "stop", entity_ids: ["unit:1"], owner_id: "attacker" }),
      commandBody(commandId(6), { type: "attack", entity_ids: ["unit:1"], target_id: "x".repeat(129) }),
      { ...commandBody("not-a-uuid", { type: "surrender" }) },
      { ...commandBody(commandId(8), { type: "surrender" }), expected_version: -1 },
      commandBody(commandId(9), { type: "move", entity_ids: ["unit:1"], x: null, y: 0 }),
      commandBody(commandId(10), { type: "build", worker_id: "unit:1", building_type: "nuke", x: 0, y: 0 }),
    ];

    for (const [index, body] of invalidBodies.entries()) {
      const id = typeof body.command_id === "string" ? body.command_id : commandId(index + 100);
      const response = await route.request(`/matches/${MATCH_ID}/commands`, {
        method: "POST",
        headers: requestHeaders({ "idempotency-key": id }),
        body: JSON.stringify(body),
      });
      expect(response.status).toBe(400);
    }
  });

  test("a deterministic malformed-command corpus never reaches a 5xx path", async () => {
    const route = createRtsV2Route({
      store: new InMemoryRtsStore(), token: TOKEN, rateLimit: 1_000,
      idFactory: new DeterministicIdFactory("77777777-7777-4777-8777"),
    });
    for (let index = 0; index < 64; index += 1) {
      const id = commandId(1_000 + index);
      const intents: unknown[] = [
        { type: `unknown_${index}`, entity_ids: ["unit:1"] },
        { type: "move", entity_ids: ["unit:1"], x: String(index), y: index },
        { type: "set_group", entity_ids: ["unit:1"], group: 11 + index },
        { type: "stop", entity_ids: ["same", "same"] },
        { type: "attack", entity_ids: ["unit:1"], target_id: "z".repeat(129 + index) },
      ];
      const response = await route.request(`/matches/${MATCH_ID}/commands`, {
        method: "POST",
        headers: requestHeaders({ "idempotency-key": id }),
        body: JSON.stringify(commandBody(id, intents[index % intents.length])),
      });
      expect(response.status).toBe(400);
      expect(response.status).toBeLessThan(500);
    }
  });
});
