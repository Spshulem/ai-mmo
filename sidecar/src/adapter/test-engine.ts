// Test-only fake engine for protocol v2 controller tests: answers soul.observe and
// soul.lease.* actions the way AiSoulAdapter does, and lets a test deliver
// lease.update terminals. Not imported by production code.

import { Hono } from "hono";
import { setPoolForTests } from "../db.ts";
import { createAdapterRuntime } from "./controllers/index.ts";
import { sessionCohort } from "./controllers/native-sessions.ts";
import { featureRoutes } from "./feature-routes.ts";
import type { AdapterContext, AdapterRuntime } from "./runtime.ts";

export const BOOT = "11111111-1111-4111-8111-111111111111";

export interface StartedLease {
  lease_id: string;
  adapter: string;
  fence: Record<string, any>;
  params: Record<string, any>;
}

export class FakeEngine {
  readonly runtime: AdapterRuntime;
  readonly started: StartedLease[] = [];
  readonly observes: Array<{ kinds: string[]; params?: Record<string, unknown> }> = [];
  readonly cancels: string[] = [];
  /** Every non-lease/observe action the sidecar sent, in order. */
  readonly actions: Array<Record<string, any>> = [];
  actionResult: (a: Record<string, any>) => { ok: boolean; error?: string; data?: Record<string, unknown> } = () => ({ ok: true });
  readonly steps: Array<{ lease_id: string; step: string; params: Record<string, any> }> = [];
  stepResult: (s: { lease_id: string; step: string; params: Record<string, any> }) => { ok: boolean; error?: string; data?: Record<string, unknown> } =
    () => ({ ok: true, data: {} });
  readers: Record<string, (params?: Record<string, unknown>, guid?: number) => Record<string, unknown> | null> = {
    quest_snapshot: () => ({ acquire_quest_ids: [] }),
  };
  startResult: (s: StartedLease) => { ok: boolean; error?: string; data?: Record<string, unknown> } =
    () => ({ ok: true, data: { admitted: true, native_reason: "admitted", phase: "admitted" } });
  private t: number;

  constructor(start = 1_000_000) {
    // adapter.config reads soul creatures and the cohort mapping; tests run without a database.
    setPoolForTests({ async execute() { return [[], []]; } } as never);
    this.t = start;
    this.runtime = createAdapterRuntime({ clock: () => this.t, sleep: async (ms) => { this.t += ms; } });
  }

  now(): number { return this.t; }
  advance(ms: number): void { this.t += ms; }

  get ctx(): AdapterContext {
    return (this.runtime as unknown as { context(core: string, sink: null): AdapterContext }).context("forever", null);
  }

  /** Register the boot (native sessions ready) and put `bodies` online. */
  async boot(bodies: Array<{ guid: number; generation: number; native: number }>, cohort = [7]): Promise<void> {
    sessionCohort.souls = () => cohort;
    const route = new Hono();
    route.post("/native/boot", (c) => c.json({ boot_id: BOOT }));
    route.post("/native/session", (c) => c.json({ result: "update" }));
    route.get("/native/cohort", (c) => c.json({ boot_id: BOOT, members: [] }));
    featureRoutes.livingWorld = route;
    await this.send([{ kind: "adapter.hello", adapter_version: 1, boot_id: BOOT, protocol: 2 }]);
    await this.pump();
    for (const b of bodies) await this.session(b.guid, b.generation, b.native, true);
  }

  async session(guid: number, generation: number, native: number, online: boolean, isBot = true): Promise<void> {
    await this.send([{ kind: "actor.session", player: { guid, name: `Body${guid}`, is_bot: isBot, generation }, online,
      generation, native_generation: native, observed_ms: this.t }]);
  }

  async send(events: unknown[]): Promise<void> {
    const res = await this.runtime.dispatch("forever", events);
    for (const q of res.actions) await this.answer(q);
  }

