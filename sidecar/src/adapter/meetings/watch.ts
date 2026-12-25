// 34_rendezvous_watch.lua and 36_meeting_watch.lua on protocol v2: bounded per-second observation after dispatch, no
// movement or trade commands. At the plan's expiry the watch records both native cancellation fences once through the
// `rendezvous_cancel` lease (3.3.5 Player:CancelRendezvousPair); only a later stored pair receipt may fail the
// commitment, and the cancel acknowledgement never releases reservations.

import type { AdapterContext } from "../runtime.ts";
import { fenceFor, lease } from "../v2.ts";
import { capture, env, int, matches, osMs, post, resolve, seconds, sessions, uuid, type Actor, type Json, type Ref } from "./common.ts";
import { publishDiscoveredResult, publishResult, type ObservationResult } from "./offers.ts";

export type WatchCallback = (outcome: string, event?: string, expected?: Json) => void;

/** The watch's observation window past dispatch (the native leg's five minutes plus grace). */
const WINDOW_S = 310;

interface WatchRun {
  done: boolean;
  meeting: boolean;
  settling: boolean;
  cancelled: boolean;
  meetingEvent?: string;
  handoff(event: string): boolean;
}

interface WatchState {
  trialUsed: boolean;
  trialBusy: boolean;
  trial: { operation: string; run: WatchRun } | null;
  active: number;
  count: number;
  attempted: Set<string>;
  states: Map<string, WatchRun>;
}

function watchState(ctx: AdapterContext): WatchState {
  return ctx.state<WatchState>("meetings-watch", () => ({ trialUsed: false, trialBusy: false, trial: null, active: 0, count: 0,
    attempted: new Set(), states: new Map() }));
}

/** CancelRendezvousPair through the immediate `rendezvous_cancel` lease: true only for a recorded cancellation. */
export async function cancelPair(ctx: AdapterContext, first: number, second: number, peerGeneration: number, operation: string,
  spawn: number): Promise<boolean> {
  const later = ctx.queued();
  const fence = fenceFor(later, first, { ttl_ms: 10_000 });
  if (!fence) return false;
  const handle = lease(later, { adapter: "rendezvous_cancel", fence,
    params: { peer: second, peer_generation: peerGeneration, operation_id: operation, spawn_id: spawn } });
  const terminal = await handle.terminal;
  return !terminal.synthetic && terminal.phase === "completed" && terminal.reason === "cancelled";
}

interface WatchSpec {
  dynamic: boolean;
  operation: string;
  commitment: string;
  spawn: number;
  boot: string;
  expires: number;
  deadline: number;            // unix seconds
  refs: [Ref, Ref];
  actors: [Actor, Actor];
  failure: string;
  run: WatchRun;
  emit(outcome: string, event?: string): void;
  finish(outcome: string, event?: string): void;
}

