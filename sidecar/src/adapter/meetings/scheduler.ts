// 35_rendezvous_trial.lua and 37_meeting_scheduler.lua on protocol v2.
//
// The operator trial: an explicitly scoped experiment, not autonomous discovery or native consent. Its private
// manifest (`ai-mmo-rendezvous-<trial>.json`) sits in the sidecar's persistent data directory (3.3.5: the worldserver's
// mounted logs directory), since the trial now runs here. Legacy trials carry controller choices; model mode reads
// independent durable choices instead.
//
// The meeting scheduler: advisory ready-plan polling and the bounded handoff into permit → agreement → watch →
// dynamic delivery. Every authority-bearing stage re-reads durable state; this loop never invents scope, consent,
// movement, arrival or delivery.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { AdapterContext } from "../runtime.ts";
import { startMeetingAgreement, startRendezvousAgreement, requestMeetingPermit } from "./agreement.ts";
import {
  env, get, int, log, lowerId, markers, matches, MAX_SAFE, online, osMs, playersInWorld, post, read, record, seconds, sessions, type Actor, type Json,
} from "./common.ts";
import { startDynamicDelivery } from "./delivery.ts";
import { discoveryTick } from "./sites.ts";
import { startMeetingWatch } from "./watch.ts";

// ---------- 35_rendezvous_trial.lua --------------------------------------------------------------

/** Where the operator places the trial manifest (the sidecar's persistent volume; 3.3.5: the worldserver logs). */
export const manifestReader: { read(path: string): string | null } = {
  read(path) {
    try {
      return readFileSync(path).subarray(0, 8193).toString("utf8");
    } catch {
      return null;
    }
  },
};

export function manifestPath(trial: string): string {
  const dir = process.env.AI_MMO_RENDEZVOUS_MANIFEST_DIR || process.env.AI_MMO_SIDECAR_ONCE_DIR || "/runtime-data/ai-mmo-once";
  return join(dir, `ai-mmo-rendezvous-${trial}.json`);
}

interface TrialState {
  loaded: boolean;
  enabled: boolean;
  outcome: string;
  trial: string;
  deadline: number;
  modelMode: boolean;
  pending: boolean;
  ticking: boolean;
  cached: { raw: string; decisions: Record<number, string>; expires_ms: number } | null;
}

function trialState(ctx: AdapterContext): TrialState {
  const T = ctx.state<TrialState>("meetings-trial", () => ({ loaded: false, enabled: false, outcome: "disabled", trial: "", deadline: 0,
    modelMode: false, pending: false, ticking: false, cached: null }));
  if (!T.loaded) {
    // Script load: the trial's environment is read once.
    T.loaded = true;
    const trial = process.env.AI_MMO_RENDEZVOUS_TRIAL_ID ?? "";
    const raw = process.env.AI_MMO_RENDEZVOUS_DEADLINE_UNIX;
    const deadline = raw === undefined || raw.trim() === "" ? NaN : Number(raw);
    const now = seconds(ctx);
    if (process.env.AI_MMO_RENDEZVOUS_TRIAL_ENABLED === "1" && env.evidence() && lowerId(trial) && Number.isInteger(deadline) &&
      deadline > now && deadline <= now + 3600) {
      T.enabled = true;
      T.outcome = "waiting_for_manifest";
      T.trial = trial;
      T.deadline = deadline;
      T.modelMode = process.env.AI_MMO_RENDEZVOUS_DECISION_SOURCE === "model";
    }
  }
  return T;
}

export function rendezvousTrialStatus(ctx: AdapterContext): { enabled: boolean; outcome: string } {
  const T = trialState(ctx);
  return { enabled: T.enabled, outcome: T.outcome };
}

function stopTrial(T: TrialState, reason: string): void {
  T.enabled = false;
  T.outcome = reason;
  log(`rendezvous_trial outcome=${reason}`);
}

