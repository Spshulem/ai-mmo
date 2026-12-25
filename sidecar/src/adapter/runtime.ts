// Dispatches adapter events to feature controllers. A controller handles a few
// event kinds and answers with actions: actions emitted while the event is being
// handled return in the same HTTP response; actions emitted from background work
// (model calls) go to the poll queue.

import type { Hono } from "hono";
import {
  AdapterEventSchema,
  type ActionBody,
  type AdapterEvent,
  type AdapterEventKind,
  type Core,
  type EventOf,
  type QueuedAction,
} from "./protocol.ts";
import { ActionQueue, type EmitOptions } from "./queue.ts";

export interface AdapterContext {
  readonly core: Core;
  /** Queue an action. Returns its id. */
  emit(action: ActionBody, opts?: EmitOptions): string;
  /** Run slow work after the response; its actions go to the poll queue. */
  background(label: string, work: (ctx: AdapterContext) => Promise<void>): void;
  /** Per-core, per-controller scratch state that lives for the process. */
  state<T>(key: string, init: () => T): T;
  now(): number;
  /** Uniform [0, 1). Injectable so controller tests are deterministic. */
  random(): number;
  /** Wait inside background work (verification backoff, staggers). */
  sleep(ms: number): Promise<void>;
  /** Whether this core hands `feature` to the sidecar. */
  has(feature: string): boolean;
  /**
   * A context whose emits always go to the poll queue. Use it for actions sent
   * after the current request has been answered (lease steps, timers).
   */
  queued(): AdapterContext;
}

export interface RuntimeOptions {
  clock?: () => number;
  random?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export interface Controller<K extends AdapterEventKind = AdapterEventKind> {
  name: string;
  /** Feature this controller implements; omitted for adapter plumbing that always runs. */
  feature?: string;
  kinds: readonly K[];
  handle(ctx: AdapterContext, event: EventOf<K>): void | Promise<void>;
}

export interface DispatchResult {
  accepted: number;
  rejected: number;
  actions: QueuedAction[];
}

export class AdapterRuntime {
  readonly queue: ActionQueue;
  private readonly controllers: Controller[] = [];
  private readonly coreState = new Map<string, unknown>();
  private readonly inflight = new Set<Promise<void>>();
  private readonly features = new Map<Core, Set<string>>();

  private readonly clock: () => number;
  private readonly rng: () => number;
  private readonly wait: (ms: number) => Promise<void>;

  constructor(options: RuntimeOptions = {}) {
    this.clock = options.clock ?? Date.now;
    this.rng = options.random ?? Math.random;
    this.wait = options.sleep ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    this.queue = new ActionQueue(this.clock);
  }

  register<K extends AdapterEventKind>(controller: Controller<K>): this {
    this.controllers.push(controller as unknown as Controller);
    return this;
  }

  async dispatch(core: Core, rawEvents: unknown[], features?: readonly string[]): Promise<DispatchResult> {
    if (features) this.features.set(core, new Set(features));
    const immediate: QueuedAction[] = [];
    let accepted = 0;
    let rejected = 0;
    for (const raw of rawEvents) {
      const parsed = AdapterEventSchema.safeParse(raw);
      if (!parsed.success) {
        rejected += 1;
        continue;
      }
      accepted += 1;
      await this.handleOne(core, parsed.data, immediate);
    }
    return { accepted, rejected, actions: immediate };
  }

  /** A context for work started outside an events request (its emits go to the poll queue). */
  contextFor(core: Core): AdapterContext {
    return this.context(core, null);
  }

  drain(core: Core, max: number): QueuedAction[] {
    this.queue.sweepAcks();
    return this.queue.drain(core, max);
  }

  /** Test helper: wait for all background work started so far. */
  async settle(): Promise<void> {
    while (this.inflight.size > 0) {
      await Promise.allSettled([...this.inflight]);
    }
  }

  private async handleOne(core: Core, event: AdapterEvent, sink: QueuedAction[]): Promise<void> {
    if (event.kind === "action.result") {
      try {
        await this.queue.resolve(core, event.action_id, {
          ok: event.ok,
          error: event.error,
          data: event.data,
        }, this.context(core, sink));
      } catch (err) {
        console.error(`[adapter] action.result handler failed for ${event.action_id}:`, err);
      }
      return;
    }
    const ctx = this.context(core, sink);
    for (const controller of this.controllers) {
      if (!controller.kinds.includes(event.kind)) continue;
      if (controller.feature && !ctx.has(controller.feature)) continue;
      try {
        await controller.handle(ctx, event as never);
      } catch (err) {
        console.error(`[adapter] ${controller.name} failed on ${event.kind}:`, err);
      }
    }
  }

  private context(core: Core, sink: QueuedAction[] | null): AdapterContext {
    const runtime = this;
    return {
      core,
      emit(action, opts) {
        const queued = runtime.queue.build(core, action, opts);
        if (sink) sink.push(queued);
        else runtime.queue.push(core, queued);
        return queued.id;
      },
      background(label, work) {
        const task = work(runtime.context(core, null))
          .catch((err) => console.error(`[adapter] background ${label} failed:`, err))
          .finally(() => runtime.inflight.delete(task));
        runtime.inflight.add(task);
      },
      state<T>(key: string, init: () => T): T {
        const k = `${core}:${key}`;
        if (!runtime.coreState.has(k)) runtime.coreState.set(k, init());
        return runtime.coreState.get(k) as T;
      },
      now: runtime.clock,
      random: runtime.rng,
      sleep: runtime.wait,
      has(feature) {
        const owned = runtime.features.get(core);
        return !owned || owned.has(feature);
      },
      queued() {
        return runtime.context(core, null);
      },
    };
  }
}

/** Call a mounted feature route in-process, bypassing HTTP and auth. A null body sends a GET. */
export async function callRoute<T = Record<string, unknown>>(
  route: Hono,
  path: string,
  body: unknown,
): Promise<{ status: number; json: T | null }> {
  const res = await route.request(
    path,
    body === null
      ? { method: "GET" }
      : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
  );
  let json: T | null = null;
  try {
    json = (await res.json()) as T;
  } catch {
    json = null;
  }
  return { status: res.status, json };
}
