// Protocol v2 plumbing (docs/ADAPTER_PROTOCOL_V2.md): engine boot identity, body
// sessions, read-only observations, and fenced native leases.
//
// The engine owns fences, tombstones, polling, and the single terminal per lease;
// this side only keeps the waiting handles. Handles live in process memory: a
// sidecar restart loses them, and the engine's later lease.update events are then
// ignored. A new boot_id from a core drops every handle fenced to its old boot.

import { randomUUID } from "node:crypto";
import {
  LEASE_TERMINAL_PHASES,
  type EventOf,
  type LeaseFence,
  type PlayerRef,
} from "./protocol.ts";
import type { ActionResult } from "./queue.ts";
import type { AdapterContext, Controller } from "./runtime.ts";

/** How long an observe/lease action may wait in the queue before it is dropped. */
export const V2_ACTION_TTL_MS = 10_000;
/** How long past that its action.result is still awaited. */
export const V2_RESULT_GRACE_MS = 20_000;
/**
 * A handle whose terminal never arrived is dropped this long after its fence
 * expiry. Engines emit the expiry terminal after expires_at_ms + their grace
 * (5 s by default), so this only fires when the engine went away.
 */
export const LEASE_LOST_AFTER_MS = 120_000;

// ---------- boot + sessions --------------------------------------------------

export interface BootState {
  boot_id: string | null;
  protocol: number;
  seen_at: number;
}

export interface SessionState {
  player: PlayerRef;
  online: boolean;
  generation: number;
  native_generation: number;
  observed_ms: number;
}

function bootState(ctx: AdapterContext): BootState {
  return ctx.state<BootState>("v2-boot", () => ({ boot_id: null, protocol: 1, seen_at: 0 }));
}

function sessions(ctx: AdapterContext): Map<number, SessionState> {
  return ctx.state("v2-sessions", () => new Map<number, SessionState>());
}

/** The core's current boot id (null until a v2 adapter.hello arrived). */
export function currentBoot(ctx: AdapterContext): string | null {
  return bootState(ctx).boot_id;
}

/** Latest actor.session for a body, or undefined. */
export function sessionOf(ctx: AdapterContext, guid: number): SessionState | undefined {
  return sessions(ctx).get(guid);
}

/**
 * A fence for `guid` from its latest online session: boot, generation, and native
 * generation. Returns null when the body is not known to be online in this boot.
 */
export function fenceFor(
  ctx: AdapterContext,
  guid: number,
  opts: { ttl_ms: number; snapshot?: string },
): LeaseFence | null {
  const boot = currentBoot(ctx);
  const session = sessionOf(ctx, guid);
  if (!boot || !session || !session.online) return null;
  return {
    boot_id: boot,
    guid,
    generation: session.generation,
    ...(session.native_generation > 0 ? { native_generation: session.native_generation } : {}),
    ...(opts.snapshot !== undefined ? { snapshot: opts.snapshot } : {}),
    expires_at_ms: ctx.now() + opts.ttl_ms,
  };
}

// ---------- observe ----------------------------------------------------------

export class AdapterActionError extends Error {
  constructor(
    readonly code: string,
    readonly data?: Record<string, unknown>,
  ) {
    super(code);
    this.name = "AdapterActionError";
  }
}

export type ObservationData = Record<string, Record<string, unknown>>;

/**
 * Ask the engine to run named readers on a body. Resolves with `{[kind]: object}`;
 * rejects with AdapterActionError (`actor_unavailable`, `stale_generation`,
 * `unknown_reader`, ..., or `timeout` when no result came back).
 */
export function observe(
  ctx: AdapterContext,
  guid: number,
  generation: number,
  kinds: readonly string[],
  params?: Record<string, unknown>,
): Promise<ObservationData> {
  return new Promise<ObservationData>((resolve, reject) => {
    ctx.emit(
      { kind: "soul.observe", guid, generation, kinds: [...kinds], ...(params ? { params } : {}) },
      {
        ttl_ms: V2_ACTION_TTL_MS,
        ack_ttl_ms: V2_RESULT_GRACE_MS,
        onResult(result) {
          if (result.ok) resolve((result.data ?? {}) as ObservationData);
          else reject(new AdapterActionError(result.error ?? "observe_failed", result.data));
        },
        onExpire() {
          reject(new AdapterActionError("timeout"));
        },
      },
    );
  });
}

// ---------- leases -----------------------------------------------------------

export type LeaseUpdate = EventOf<"lease.update">;

export interface LeaseAdmission {
  ok: boolean;
  /** Engine error: stale_boot, actor_unavailable, stale_generation, snapshot_mismatch, expired, duplicate_lease, native_denied, ... */
  error?: string;
  admitted: boolean;
  native_reason?: string;
  immediate?: boolean;
  data: Record<string, unknown>;
}

/**
 * Terminal outcome of a lease. Usually the engine's terminal lease.update; when the
 * engine never admitted the lease (or the handle was dropped) it is synthesized
 * with `synthetic: true`.
 */