/** T.tick(): the trial's 5 s step (one at a time). */
export async function rendezvousTrialTick(ctx: AdapterContext): Promise<void> {
  const T = trialState(ctx);
  if (!T.enabled || T.ticking) return;
  T.ticking = true;
  try {
    await trialStep(ctx, T);
  } finally {
    T.ticking = false;
  }
}

async function trialStep(ctx: AdapterContext, T: TrialState): Promise<void> {
  if (seconds(ctx) >= T.deadline) return stopTrial(T, "trial_expired");
  const boot = sessions.boot(ctx);
  if (!boot) return;
  const raw = manifestReader.read(manifestPath(T.trial));
  if (raw === null) return;
  if (raw.length > 8192) return stopTrial(T, "invalid_manifest");
  let intent: Json;
  try {
    intent = JSON.parse(raw);
  } catch {
    return stopTrial(T, "manifest_identity_changed");
  }
  if (!record(intent) || !record(intent.scope) || intent.operation_id !== T.trial || intent.scope.boot_id !== boot) {
    return stopTrial(T, "manifest_identity_changed");
  }
  const scope = intent.scope;
  if (!record(scope.supplier) || !record(scope.recipient) || scope.supplier.soul_id === scope.recipient.soul_id ||
    typeof intent.expires_ms !== "number" || intent.expires_ms <= osMs(ctx) + 5000 || intent.expires_ms > T.deadline * 1000 ||
    (!T.modelMode && !record(intent.decisions))) return stopTrial(T, "invalid_manifest");
  if (T.modelMode) {
    if (intent.decision_source !== "model") return stopTrial(T, "decision_source_changed");
    if (T.cached && T.cached.raw !== raw) return stopTrial(T, "manifest_changed");
    if (!T.cached) {
      if (T.pending) return;
      T.pending = true;
      T.outcome = "waiting_for_model_choices";
      let r: { status: number; json: Json | null };
      try {
        r = await post("/native/rendezvous/choices", scope);
      } finally {
        T.pending = false;
      }
      if (!T.enabled) return;
      const reply = r.json;
      if (r.status !== 200 || !reply) return;
      const now = osMs(ctx);
      if (reply.commitment_id !== scope.commitment_id || reply.boot_id !== scope.boot_id || reply.command_authorized !== false ||
        reply.native_offer_required !== true || !int(reply.expires_ms, now + 5001, now + 60000) || !Array.isArray(reply.choices) ||
        reply.choices.length !== 2) return stopTrial(T, "model_choices_invalid");
      const found: Record<number, string> = {};
      for (const choice of reply.choices) {
        if (!record(choice) || (choice.soul_id !== scope.supplier.soul_id && choice.soul_id !== scope.recipient.soul_id) ||
          found[choice.soul_id] !== undefined || (choice.choice !== "meet" && choice.choice !== "decline" && choice.choice !== "defer")) {
          return stopTrial(T, "model_choices_invalid");
        }
        found[choice.soul_id] = choice.choice;
      }
      T.cached = { raw, decisions: found, expires_ms: reply.expires_ms };
      return;
    }
    if (T.cached.expires_ms <= osMs(ctx) + 5000) return stopTrial(T, "model_choices_expired");
    intent.expires_ms = Math.min(intent.expires_ms, T.cached.expires_ms);
  }
  const decisions: Record<number, string> = {};
  for (const a of [scope.supplier, scope.recipient]) {
    const choice = T.modelMode ? T.cached!.decisions[a.soul_id] : intent.decisions[String(a.soul_id)];
    if (!sessions.enrolled(a.soul_id) || choice !== "meet") return stopTrial(T, T.modelMode ? "model_declined_or_deferred" : "consent_unconfirmed");
    decisions[a.soul_id] = "meet";
  }
  const actors: Array<number | undefined> = [];
  for (const guid of playersInWorld(ctx)) {
    for (const [index, a] of [scope.supplier, scope.recipient].entries()) {
      if (guid === a.character_guid && (await matches(ctx, guid, a as unknown as Actor, { enrolled: false }))) actors[index] = guid;
    }
  }
  if (!actors[0] || !actors[1]) return;
  // Waiting for ordinary work to finish must not consume the durable attempt. The agreement and sender independently
  // recheck readiness before dispatch.
  const spawn = scope.terms?.meeting?.spawn_id;
  for (const guid of actors as number[]) {
    const sample = (await read(ctx, guid, "rendezvous_readiness", { operation_id: T.trial, spawn_id: spawn }))?.sample;
    const now = seconds(ctx);
    if (!record(sample) || sample.operation_id !== T.trial || sample.character_guid !== guid || sample.eligible !== true ||
      sample.attempted !== false || typeof sample.observed_ms !== "number" || !(sample.observed_ms < (now + 1) * 1000) ||
      now * 1000 - sample.observed_ms > 5000 || !record(sample.meeting) || sample.meeting.spawn_id !== spawn) {
      T.outcome = "waiting_for_native_readiness";
      return;
    }
  }
  if (!T.enabled) return;
  // A reload / restart cannot rearm an uncertain proposal or native send.
  if (!markers.claim(`ai-mmo-rendezvous-controller-${T.trial}`)) return stopTrial(T, "attempt_claim_unavailable");
  T.enabled = false;
  T.outcome = "agreement_pending";
  const started = startRendezvousAgreement(ctx, actors[0], actors[1], { operation_id: T.trial, scope, expires_ms: intent.expires_ms },
    decisions, (outcome) => {
      T.outcome = outcome;
      log(`rendezvous_trial outcome=${outcome}`);
    });
  if (!started) stopTrial(T, "agreement_preflight_rejected");
}