  private async answer(q: { id: string; action: Record<string, any> }): Promise<void> {
    const a = q.action;
    if (a.kind === "soul.observe") {
      this.observes.push({ kinds: a.kinds, params: a.params });
      const data: Record<string, unknown> = {};
      for (const kind of a.kinds as string[]) {
        const row = this.readers[kind]?.(a.params, a.guid);
        if (!row) {
          await this.send([{ kind: "action.result", action_id: q.id, ok: false, error: "actor_unavailable" }]);
          return;
        }
        data[kind] = { observed_at_ms: this.t, ...row };
      }
      await this.send([{ kind: "action.result", action_id: q.id, ok: true, data }]);
    } else if (a.kind === "soul.lease.start") {
      const s = { lease_id: a.lease_id, adapter: a.adapter, fence: a.fence, params: a.params };
      this.started.push(s);
      const r = this.startResult(s);
      await this.send([{ kind: "action.result", action_id: q.id, ok: r.ok, ...(r.error ? { error: r.error } : {}), data: r.data ?? {} }]);
    } else if (a.kind === "soul.lease.step") {
      const s = { lease_id: a.lease_id, step: a.step, params: a.params ?? {} };
      this.steps.push(s);
      const r = this.stepResult(s);
      await this.send([{ kind: "action.result", action_id: q.id, ok: r.ok, ...(r.error ? { error: r.error } : {}), data: r.data ?? {} }]);
    } else if (a.kind === "soul.lease.cancel") {
      this.cancels.push(a.lease_id);
    } else {
      this.actions.push(a);
      if (q.action.ack || (q as { ack?: boolean }).ack) {
        const r = this.actionResult(a);
        await this.send([{ kind: "action.result", action_id: q.id, ok: r.ok, ...(r.error ? { error: r.error } : {}), data: r.data ?? {} }]);
      }
    }
  }

  /** Answer queued actions until the sidecar's background work is idle or only waits on a lease. */
  async pump(rounds = 200): Promise<void> {
    let quiet = 0;
    for (let i = 0; i < rounds && quiet < 20; i++) {
      await new Promise((r) => setTimeout(r, 0));
      const actions = this.runtime.drain("forever", 64);
      for (const q of actions) await this.answer(q as never);
      const inflight = (this.runtime as unknown as { inflight: Set<unknown> }).inflight.size;
      quiet = actions.length === 0 ? quiet + 1 : 0;
      if (actions.length === 0 && inflight === 0) break;
    }
  }

  async terminal(lease: StartedLease, phase: string, reason: string | undefined, receipt: Record<string, unknown> = {}): Promise<void> {
    await this.send([{ kind: "lease.update", lease_id: lease.lease_id, adapter: lease.adapter, guid: lease.fence.guid,
      generation: lease.fence.generation, phase, terminal: true, ...(reason ? { reason } : {}), observed_at_ms: this.t, receipt }]);
    await this.pump();
  }
}

/** A stub /soul/life route recording calls; handlers per path. */
export function lifeRouteStub(calls: Array<{ path: string; body: any }>,
  handlers: Record<string, (body: any) => { status?: number; json: unknown }>): Hono {
  const route = new Hono();
  const handle = async (c: any, body: any) => {
    const path = c.req.path;
    calls.push({ path, body });
    const h = handlers[path];
    if (!h) return c.json({}, path === "/events" ? 202 : 404);
    const r = h(body);
    return c.json(r.json as object, (r.status ?? 200) as 200);
  };
  route.post("/*", async (c) => handle(c, await c.req.json()));
  route.get("/*", async (c) => handle(c, Object.fromEntries(new URL(c.req.url).searchParams)));
  return route;
}

export function lookupStub(souls: Record<number, number>): Hono {
  const route = new Hono();
  route.post("/lookup", async (c) => {
    const body = await c.req.json();
    return c.json({ soul_id: souls[Number(body.character_guid)] ?? null });
  });
  return route;
}

/** Await `p` while answering the fake engine (observes, lease starts and steps wait on it). */
export async function until<T>(e: FakeEngine, p: Promise<T>): Promise<T> {
  let done = false, value!: T, error: unknown = null;
  p.then((v) => { done = true; value = v; }, (err) => { done = true; error = err ?? new Error("rejected"); });
  for (let i = 0; i < 2000 && !done; i++) await e.pump(3);
  if (!done) throw new Error("until: promise never settled");
  if (error) throw error;
  await e.pump();
  return value;
}
