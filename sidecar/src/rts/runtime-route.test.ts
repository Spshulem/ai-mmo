import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Pool } from "mysql2/promise";
import { createRtsRuntimeRoute } from "../routes/rts-runtime.ts";
import type { RtsLifecycleService } from "./lifecycle.ts";

const TOKEN = "test-rts-runtime-token";
const previousToken = process.env.RTS_RUNTIME_TOKEN;

let databaseCalls = 0;
const database = {
  execute: async () => {
    databaseCalls += 1;
    return [[], []];
  },
} as unknown as Pool;

beforeAll(() => {
  process.env.RTS_RUNTIME_TOKEN = TOKEN;
});

afterAll(() => {
  if (previousToken === undefined) delete process.env.RTS_RUNTIME_TOKEN;
  else process.env.RTS_RUNTIME_TOKEN = previousToken;
});

describe("RTS runtime authentication", () => {
  test("accepts the runtime token for a valid server identity", async () => {
    databaseCalls = 0;
    const route = createRtsRuntimeRoute({ database: () => database });
    const response = await route.request("/demo-host/commands?after_sequence=0", {
      headers: { authorization: `Bearer ${TOKEN}` },
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ commands: [] });
    expect(databaseCalls).toBe(1);
  });

  test("rejects the wrong token before accessing storage", async () => {
    databaseCalls = 0;
    const route = createRtsRuntimeRoute({ database: () => database });
    const response = await route.request("/demo-host/commands?after_sequence=0", {
      headers: { authorization: "Bearer wrong-runtime-token" },
    });

    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({
      error: "unauthorized",
      message: "valid runtime token required",
    });
    expect(databaseCalls).toBe(0);
  });

  test("rejects a malformed server identity before accessing storage", async () => {
    databaseCalls = 0;
    const route = createRtsRuntimeRoute({ database: () => database });
    const response = await route.request("/invalid.server/commands?after_sequence=0", {
      headers: { authorization: `Bearer ${TOKEN}` },
    });

    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({
      error: "unauthorized",
      message: "invalid runtime identity",
    });
    expect(databaseCalls).toBe(0);
  });
});

describe("RTS runtime reconciliation", () => {
  test("uses a MySQL 8 compatible DISTINCT projection for reconnect timeouts", async () => {
    const queries: string[] = [];
    const connection = {
      beginTransaction: async () => undefined,
      execute: async (query: string) => {
        queries.push(query);
        return [[], []];
      },
      commit: async () => undefined,
      rollback: async () => undefined,
      release: () => undefined,
    };
    const reconcileDatabase = {
      execute: async (query: string) => {
        queries.push(query);
        return [[], []];
      },
      getConnection: async () => connection,
    } as unknown as Pool;
    const lifecycle = {
      recoverExpiredLeases: async () => [],
    } as unknown as RtsLifecycleService;
    const route = createRtsRuntimeRoute({
      database: () => reconcileDatabase,
      lifecycle,
    });

    const response = await route.request("/demo-host/reconcile", {
      method: "POST",
      headers: {
        authorization: `Bearer ${TOKEN}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ entities: [] }),
    });

    expect(response.status).toBe(200);
    const reconnectQuery = queries.find((query) => query.includes("SELECT DISTINCT"));
    expect(reconnectQuery).toBeDefined();
    const projection = reconnectQuery?.slice(0, reconnectQuery.indexOf("FROM"));
    expect(projection).toContain("m.created_at");
    expect(reconnectQuery).toContain("ORDER BY m.created_at ASC");
  });
});