// ---------- 37_meeting_scheduler.lua -------------------------------------------------------------

interface SchedulerState {
  busy: boolean;
  attempts: number;
  started: number;
  arrivals: number;
  failed: number;
  outcome: string;
  attempted: Set<string>;
  nextDiscovery: number;
}

function schedulerState(ctx: AdapterContext): SchedulerState {
  return ctx.state<SchedulerState>("meetings-scheduler", () => ({ busy: false, attempts: 0, started: 0, arrivals: 0, failed: 0,
    outcome: "disabled", attempted: new Set(), nextDiscovery: 0 }));
}

export function meetingSchedulerStatus(ctx: AdapterContext) {
  const S = schedulerState(ctx);
  return { busy: S.busy, attempts: S.attempts, started: S.started, arrivals: S.arrivals, failed: S.failed, outcome: S.outcome };
}

function setOutcome(S: SchedulerState, value: string): void {
  if (S.outcome !== value) {
    S.outcome = value;
    log(`meeting_scheduler outcome=${value}`);
  }
}

/** The scope's two actors, online (GetPlayerByGUID, else the bounded world scan). */
function actorsOf(ctx: AdapterContext, intent: unknown): [number, number] | null {
  const s = record(intent) ? intent.scope : null;
  if (!record(s) || !record(s.supplier) || !record(s.recipient)) return null;
  const first = online(ctx, s.supplier.character_guid), second = online(ctx, s.recipient.character_guid);
  return first && second ? [first, second] : null;
}

/**
 * S.tick(): one ready-plan poll and at most one handoff into permit / agreement / watch. Returns false when it did not
 * start (disabled, busy, capped, no boot). The scheduler's terminal outcome is set once the stage chain settles.
 */
