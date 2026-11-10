// /adapter/v1 — the one door both game cores use. See docs/UNIFIED_SOUL_ADAPTER.md.

import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { createAdapterRuntime } from "./controllers/index.ts";
import { EventsRequestSchema, PollRequestSchema, toWire } from "./protocol.ts";
import type { AdapterRuntime } from "./runtime.ts";

export function createAdapterRoute(runtime: AdapterRuntime = createAdapterRuntime()): Hono {
  const route = new Hono();

  route.post("/events", zValidator("json", EventsRequestSchema), async (c) => {
    const req = c.req.valid("json");
    const result = await runtime.dispatch(req.core, req.events, req.features);
    return c.json({
      accepted: result.accepted,
      rejected: result.rejected,
      actions: result.actions.map(toWire),
    });
  });

  route.post("/poll", zValidator("json", PollRequestSchema), (c) => {
    const req = c.req.valid("json");
    return c.json({ actions: runtime.drain(req.core, req.max).map(toWire) });
  });

  route.post("/stats", zValidator("json", PollRequestSchema.pick({ core: true })), (c) => {
    return c.json(runtime.queue.stats(c.req.valid("json").core));
  });

  return route;
}

export const adapterRoute = createAdapterRoute();
