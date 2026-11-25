// 31_rendezvous_send.lua, 32_rendezvous_dispatch.lua and 34_meeting_dispatch.lua on protocol v2.
//
// The send consumes a fresh authenticated dispatch authorization, rechecks both bodies' native readiness, claims the
// one-shot marker before either leg, then starts ONE `rendezvous_pair` lease whose admission installs both legs in a
// single world-thread call (3.3.5 Player:StartRendezvousPair). The engine then observes and drives the legs; only the
// later pair observations prove travel and arrival.

import type { AdapterContext } from "../runtime.ts";
import { fenceFor, lease, type LeaseHandle } from "../v2.ts";
import {
  capture, copy, env, equal, int, markers, matches, MAX_SAFE, MAX_U32, osMs, post, read, record, resolve, sessions, uuidLike,
  type Actor, type Json,
} from "./common.ts";

/** The pair lease outlives its legs' 300 s horizon by the watch's grace (34_rendezvous_watch.lua: 310 s). */
export const PAIR_LEASE_MS = 310_000;

interface SendState {
  used: boolean;
  dynamicCount: number;
  dynamicAttempted: Set<string>;
  /** The started pair lease of each operation (the material trade handoff ends its holds). */
  pairs: Map<string, LeaseHandle>;
}

export function sendState(ctx: AdapterContext): SendState {
  return ctx.state<SendState>("meetings-send", () => ({ used: false, dynamicCount: 0, dynamicAttempted: new Set(), pairs: new Map() }));
}

export type SendOutcome = [submitted: boolean, outcome: string];

async function send(ctx: AdapterContext, first: number, second: number, expected: unknown, reply: unknown, dynamic: boolean): Promise<SendOutcome> {
  const F = sendState(ctx);
  const boot = sessions.boot(ctx);
  if ((!dynamic && F.used) || !boot || !env.evidence() || !record(expected) || !record(reply) || reply.command_authorized !== true ||
    reply.duplicate !== false || reply.state !== "indeterminate" || reply.version !== 3) return [false, "not_authorized"];
  const d = reply.dispatch;
  let operation: string, spawn: number;
  let actors: Actor[];
  try {
    if (!record(d) || !uuidLike(d.operation_id) || d.operation_id !== expected.operation_id || !equal(d.scope, expected.scope)) throw 0;
    const s = d.scope;
    operation = d.operation_id;
    spawn = s.terms.meeting.spawn_id;
    if (!(dynamic ? env.dynamicFlag() && operation === s.commitment_id : operation === env.trial())) throw 0;
    if (dynamic && (F.dynamicAttempted.has(operation) || F.dynamicCount >= 1000)) throw 0;
    if (!uuidLike(s.commitment_id) || !uuidLike(s.boot_id) || s.boot_id !== boot || s.terms.kind !== "rendezvous" ||
      !int(spawn, 1, MAX_U32) || !int(d.issued_ms, 1, MAX_SAFE) || !int(d.expires_ms, d.issued_ms + 1, d.issued_ms + 300000) ||
      d.expires_ms !== expected.expires_ms) throw 0;
    const now = osMs(ctx);
    // Conservative deadline: never send during the final fractional second.
    if (!(d.issued_ms < now + 1000 && now + 1000 < d.expires_ms)) throw 0;
    actors = [s.supplier, s.recipient];
    if (first === second || actors[0]!.soul_id === actors[1]!.soul_id || actors[0]!.character_guid === actors[1]!.character_guid) throw 0;
    for (const [i, guid] of [first, second].entries()) {
      if (!(await matches(ctx, guid, actors[i]!))) throw 0;
      const r = await read(ctx, guid, "rendezvous_readiness", { operation_id: operation, spawn_id: spawn });
      const readiness = r?.sample;
      if (!record(readiness) || readiness.operation_id !== operation || readiness.character_guid !== actors[i]!.character_guid ||
        readiness.eligible !== true || readiness.attempted !== false || !equal(readiness.meeting, s.terms.meeting)) throw 0;
    }
    if (sessions.boot(ctx) !== s.boot_id) throw 0;
    for (const [i, guid] of [first, second].entries()) if (!(await matches(ctx, guid, actors[i]!, { enrolled: false, kind: false }))) throw 0;
  } catch {
    return [false, "preflight_rejected"];
  }
  if ((!dynamic && F.used) || (dynamic && F.dynamicAttempted.has(operation))) return [false, "preflight_rejected"];
  // Claim before either leg. A crash between actors cannot rearm this pair (UUID validated above).
  if (!markers.claim(`ai-mmo-rendezvous-${operation}`)) return [false, "attempt_claim_unavailable"];
  if (dynamic) {
    F.dynamicAttempted.add(operation);
    F.dynamicCount += 1;
  } else F.used = true;
  const later = ctx.queued();
  const fence = fenceFor(later, first, { ttl_ms: PAIR_LEASE_MS });
  if (!fence || fence.generation !== actors[0]!.generation) return [true, "native_indeterminate"];
  const handle = lease(later, { adapter: "rendezvous_pair", fence,
    params: { peer: second, peer_generation: actors[1]!.generation, operation_id: operation, spawn_id: spawn } });
  F.pairs.set(operation, handle);
  handle.terminal.then(() => { if (F.pairs.get(operation) === handle) F.pairs.delete(operation); });
  const admission = await handle.admitted;
  if (!admission.ok || !admission.admitted) return [true, "native_indeterminate"];
  // Native observations still must prove both travel legs and arrival.
  return [true, "commands_submitted"];
}