/** The shared watch loop: one observation per second until a terminal reconciliation, the window or a handoff. */
function loop(ctx: AdapterContext, w: WatchSpec): void {
  const later = ctx.queued();
  const fail = async (event: string): Promise<void> => {
    if (w.run.done || w.run.settling) return;
    w.run.settling = true;
    const path = w.dynamic ? "/native/meeting-rendezvous/fail" : "/native/rendezvous/fail";
    const r = await post(path, { operation_id: w.failure, commitment_id: w.commitment, expected_version: 3,
      actor_soul_id: w.actors[0].soul_id, evidence_id: event, action: "fail" });
    const ok = r.status === 200 && r.json && r.json.state === "failed" && r.json.version === 4 && typeof r.json.duplicate === "boolean";
    w.finish(ok ? "meeting_failed_reconciled" : "failure_unconfirmed", event);
  };
  const tick = async (bg: AdapterContext): Promise<"again" | "stop"> => {
    if (w.run.done || w.run.settling) return "stop";
    if (seconds(bg) >= w.deadline) {
      w.finish("observation_window_ended");
      return "stop";
    }
    const a = resolve(bg, w.refs[0]), b = resolve(bg, w.refs[1]);
    let checked = !!a && !!b && sessions.boot(bg) === w.boot;
    for (const [i, guid] of [a, b].entries()) {
      if (!checked) break;
      checked = await matches(bg, guid!, w.actors[i]!, { enrolled: false, kind: false });
    }
    if (!checked) {
      w.finish("actor_changed");
      return "stop";
    }
    if (seconds(bg) * 1000 >= w.expires && !w.run.cancelled) {
      w.run.cancelled = true;
      // No replay of a native send. A native tombstone blocks even a leg that has not been installed.
      let cancelled = false;
      try {
        cancelled = await cancelPair(bg, a!, b!, w.actors[1].generation, w.operation, w.spawn);
      } catch {
        cancelled = false;
      }
      if (!cancelled) {
        w.finish("cancellation_unconfirmed");
        return "stop";
      }
    }
    let r: false | ObservationResult = false;
    try {
      r = await (w.dynamic ? publishDiscoveredResult : publishResult)(bg, a!, b!, w.operation, w.commitment, w.spawn);
    } catch {
      r = false;
    }
    if (w.run.done || w.run.settling) return "stop";
    if (r && r.outcome === "observation_recorded" && r.projection === "both_legs_ended") {
      await fail(r.event);
      return "stop";
    }
    if (r && r.outcome === "observation_recorded" && r.projection === "meeting_observed" && !w.run.meeting) {
      w.run.meeting = true;
      w.run.meetingEvent = r.event;
      w.emit("meeting_observed", r.event);
    }
    return "again";
  };
  // Schedule first so body access happens only on the watch's own cadence.
  later.background(w.dynamic ? "meeting-watch" : "rendezvous-watch", async (bg) => {
    let delay = 1;
    for (;;) {
      await bg.sleep(delay);
      delay = 1000;
      if ((await tick(bg)) === "stop") return;
    }
  });
}

/**
 * The operator trial's watch (34_rendezvous_watch.lua F.start). false = preflight rejected; `callback` then gets
 * meeting_observed (once, with the event) and exactly one terminal: meeting_handed_off | meeting_failed_reconciled |
 * failure_unconfirmed | observation_window_ended | actor_changed | cancellation_unconfirmed | observation_unconfirmed.
 */
export function startRendezvousWatch(ctx: AdapterContext, first: number, second: number, expected: unknown, callback: WatchCallback): boolean {
  const W = watchState(ctx);
  const boot = sessions.boot(ctx);
  if (W.trialUsed || W.trialBusy || !boot || !env.evidence() || typeof callback !== "function") return false;
  let spec: Omit<WatchSpec, "run" | "emit" | "finish">;
  try {
    const e = expected as Json;
    const s = e.scope;
    const operation = e.operation_id, commitment = s.commitment_id, spawn = s.terms.meeting.spawn_id, expires = e.expires_ms;
    if (first === second || s.boot_id !== boot || operation !== env.trial()) return false;
    if (!int(expires, osMs(ctx) + 1, osMs(ctx) + 300000)) return false;
    const refs = [capture(ctx, first), capture(ctx, second)] as [Ref | null, Ref | null];
    if (!refs[0] || !refs[1]) return false;
    const actors = [s.supplier, s.recipient].map((a: Json) => ({ soul_id: a.soul_id, character_guid: a.character_guid,
      generation: a.generation })) as [Actor, Actor];
    // A native leg lasts at most five minutes; the observation grace is bounded.
    spec = { dynamic: false, operation, commitment, spawn, boot: s.boot_id, expires, deadline: seconds(ctx) + WINDOW_S,
      refs: refs as [Ref, Ref], actors, failure: uuid() };
  } catch {
    return false;
  }
  W.trialUsed = true;
  W.trialBusy = true;
  const run: WatchRun = { done: false, meeting: false, settling: false, cancelled: false, handoff: () => false };
  const emit = (outcome: string, event?: string) => {
    try { callback(outcome, event); } catch (err) { console.error("[adapter] rendezvous_watch callback failed:", err); }
  };
  const finish = (outcome: string) => {
    if (run.done) return;
    run.done = true;
    W.trialBusy = false;
    emit(outcome);
  };
  // Called only after the trade caller received an authenticated, nonduplicate atomic handoff acknowledgment. Stops
  // observation; never authorizes trade.
  run.handoff = (event: string) => {
    if (run.done || run.settling || !run.meeting || event !== run.meetingEvent) return false;
    finish("meeting_handed_off");
    return true;
  };
  W.trial = { operation: spec.operation, run };
  loop(ctx, { ...spec, run, emit, finish });
  return true;
}

