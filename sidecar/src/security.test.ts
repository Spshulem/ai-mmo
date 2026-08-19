import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { createSidecarAuthMiddleware } from "./security.ts";

function testApp(token = "test-internal-token") {
  const app = new Hono();
  app.use("*", createSidecarAuthMiddleware(token));
  app.get("/healthz", (c) => c.json({ ok: true }));
  app.post("/playerbot/chat", (c) => c.json({ ok: true }));
  app.get("/inspector", (c) => c.html("shell"));
  app.get("/inspector/app.js", (c) => c.text("app"));
  app.get("/inspector/api/snapshot", (c) => c.json({ private: true }));
  app.post("/rts/v2/commands", (c) => c.json({ delegated: true }));
  app.get("/rts/ops/matches", (c) => c.json({ delegated: true }));
  return app;
}

describe("sidecar internal authentication", () => {
  test("keeps health checks available without credentials", async () => {
    expect((await testApp().request("/healthz")).status).toBe(200);
  });

  test("allows only the data-free inspector shell without credentials", async () => {
    const app = testApp();
    expect((await app.request("/inspector")).status).toBe(200);
    expect((await app.request("/inspector/app.js")).status).toBe(200);
    expect((await app.request("/inspector/api/snapshot")).status).toBe(401);
  });

  test("rejects missing, malformed, and incorrect internal tokens", async () => {
    const app = testApp();
    for (const authorization of [undefined, "test-internal-token", "Bearer wrong"]) {
      const headers = authorization ? { authorization } : undefined;
      expect((await app.request("/playerbot/chat", { method: "POST", headers })).status).toBe(401);
    }
  });

  test("accepts the configured internal token", async () => {
    const response = await testApp().request("/playerbot/chat", {
      method: "POST",
      headers: { authorization: "Bearer test-internal-token" },
    });
    expect(response.status).toBe(200);
  });

  test("leaves RTS endpoints to their distinct token middleware", async () => {
    const app = testApp();
    expect((await app.request("/rts/v2/commands", { method: "POST" })).status).toBe(200);
    expect((await app.request("/rts/ops/matches")).status).toBe(200);
  });

  test("fails closed when the internal token is not configured", async () => {
    const response = await testApp("").request("/playerbot/chat", {
      method: "POST",
      headers: { authorization: "Bearer anything" },
    });
    expect(response.status).toBe(401);
  });
});