/** F.send: the operator trial's dispatch. */
export function sendRendezvous(ctx: AdapterContext, first: number, second: number, expected: unknown, reply: unknown) {
  return send(ctx, first, second, expected, reply, false);
}

/** F.sendDiscovered: a discovered meeting's dispatch. */
export function sendDiscoveredRendezvous(ctx: AdapterContext, first: number, second: number, expected: unknown, reply: unknown) {
  return send(ctx, first, second, expected, reply, true);
}

// ---------- 32_rendezvous_dispatch.lua / 34_meeting_dispatch.lua ---------------------------------

interface DispatchState {
  used: boolean;
  busy: boolean;
  active: number;
  count: number;
  attempted: Set<string>;
}

function dispatchState(ctx: AdapterContext): DispatchState {
  return ctx.state<DispatchState>("meetings-dispatch", () => ({ used: false, busy: false, active: 0, count: 0, attempted: new Set() }));
}

/**
 * The operator trial's one bounded dispatch request (32_rendezvous_dispatch.lua F.start). false = preflight rejected;
 * else the outcome: commands_submitted | native_indeterminate | dispatch_rejected | dispatch_unconfirmed | actor_changed |
 * attempt_claim_unavailable.
 */
export async function startRendezvousDispatch(ctx: AdapterContext, first: number, second: number, expected: unknown,
  operation: unknown): Promise<false | string> {
  const F = dispatchState(ctx);
  const boot = sessions.boot(ctx);
  if (F.used || F.busy || !boot || !env.evidence()) return false;
  let frozen: Json, op: Json;
  let refs: ReturnType<typeof capture>[];
  try {
    frozen = copy(expected);
    op = copy(operation);
    if (!(op.action === "dispatch" && op.operation_id === frozen.operation_id && op.operation_id === env.trial() &&
      op.commitment_id === frozen.scope.commitment_id && op.expected_version === 2 && frozen.scope.boot_id === boot)) return false;
    if (first === second || !sessions.confirmed(ctx, first) || !sessions.confirmed(ctx, second)) return false;
    for (const [i, guid] of [first, second].entries()) {
      const a = i === 0 ? frozen.scope.supplier : frozen.scope.recipient;
      if (!(await matches(ctx, guid, a, { enrolled: false, kind: false }))) return false;
    }
    refs = [capture(ctx, first), capture(ctx, second)];
    if (!refs[0] || !refs[1]) return false;
  } catch {
    return false;
  }
  if (F.used || F.busy) return false;
  // Only refs and copied values are kept below, never live bodies.
  F.used = true;
  F.busy = true;
  try {
    const r = await post("/native/rendezvous/dispatch", op);
    if (r.status !== 200 || !r.json) return "dispatch_unconfirmed";
    const a = resolve(ctx, refs[0]), b = resolve(ctx, refs[1]);
    if (!a || !b) return "actor_changed";
    try {
      const [attempted, outcome] = await sendRendezvous(ctx, a, b, frozen, r.json);
      return outcome || (attempted ? "native_indeterminate" : "dispatch_rejected");
    } catch {
      return "native_indeterminate";
    }
  } finally {
    F.busy = false;
  }
}

/**
 * One dispatch attempt per discovered plan (34_meeting_dispatch.lua F.start). The server re-resolves the stored scope
 * and choices transactionally; the sender owns the persistent native claim.
 */
export async function startMeetingDispatch(ctx: AdapterContext, first: number, second: number, expected: unknown,
  operation: unknown): Promise<false | string> {
  const F = dispatchState(ctx);
  const boot = sessions.boot(ctx);
  if (!env.dynamic() || !boot || F.active >= 20 || F.count >= 1000) return false;
  let frozen: Json, op: Json, key: string;
  let refs: ReturnType<typeof capture>[];
  try {
    frozen = copy(expected);
    op = copy(operation);
    key = frozen.operation_id;
    if (!(typeof key === "string" && op.action === "dispatch" && op.operation_id === key && key === frozen.scope.commitment_id &&
      op.commitment_id === key && op.expected_version === 2 && frozen.scope.boot_id === boot && !F.attempted.has(key))) return false;
    if (first === second || !sessions.confirmed(ctx, first) || !sessions.confirmed(ctx, second)) return false;
    for (const [i, guid] of [first, second].entries()) {
      const a = i === 0 ? frozen.scope.supplier : frozen.scope.recipient;
      if (!(await matches(ctx, guid, a, { enrolled: false, kind: false }))) return false;
    }
    refs = [capture(ctx, first), capture(ctx, second)];
    if (!refs[0] || !refs[1]) return false;
  } catch {
    return false;
  }
  if (F.attempted.has(key)) return false;
  F.attempted.add(key);
  F.active += 1;
  F.count += 1;
  try {
    const r = await post("/native/meeting-rendezvous/dispatch", op);
    if (r.status !== 200 || !r.json) return "dispatch_unconfirmed";
    const a = resolve(ctx, refs[0]), b = resolve(ctx, refs[1]);
    if (!a || !b || sessions.boot(ctx) !== frozen.scope.boot_id) return "actor_changed";
    try {
      const [submitted, outcome] = await sendDiscoveredRendezvous(ctx, a, b, frozen, r.json);
      return outcome || (submitted ? "native_indeterminate" : "dispatch_rejected");
    } catch {
      return "native_indeterminate";
    }
  } finally {
    F.active -= 1;
  }
}