export function meetingSchedulerTick(ctx: AdapterContext): boolean {
  const S = schedulerState(ctx);
  if (!env.dynamic()) return false;
  if (S.outcome === "disabled") setOutcome(S, "waiting");
  const boot = sessions.boot(ctx);
  if (S.busy || S.attempts >= 1000 || !boot || boot.length !== 36 || /[^0-9a-f-]/.test(boot)) return false;
  S.busy = true;
  let done = false;
  const finish = (outcome: string) => {
    if (done) return;
    done = true;
    S.busy = false;
    setOutcome(S, outcome);
    if (outcome.endsWith("unconfirmed")) S.failed += 1;
  };
  ctx.queued().background("meeting-scheduler", async (bg) => {
    try {
      const r = await get(`/native/meeting-plans/ready?boot_id=${boot}`);
      const q = r.json;
      if (r.status !== 200 || !q || q.boot_id !== boot || sessions.boot(bg) !== boot || q.revalidation_required !== true ||
        q.command_authorized !== false || q.native_offer_required !== true || !Array.isArray(q.plans) || q.plans.length > 2) {
        return finish("ready_plans_unconfirmed");
      }
      let selected: Json | undefined;
      for (const plan of q.plans) {
        const s = record(plan) ? plan.scope : null;
        const now = osMs(bg);
        if (!record(s) || plan.operation_id !== s.commitment_id || s.boot_id !== boot || !int(plan.expires_ms, now + 5001, now + 300001) ||
          !record(s.supplier) || !record(s.recipient) || !int(s.supplier.character_guid, 1, MAX_SAFE) ||
          !int(s.recipient.character_guid, 1, MAX_SAFE)) return finish("ready_plans_unconfirmed");
        if (!S.attempted.has(plan.operation_id)) {
          selected = plan;
          break;
        }
      }
      if (!selected) {
        // Reuse this live coordinator at the original bounded cadence so meeting discovery cannot stay stranded.
        if (seconds(bg) >= S.nextDiscovery) {
          S.nextDiscovery = seconds(bg) + 60;
          try { await discoveryTick(bg); } catch { /* discovery records its own outcome */ }
        }
        return finish("no_ready_plan");
      }
      const pair = actorsOf(bg, selected);
      if (!pair) return finish("actors_unavailable");
      const operation: string = selected.operation_id;
      S.attempted.add(operation);
      S.attempts += 1;
      const requested = requestMeetingPermit(bg, pair[0], pair[1], operation, (permitOutcome, intent) => {
        if (done) return;
        if (permitOutcome !== "permit_installed" || !record(intent) || intent.operation_id !== operation) {
          if (permitOutcome === "permit_load_unready_unconfirmed" || permitOutcome === "permit_actor_ineligible_unconfirmed") {
            S.attempted.delete(operation);
          }
          return finish(/^permit_[a-z_]+_unconfirmed$/.test(permitOutcome) ? permitOutcome : "permit_unconfirmed");
        }
        const ab = actorsOf(bg, intent);
        if (!ab) return finish("actors_unavailable");
        const agreed = startMeetingAgreement(bg, ab[0], ab[1], intent, (agreementOutcome, expected) => {
          if (done) return;
          if (agreementOutcome !== "commands_submitted" || !record(expected)) return finish("agreement_unconfirmed");
          const pq = actorsOf(bg, expected);
          if (!pq) return finish("actors_unavailable");
          const watched = startMeetingWatch(bg, pq[0], pq[1], expected, (watchOutcome, event) => {
            if (watchOutcome === "meeting_observed") {
              S.arrivals += 1;
              setOutcome(S, "meeting_observed");
              const xy = actorsOf(bg, expected);
              bg.background("dynamic-delivery-start", async (d) => {
                const started = !!xy && (await startDynamicDelivery(d, xy[0], xy[1], expected, event, (outcome) => setOutcome(S, outcome)));
                if (!started) setOutcome(S, "delivery_preflight_rejected");
              });
            } else if (watchOutcome === "meeting_handed_off") setOutcome(S, "meeting_handed_off");
            else setOutcome(S, watchOutcome);
          });
          if (!watched) return finish("watch_unconfirmed");
          S.started += 1;
          finish("watch_started");
        });
        if (!agreed) finish("agreement_unconfirmed");
      });
      if (!requested) finish("permit_unconfirmed");
    } catch (err) {
      console.error("[adapter] meeting_scheduler tick failed:", err);
      finish("ready_plans_unconfirmed");
    }
  });
  return true;
}

