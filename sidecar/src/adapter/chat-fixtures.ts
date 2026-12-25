// Test fixture for the chat family controllers: an AdapterRuntime driven like
// an engine would drive it. Observations are answered by reader functions, acked
// actions by responders, sidecar routes are stubs, and timers (ctx.sleep) fire
// only when the test says so.

import { Hono } from "hono";
import { createAdapterRuntime } from "./controllers/index.ts";
import { featureRoutes } from "./feature-routes.ts";
import type { ActionBody, Core, QueuedAction } from "./protocol.ts";
import type { AdapterRuntime } from "./runtime.ts";

export const BOOT = "6f1c2a4e-8d3b-4c5a-9e7f-0a1b2c3d4e5f";

export type Reader = (guid: number, params: Record<string, unknown>) => Record<string, unknown> | string;
export type Responder = (action: ActionBody) => { ok: boolean; data?: Record<string, unknown>; error?: string } | "hold";
export type RouteReply = (body: Record<string, unknown>) => unknown | Promise<unknown>;

export interface Call {
  route: string;
  path: string;
  body: Record<string, unknown>;
}

/** Reply with an explicit status: `{ status, json }`. */
export function status(code: number, json: unknown = {}): { __status: number; json: unknown } {
  return { __status: code, json };
}

export function stub(name: keyof typeof featureRoutes, calls: Call[], replies: Record<string, RouteReply>): void {
  const route = new Hono();
  route.post("/*", async (c) => {
    const body = (await c.req.json()) as Record<string, unknown>;
    calls.push({ route: name, path: c.req.path, body });
    const reply = replies[c.req.path];
    if (!reply) return c.json({ error: "not stubbed" }, 404);
    const value = await reply(body);
    if (value && typeof value === "object" && "__status" in value) {
      const v = value as { __status: number; json: unknown };
      return c.json(v.json as object, v.__status as 200);
    }
    return c.json(value as object);
  });
  featureRoutes[name] = route;
}

export interface Timer {
  ms: number;
  fire(): void;
}

export class ChatEngine {
  readonly runtime: AdapterRuntime;
  readonly actions: ActionBody[] = [];
  readonly observes: Array<{ guid: number; kinds: string[]; params: Record<string, unknown> }> = [];
  readonly timers: Timer[] = [];
  readers: Record<string, Reader> = {};
  responders: Partial<Record<ActionBody["kind"], Responder>> = {};
  private held: QueuedAction[] = [];
  private t = 1_700_000_000_000;

  constructor(readonly core: Core = "forever", readonly features: string[] | undefined = ["bot_chat", "group"]) {
    this.runtime = createAdapterRuntime({
      clock: () => this.t,
      random: () => 0,
      sleep: (ms) => new Promise<void>((resolve) => { this.timers.push({ ms, fire: resolve }); }),
    });
  }

  now(): number {
    return this.t;
  }

  advance(ms: number): void {
    this.t += ms;
  }

  /** Fire (once) every pending timer of exactly `ms`. */
  async fire(ms: number): Promise<void> {
    const due = this.timers.filter((t) => t.ms === ms);
    for (const t of due) this.timers.splice(this.timers.indexOf(t), 1);
    for (const t of due) t.fire();
    await this.pump();
  }

  async send(events: unknown[]): Promise<void> {
    const res = await this.runtime.dispatch(this.core, events, this.features);
    await this.handle(res.actions);
    await this.pump();
  }

  /** Answer actions held by a "hold" responder, now with `reply`. */
  async release(kind: ActionBody["kind"], reply: { ok: boolean; data?: Record<string, unknown>; error?: string }): Promise<void> {
    const due = this.held.filter((q) => q.action.kind === kind);
    this.held = this.held.filter((q) => q.action.kind !== kind);
    for (const q of due) await this.result(q.id, reply);
    await this.pump();
  }

  of<K extends ActionBody["kind"]>(kind: K): Array<Extract<ActionBody, { kind: K }>> {
    return this.actions.filter((a) => a.kind === kind) as Array<Extract<ActionBody, { kind: K }>>;
  }

  /** Speech visible to players, in order: whispers, says, directed chat, system lines. */
  lines(): string[] {
    return this.actions.flatMap((a) =>
      a.kind === "bot.whisper" || a.kind === "bot.say" || a.kind === "bot.directed_chat" || a.kind === "player.message" ? [a.text] : []);
  }

  async pump(): Promise<void> {
    let idle = 0;
    for (let i = 0; i < 400 && idle < 6; i++) {
      await new Promise((r) => setTimeout(r, 0));
      const drained = this.runtime.drain(this.core, 64);
      if (drained.length === 0) {
        idle += 1;
        continue;
      }
      idle = 0;
      await this.handle(drained);
    }
  }

  private async result(id: string, reply: { ok: boolean; data?: Record<string, unknown>; error?: string }): Promise<void> {
    await this.runtime.dispatch(this.core, [{ kind: "action.result", action_id: id, ...reply }], this.features);
  }

  private async handle(queued: QueuedAction[]): Promise<void> {
    for (const q of queued) {
      const action = q.action;
      if (action.kind === "soul.observe") {
        const params = (action.params ?? {}) as Record<string, unknown>;
        this.observes.push({ guid: action.guid, kinds: action.kinds, params });
        const data: Record<string, unknown> = {};
        let error: string | null = null;
        for (const kind of action.kinds) {
          const reader = this.readers[kind];
          const value = reader ? reader(action.guid, params) : "unknown_reader";
          if (typeof value === "string") error = value;
          else data[kind] = value;
        }
        await this.result(q.id, error ? { ok: false, error } : { ok: true, data });
        continue;
      }
      this.actions.push(action);
      if (!q.ack) continue;
      const responder = this.responders[action.kind];
      const reply = responder ? responder(action) : { ok: true };
      if (reply === "hold") this.held.push(q);
      else await this.result(q.id, reply);
    }
  }
}