/** AI_MMO.rendezvous_watch.handoffConfirmed(op, event). */
export function rendezvousWatchHandoff(ctx: AdapterContext, operation: string, event: string): boolean {
  const t = watchState(ctx).trial;
  return !!t && t.operation === operation && t.run.handoff(event);
}

/**
 * Per-plan arrival observation for discovered meetings (36_meeting_watch.lua F.start). Movement was already attempted
 * once; this only reads native state and reconciles a terminal failure. A meeting observation is not item delivery.
 * `callback(outcome, event, expected)`.
 */
export function startMeetingWatch(ctx: AdapterContext, first: number, second: number, expected: unknown, callback: WatchCallback): boolean {
  const W = watchState(ctx);
  const boot = sessions.boot(ctx);
  if (!env.dynamic() || !boot || typeof callback !== "function" || W.active >= 20 || W.count >= 1000) return false;
  let spec: Omit<WatchSpec, "run" | "emit" | "finish">;
  try {
    const e = expected as Json;
    const s = e.scope;
    const operation = e.operation_id, spawn = s.terms.meeting.spawn_id, expires = e.expires_ms;
    if (first === second || operation !== s.commitment_id || s.boot_id !== boot || W.attempted.has(operation) ||
      !int(expires, osMs(ctx) + 1, osMs(ctx) + 300000)) return false;
    const refs = [capture(ctx, first), capture(ctx, second)] as [Ref | null, Ref | null];
    if (!refs[0] || !refs[1]) return false;
    const actors = [s.supplier, s.recipient].map((a: Json) => ({ soul_id: a.soul_id, character_guid: a.character_guid,
      generation: a.generation })) as [Actor, Actor];
    spec = { dynamic: true, operation, commitment: operation, spawn, boot: s.boot_id, expires,
      deadline: Math.min(seconds(ctx) + WINDOW_S, Math.floor(expires / 1000) + 10), refs: refs as [Ref, Ref], actors, failure: uuid() };
  } catch {
    return false;
  }
  W.attempted.add(spec.operation);
  W.active += 1;
  W.count += 1;
  const run: WatchRun = { done: false, meeting: false, settling: false, cancelled: false, handoff: () => false };
  W.states.set(spec.operation, run);
  const emit = (outcome: string, event?: string) => {
    try { callback(outcome, event, expected as Json); } catch (err) { console.error("[adapter] meeting_watch callback failed:", err); }
  };
  const finish = (outcome: string, event?: string) => {
    if (run.done) return;
    run.done = true;
    W.states.delete(spec.operation);
    W.active -= 1;
    emit(outcome, event);
  };
  run.handoff = (event: string) => {
    if (run.done || run.settling || !run.meeting || event !== run.meetingEvent) return false;
    finish("meeting_handed_off", event);
    return true;
  };
  loop(ctx, { ...spec, run, emit, finish });
  return true;
}

/** AI_MMO.meeting_watch.handoffConfirmed(operation, event). */
export function meetingWatchHandoff(ctx: AdapterContext, operation: string, event: string): boolean {
  const run = watchState(ctx).states.get(operation);
  return !!run && run.handoff(event);
}