export interface LeaseTerminal {
  lease_id: string;
  phase: string;
  reason?: string;
  receipt: Record<string, unknown>;
  observed_at_ms: number;
  synthetic: boolean;
  update?: LeaseUpdate;
}

export interface LeaseHandle {
  readonly lease_id: string;
  readonly adapter: string;
  readonly fence: LeaseFence;
  /** Resolves from the soul.lease.start action.result. `ok` means admitted, not done. */
  readonly admitted: Promise<LeaseAdmission>;
  /** Resolves exactly once with the terminal outcome. Never rejects. */
  readonly terminal: Promise<LeaseTerminal>;
  /** Latest phase seen (start: "starting"). */
  phase(): string;
  /** Non-terminal phase changes, in arrival order. */
  onUpdate(listener: (update: LeaseUpdate) => void): void;
  /** Ask for a further stage. Rejects with AdapterActionError (wrong_phase, ...). */
  step(step: string, params?: Record<string, unknown>, opts?: { ttl_ms?: number }): Promise<Record<string, unknown>>;
  /** Idempotent native cancel/revoke; the terminal still comes from the engine. */
  cancel(reason: string): void;
}

interface LeaseEntry {
  handle: LeaseHandle;
  boot_id: string;
  settle(terminal: LeaseTerminal): void;
  update(update: LeaseUpdate): void;
  settled: boolean;
}

function leaseTable(ctx: AdapterContext): Map<string, LeaseEntry> {
  return ctx.state("v2-leases", () => new Map<string, LeaseEntry>());
}

function synthetic(leaseId: string, phase: string, reason: string, at: number, receipt: Record<string, unknown> = {}): LeaseTerminal {
  return { lease_id: leaseId, phase, reason, receipt, observed_at_ms: at, synthetic: true };
}

export interface LeaseRequest {
  adapter: string;
  fence: LeaseFence;
  params?: Record<string, unknown>;
  /** Defaults to a fresh uuid; never reuse one (the engine tombstones it). */
  lease_id?: string;
}

/** Start a fenced native lease and return a handle that follows it to its terminal. */
export function lease(ctx: AdapterContext, request: LeaseRequest): LeaseHandle {
  const table = leaseTable(ctx);
  // Steps, cancels, and timeouts happen after this request was answered.
  const later = ctx.queued();
  sweepLeases(ctx);
  const leaseId = request.lease_id ?? randomUUID();
  const listeners: Array<(u: LeaseUpdate) => void> = [];
  let currentPhase = "starting";
  let settleTerminal!: (t: LeaseTerminal) => void;
  let settleAdmission!: (a: LeaseAdmission) => void;
  const terminal = new Promise<LeaseTerminal>((resolve) => (settleTerminal = resolve));
  const admitted = new Promise<LeaseAdmission>((resolve) => (settleAdmission = resolve));

  const entry: LeaseEntry = {
    boot_id: request.fence.boot_id,
    settled: false,
    handle: undefined as unknown as LeaseHandle,
    settle(t) {
      if (entry.settled) return;
      entry.settled = true;
      currentPhase = t.phase;
      table.delete(leaseId);
      settleTerminal(t);
    },
    update(u) {
      if (entry.settled) return;
      currentPhase = u.phase;
      if (u.terminal) {
        entry.settle({
          lease_id: u.lease_id,
          phase: u.phase,
          ...(u.reason !== undefined ? { reason: u.reason } : {}),
          receipt: u.receipt,
          observed_at_ms: u.observed_at_ms,
          synthetic: false,
          update: u,
        });
        return;
      }
      for (const listener of listeners) {
        try {
          listener(u);
        } catch (err) {
          console.error(`[adapter] lease ${leaseId} listener failed:`, err);
        }
      }
    },
  };

  const handle: LeaseHandle = {
    lease_id: leaseId,
    adapter: request.adapter,
    fence: request.fence,
    admitted,
    terminal,
    phase: () => currentPhase,
    onUpdate(listener) {
      listeners.push(listener);
    },
    step(step, params, opts) {
      return new Promise((resolve, reject) => {
        if (entry.settled) {
          reject(new AdapterActionError("lease_terminal"));
          return;
        }
        later.emit(
          {
            kind: "soul.lease.step",
            lease_id: leaseId,
            step,
            params: params ?? {},
            expires_at_ms: later.now() + (opts?.ttl_ms ?? V2_ACTION_TTL_MS),
          },
          {
            ttl_ms: opts?.ttl_ms ?? V2_ACTION_TTL_MS,
            ack_ttl_ms: V2_RESULT_GRACE_MS,
            onResult(result) {
              if (result.ok) resolve(result.data ?? {});
              else reject(new AdapterActionError(result.error ?? "step_failed", result.data));
            },
            onExpire() {
              reject(new AdapterActionError("timeout"));
            },
          },
        );
      });
    },
    cancel(reason) {
      if (entry.settled) return;
      later.emit({ kind: "soul.lease.cancel", lease_id: leaseId, reason: reason.slice(0, 200) });
    },
  };
  entry.handle = handle;

  const boot = currentBoot(ctx);
  if (boot !== null && boot !== request.fence.boot_id) {
    settleAdmission({ ok: false, error: "stale_boot", admitted: false, data: {} });
    entry.settle(synthetic(leaseId, "denied", "stale_boot", ctx.now()));
    return handle;
  }
  table.set(leaseId, entry);

  const onStart = (result: ActionResult) => {
    const data = result.data ?? {};
    const admittedFlag = result.ok && data.admitted !== false;
    settleAdmission({
      ok: result.ok,
      ...(result.error !== undefined ? { error: result.error } : {}),
      admitted: admittedFlag,
      ...(typeof data.native_reason === "string" ? { native_reason: data.native_reason } : {}),
      ...(typeof data.immediate === "boolean" ? { immediate: data.immediate } : {}),
      data,
    });
    if (!result.ok) {
      // Not admitted: no native work exists. A native_denied start also gets an
      // engine terminal (phase denied); whichever arrives first wins.
      entry.settle(synthetic(leaseId, "denied", result.error ?? "not_admitted", ctx.now(), data));
    } else if (currentPhase === "starting") {
      currentPhase = "admitted";
    }
  };

  ctx.emit(
    {
      kind: "soul.lease.start",
      lease_id: leaseId,
      adapter: request.adapter,
      fence: request.fence,
      params: request.params ?? {},
    },
    {
      ttl_ms: V2_ACTION_TTL_MS,
        ack_ttl_ms: V2_RESULT_GRACE_MS,
      onResult: onStart,
      onExpire() {
        settleAdmission({ ok: false, error: "timeout", admitted: false, data: {} });
        // The start may still have reached the engine; ask it to drop the lease.
        later.emit({ kind: "soul.lease.cancel", lease_id: leaseId, reason: "start_unacknowledged" });
        entry.settle(synthetic(leaseId, "revoked", "start_unacknowledged", later.now()));
      },
    },
  );
  return handle;
}

