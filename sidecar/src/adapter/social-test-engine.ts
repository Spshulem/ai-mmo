// Test engine for the social / public chat / social callout controllers: drives an
// AdapterRuntime like a v2 engine would. Observations are answered by reader
// functions, acked actions by responders, feature routes are stubs (optionally
// held until the test releases them), and ctx.sleep timers fire only on request.

import { Hono } from "hono";
import { createAdapterRuntime } from "./controllers/index.ts";
import { featureRoutes } from "./feature-routes.ts";
import type { ActionBody, QueuedAction } from "./protocol.ts";
import type { AdapterContext, AdapterRuntime } from "./runtime.ts";

export const TEST_BOOT = "6f1c2a4e-8d3b-4c5a-9e7f-0a1b2c3d4e5f";

export type Reader = (guid: number, params: Record<string, unknown>) => Record<string, unknown>;
export type Reply = { ok: boolean; data?: Record<string, unknown>; error?: string };
export type Responder = (action: ActionBody) => Reply;
export interface RouteCall { path: string; body: Record<string, unknown> }
export type RouteReply = (body: Record<string, unknown>) => { status?: number; json: unknown } | Promise<{ status?: number; json: unknown }>;

export class SocialEngine {
  readonly runtime: AdapterRuntime;
  readonly actions: ActionBody[] = [];
  readonly timers: Array<{ ms: number; fire: () => void }> = [];
  readonly calls: RouteCall[] = [];
  readers: Record<string, Reader> = {};
  responders: Partial<Record<ActionBody["kind"], Responder>> = {};
  routes: Record<string, RouteReply> = {};
  /** Values handed out by ctx.random(), in order; 0 once exhausted. */
  randoms: number[] = [];
  private t = 1_700_000_000_000;
  private probe: AdapterContext | null = null;

  constructor(readonly features?: string[]) {
    this.runtime = createAdapterRuntime({
      clock: () => this.t,
      random: () => this.randoms.shift() ?? 0,
      sleep: (ms) => new Promise<void>((resolve) => { this.timers.push({ ms, fire: resolve }); }),
    });
    this.runtime.register({
      name: "test-probe",
      kinds: ["player.command"],
      handle: (ctx) => {
        ctx.background("probe", async (bg) => { this.probe = bg; });
      },
    });
    const route = new Hono();
    route.post("/*", async (c) => {
      const body = (await c.req.json()) as Record<string, unknown>;
      this.calls.push({ path: c.req.path, body });
      const reply = this.routes[c.req.path];
      if (!reply) return c.json({ error: "not stubbed" }, 404);
      const r = await reply(body);
      return c.json(r.json as object, (r.status ?? 200) as 200);
    });
    featureRoutes.playerbot = route;
  }

  now(): number {
    return this.t;
  }

  advance(ms: number): void {
    this.t += ms;
  }

  /** A background context of this runtime (state is shared per core). */
  async ctx(): Promise<AdapterContext> {
    await this.runtime.dispatch("forever", [{ kind: "player.command", player: { guid: 1, name: "Probe" }, text: ".probe" }], this.features);
    await this.pump();
    return this.probe!;
  }

  async hello(): Promise<void> {
    await this.send([{ kind: "adapter.hello", adapter_version: 1, protocol: 2, boot_id: TEST_BOOT }]);
  }

  async snapshot(humans: object[], bots: object[]): Promise<void> {
    await this.send([{ kind: "world.snapshot", humans, bots, creatures: [] }]);
  }

  async send(events: unknown[]): Promise<void> {
    const res = await this.runtime.dispatch("forever", events, this.features);
    await this.handle(res.actions);
    await this.pump();
  }

  /** Fire every pending timer once, advancing the clock by each one's delay. */
  async fireAll(): Promise<number> {
    const due = this.timers.splice(0);
    for (const t of due) {
      this.t += t.ms;
      t.fire();
      await this.pump();
    }
    return due.length;
  }

  /** Fire the pending timers of exactly `ms`. */
  async fire(ms: number): Promise<void> {
    const due = this.timers.filter((t) => t.ms === ms);
    for (const t of due) this.timers.splice(this.timers.indexOf(t), 1);
    this.t += ms;
    for (const t of due) t.fire();
    await this.pump();
  }

  of<K extends ActionBody["kind"]>(kind: K): Array<Extract<ActionBody, { kind: K }>> {
    return this.actions.filter((a) => a.kind === kind) as Array<Extract<ActionBody, { kind: K }>>;
  }

  routeCalls(path: string): RouteCall[] {
    return this.calls.filter((c) => c.path === path);
  }

  async pump(): Promise<void> {
    let idle = 0;
    for (let i = 0; i < 500 && idle < 8; i++) {
      await new Promise((r) => setTimeout(r, 0));
      const drained = this.runtime.drain("forever", 64);
      if (drained.length === 0) {
        idle += 1;
        continue;
      }
      idle = 0;
      await this.handle(drained);
    }
  }

  private async handle(list: QueuedAction[]): Promise<void> {
    const results: Array<{ id: string; reply: Reply }> = [];
    for (const q of list) {
      this.actions.push(q.action);
      const a = q.action;
      if (a.kind === "soul.observe") {
        const data: Record<string, unknown> = {};
        let error: string | undefined;
        for (const kind of a.kinds) {
          const reader = this.readers[kind];
          if (!reader) { error = "unknown_reader"; break; }
          data[kind] = reader(a.guid, a.params ?? {});
        }
        results.push({ id: q.id, reply: error ? { ok: false, error } : { ok: true, data } });
      } else if (q.ack) {
        const responder = this.responders[a.kind];
        results.push({ id: q.id, reply: responder ? responder(a) : { ok: true } });
      }
    }
    for (const r of results) {
      await this.runtime.dispatch("forever", [{ kind: "action.result", action_id: r.id, ...r.reply }], this.features);
    }
  }
}

/** A promise the test resolves later (held route replies). */
export function deferred<T>(): { promise: Promise<T>; resolve: (v: T) => void } {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}
