// In-memory action queue and ack registry, one lane per core. Actions expire so a
// stalled adapter never replays stale chat or movement when it comes back.

import { randomUUID } from "node:crypto";
import type { ActionBody, Core, QueuedAction } from "./protocol.ts";
import type { AdapterContext } from "./runtime.ts";

export const DEFAULT_ACTION_TTL_MS = 30_000;
const MAX_QUEUE_PER_CORE = 2_000;
const ACK_TTL_MS = 120_000;

export interface EmitOptions {
  delay_ms?: number;
  ttl_ms?: number;
  /**
   * Called when the engine reports `action.result` for this action. Emit follow-up
   * actions through the `ctx` passed here; the emitting context may be long gone.
   */
  onResult?: (result: ActionResult, ctx: AdapterContext) => void | Promise<void>;
  /** Called once if no result arrives before the ack registry forgets the action. */
  onExpire?: () => void;
  /** How long after the action's own expiry a result is still awaited (default 120 s). */
  ack_ttl_ms?: number;
}

export interface ActionResult {
  ok: boolean;
  error?: string;
  data?: Record<string, unknown>;
}

interface PendingAck {
  core: Core;
  expires_at: number;
  onResult: NonNullable<EmitOptions["onResult"]>;
  onExpire?: () => void;
}

export class ActionQueue {
  private readonly lanes = new Map<Core, QueuedAction[]>();
  private readonly acks = new Map<string, PendingAck>();
  private dropped = 0;

  constructor(private readonly now: () => number = Date.now) {}

  build(core: Core, action: ActionBody, opts: EmitOptions = {}): QueuedAction {
    const id = randomUUID();
    const delay = Math.max(0, Math.round(opts.delay_ms ?? 0));
    const queued: QueuedAction = {
      id,
      expires_at: this.now() + delay + (opts.ttl_ms ?? DEFAULT_ACTION_TTL_MS),
      action,
      ...(delay > 0 ? { delay_ms: delay } : {}),
      ...(opts.onResult ? { ack: true } : {}),
    };
    if (opts.onResult) {
      this.acks.set(id, {
        core,
        expires_at: queued.expires_at + (opts.ack_ttl_ms ?? ACK_TTL_MS),
        onResult: opts.onResult,
        ...(opts.onExpire ? { onExpire: opts.onExpire } : {}),
      });
    }
    return queued;
  }

  push(core: Core, queued: QueuedAction): void {
    const lane = this.lanes.get(core) ?? [];
    lane.push(queued);
    if (lane.length > MAX_QUEUE_PER_CORE) {
      const overflow = lane.splice(0, lane.length - MAX_QUEUE_PER_CORE);
      for (const q of overflow) this.forget(q.id);
      this.dropped += overflow.length;
    }
    this.lanes.set(core, lane);
  }

  drain(core: Core, max: number): QueuedAction[] {
    const lane = this.lanes.get(core);
    if (!lane || lane.length === 0) return [];
    const now = this.now();
    const out: QueuedAction[] = [];
    while (lane.length > 0 && out.length < max) {
      const next = lane.shift()!;
      if (next.expires_at <= now) {
        this.forget(next.id);
        this.dropped += 1;
        continue;
      }
      out.push(next);
    }
    return out;
  }

  async resolve(core: Core, actionId: string, result: ActionResult, ctx: AdapterContext): Promise<boolean> {
    const pending = this.acks.get(actionId);
    if (!pending || pending.core !== core) return false;
    this.acks.delete(actionId);
    await pending.onResult(result, ctx);
    return true;
  }

  sweepAcks(): void {
    const now = this.now();
    for (const [id, ack] of this.acks) {
      if (ack.expires_at <= now) this.forget(id);
    }
  }

  /** Drop a pending ack without a result, telling its waiter. */
  private forget(id: string): void {
    const ack = this.acks.get(id);
    if (!ack) return;
    this.acks.delete(id);
    try {
      ack.onExpire?.();
    } catch (err) {
      console.error(`[adapter] ack expiry handler failed for ${id}:`, err);
    }
  }

  stats(core: Core): { queued: number; pending_acks: number; dropped: number } {
    let pending = 0;
    for (const ack of this.acks.values()) if (ack.core === core) pending += 1;
    return { queued: this.lanes.get(core)?.length ?? 0, pending_acks: pending, dropped: this.dropped };
  }
}