/** Open lease handles for this core (diagnostics and tests). */
export function openLeases(ctx: AdapterContext): LeaseHandle[] {
  return [...leaseTable(ctx).values()].map((e) => e.handle);
}

function sweepLeases(ctx: AdapterContext): void {
  const now = ctx.now();
  for (const entry of [...leaseTable(ctx).values()]) {
    if (now > entry.handle.fence.expires_at_ms + LEASE_LOST_AFTER_MS) {
      entry.settle(synthetic(entry.handle.lease_id, "expired", "terminal_lost", now));
    }
  }
}

function dropOtherBoots(ctx: AdapterContext, bootId: string): void {
  const now = ctx.now();
  for (const entry of [...leaseTable(ctx).values()]) {
    if (entry.boot_id !== bootId) entry.settle(synthetic(entry.handle.lease_id, "revoked", "stale_boot", now));
  }
}

const TERMINAL = new Set<string>(LEASE_TERMINAL_PHASES);

/** Whether a lease phase name is one of the protocol's terminal phases. */
export function isTerminalPhase(phase: string): boolean {
  return TERMINAL.has(phase);
}

// ---------- controller -------------------------------------------------------

const V2_KINDS = ["adapter.hello", "actor.session", "lease.update", "world.snapshot"] as const;

/** Adapter plumbing (always on): tracks boots and sessions, routes lease.update. */
export const v2Controller: Controller<(typeof V2_KINDS)[number]> = {
  name: "protocol-v2",
  kinds: V2_KINDS,
  handle(ctx, event) {
    switch (event.kind) {
      case "adapter.hello": {
        if (!event.boot_id) return;
        const boot = bootState(ctx);
        if (boot.boot_id !== event.boot_id) {
          boot.boot_id = event.boot_id;
          sessions(ctx).clear();
          dropOtherBoots(ctx, event.boot_id);
        }
        boot.protocol = event.protocol ?? 1;
        boot.seen_at = ctx.now();
        return;
      }
      case "actor.session": {
        const table = sessions(ctx);
        const prior = table.get(event.player.guid);
        // Ignore an older generation's late report.
        if (prior && prior.generation > event.generation) return;
        table.set(event.player.guid, {
          player: event.player,
          online: event.online,
          generation: event.generation,
          native_generation: event.native_generation,
          observed_ms: event.observed_ms,
        });
        if (table.size > 20_000) {
          for (const [guid, s] of table) if (!s.online) table.delete(guid);
        }
        return;
      }
      case "lease.update": {
        const entry = leaseTable(ctx).get(event.lease_id);
        // Unknown: started before a sidecar restart, or already settled. Ignore.
        if (entry) entry.update(event);
        return;
      }
      case "world.snapshot":
        sweepLeases(ctx);
        return;
    }
  },
};
