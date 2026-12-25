// 33_rendezvous_agreement.lua, 35_meeting_agreement.lua and 33_meeting_permits.lua on protocol v2: the bilateral
// native offers and durable agreement of one meeting, and the permit capability of a discovered plan
// (Player:InstallRendezvousPermit as the immediate `rendezvous_permit` lease).

import { materialTradeMeetingObserved } from "../material-trade.ts";
import type { AdapterContext } from "../runtime.ts";
import { fenceFor, lease } from "../v2.ts";
import {
  capture, copy, env, int, log, matches, meetingTimers, MAX_SAFE, MAX_U32, osMs, post, record, resolve, sessions, soulOf, uuid, uuidLike,
  type Actor, type Json, type Ref,
} from "./common.ts";
import { startMeetingDispatch, startRendezvousDispatch } from "./dispatch.ts";
import { publishDiscoveredOffer, publishOffer } from "./offers.ts";
import { startRendezvousWatch } from "./watch.ts";

/** The agreement's 4 s CreateLuaEvent deadline. */
const AGREEMENT_MS = 4000;

interface AgreementState {
  used: boolean;
  busy: boolean;
  refusals: Set<string>;
  active: number;
  count: number;
  attempted: Set<string>;
}

function agreementState(ctx: AdapterContext): AgreementState {
  return ctx.state<AgreementState>("meetings-agreement", () => ({ used: false, busy: false, refusals: new Set(), active: 0, count: 0,
    attempted: new Set() }));
}

/** current(): both captured bodies still the scope's confirmed, enrolled soul bots in this boot. */
async function currentPair(ctx: AdapterContext, refs: [Ref, Ref], actors: [Actor, Actor], boot: string): Promise<[number, number] | null> {
  const a = resolve(ctx, refs[0]), b = resolve(ctx, refs[1]);
  if (!a || !b || sessions.boot(ctx) !== boot) return null;
  for (const [i, guid] of [a, b].entries()) if (!(await matches(ctx, guid, actors[i]!))) return null;
  return [a, b];
}

// ---------- 33_rendezvous_agreement.lua --------------------------------------------------------

/**
 * F.decline(player, peer, expected, version, callback): a controller refuses an existing proposal independently of its
 * peer. Never accepts, dispatches, cancels movement or frees actors; only the durable store can decline a still-proposed
 * agreement. `callback`: proposal_declined | decline_unconfirmed.
 */
export async function declineRendezvous(ctx: AdapterContext, player: number, peer: number, expected: unknown, version: unknown,
  callback: (outcome: string) => void): Promise<boolean> {
  const F = agreementState(ctx);
  const boot = sessions.boot(ctx);
  if (F.busy || !boot || typeof callback !== "function" || !int(version, 0, MAX_SAFE - 1)) return false;
  let frozen: Json, refs: [Ref, Ref], actor: Actor, other: Actor, operation: string, key: string;
  try {
    frozen = copy(expected);
    const s = frozen.scope;
    if (player === peer || s.boot_id !== boot || frozen.operation_id !== env.trial()) return false;
    if (typeof frozen.expires_ms !== "number" || frozen.expires_ms <= osMs(ctx)) return false;
    const soul = await soulOf(ctx, player);
    actor = s.supplier.soul_id === soul ? s.supplier : s.recipient;
    other = actor === s.supplier ? s.recipient : s.supplier;
    if (actor.soul_id !== soul || actor.soul_id === other.soul_id) return false;
    const r = [capture(ctx, player), capture(ctx, peer)];
    if (!r[0] || !r[1]) return false;
    refs = r as [Ref, Ref];
    key = `${s.commitment_id}:${actor.soul_id}`;
    if (F.refusals.has(key)) return false;
    operation = uuid();
  } catch {
    return false;
  }
  const current = async () => {
    if (sessions.boot(ctx) !== frozen.scope.boot_id || osMs(ctx) >= frozen.expires_ms) return null;
    return currentPair(ctx, refs, [actor, other], frozen.scope.boot_id);
  };
  const pair = await current();
  if (!pair || F.refusals.has(key)) return false;
  F.refusals.add(key);
  let done = false;
  const finish = (outcome: string) => {
    if (done) return;
    done = true;
    try { callback(outcome); } catch (err) { console.error("[adapter] rendezvous decline callback failed:", err); }
  };
  const cancel = meetingTimers.after(AGREEMENT_MS, () => finish("decline_unconfirmed"));
  ctx.queued().background("rendezvous-decline", async (bg) => {
    try {
      const offered = await publishOffer(bg, pair[0], pair[1], frozen.operation_id, frozen.scope.commitment_id, frozen.scope.terms, "decline");
      if (!offered) return finish("decline_unconfirmed");
      if (done) return;
      if (offered.outcome !== "offer_recorded" || !(await current())) return finish("decline_unconfirmed");
      const r = await post("/native/rendezvous/decline", { operation_id: operation, commitment_id: frozen.scope.commitment_id,
        expected_version: version, actor_soul_id: actor.soul_id, evidence_id: offered.event, action: "decline" });
      const reply = r.json;
      finish(r.status === 200 && reply && reply.state === "declined" && reply.version === (version as number) + 1 &&
        reply.command_authorized !== true ? "proposal_declined" : "decline_unconfirmed");
    } finally {
      cancel();
    }
  });
  return true;
}

/**
 * F.start(first, second, expected, decisions, callback): the operator trial's bilateral agreement, dispatch and watch.
 * Both actor controllers supplied their own decision before this is called. `callback` gets the dispatch outcome (or
 * the failed stage) and then every watch status; a meeting observation is forwarded once to the material trade trial.
 */
export function startRendezvousAgreement(ctx: AdapterContext, first: number, second: number, expected: unknown, decisions: unknown,
  callback: (outcome: string, event?: string) => void): boolean {
  const F = agreementState(ctx);
  const boot = sessions.boot(ctx);
  if (F.used || F.busy || !boot || typeof callback !== "function" || !env.evidence()) return false;
  let frozen: Json, refs: [Ref, Ref], accepts: [string, string];
  try {
    frozen = copy(expected);
    const s = frozen.scope;
    if (first === second || s.boot_id !== boot || frozen.operation_id !== env.trial()) return false;
    if (!record(decisions) || decisions[s.supplier.soul_id] !== "meet" || decisions[s.recipient.soul_id] !== "meet") return false;
    if (!int(frozen.expires_ms, osMs(ctx) + 5001, osMs(ctx) + 300000)) return false;
    const r = [capture(ctx, first), capture(ctx, second)];
    if (!r[0] || !r[1]) return false;
    refs = r as [Ref, Ref];
    accepts = [uuid(), uuid()];
  } catch {
    return false;
  }
  F.used = true;
  F.busy = true;
  let done = false;
  let advanced: false | true | "dispatching" = false;
  const events: string[] = [];
  const s = frozen.scope;
  const actors: [Actor, Actor] = [s.supplier, s.recipient];
  const finish = (outcome: string) => {
    if (done) return;
    done = true;
    F.busy = false;
    try { callback(outcome); } catch (err) { console.error("[adapter] rendezvous agreement callback failed:", err); }
  };
  const current = () => currentPair(ctx, refs, actors, s.boot_id);
  meetingTimers.after(AGREEMENT_MS, () => { if (advanced !== "dispatching") finish("agreement_timeout"); });
  const request = async (path: string, body: Json): Promise<Json | null> => {
    if (done) return null;
    const r = await post(`/native/rendezvous/${path}`, body);
    if (done) return null;
    if (r.status !== 200 || !r.json) {
      const reason = r.status === 0 ? "transport_error" : r.status === 200 ? "invalid_response" : "http_rejected";
      log(`rendezvous_request phase=${path} status=${r.status} reason=${reason}`);
      finish("agreement_unconfirmed");
      return null;
    }
    return r.json;
  };
  ctx.queued().background("rendezvous-agreement", async (bg) => {
    try {
      for (const index of [0, 1]) {
        if (done) return;
        const pair = await current();
        if (!pair) return finish("actor_changed");
        const [actor, peer] = index === 0 ? pair : [pair[1], pair[0]];
        const offered = await publishOffer(bg, actor, peer, frozen.operation_id, s.commitment_id, s.terms, "meet");
        if (!offered) return finish("offer_preflight_rejected");
        if (done || events[index]) return;
        if (offered.outcome !== "offer_recorded") return finish("offer_unconfirmed");
        events[index] = offered.event;
      }
      if (done || advanced) return;
      advanced = true;
      if (events[0] === events[1] || !(await current())) return finish("agreement_identity_changed");
      const proposed = await request("propose", { commitment_id: s.commitment_id, source_event_id: events[0],
        participants: [s.supplier.soul_id, s.recipient.soul_id], terms: s.terms, deadline_ms: frozen.expires_ms });
      if (!proposed) return;
      if (proposed.state !== "proposed" || proposed.version !== 0) return finish("proposal_unconfirmed");
      for (const index of [0, 1]) {
        if (!(await current())) return finish("actor_changed");
        const r = await request("accept", { operation_id: accepts[index], commitment_id: s.commitment_id, expected_version: index,
          actor_soul_id: actors[index]!.soul_id, evidence_id: events[index], action: "accept" });
        if (!r) return;
        if (r.version !== index + 1 || r.state !== (index === 0 ? "proposed" : "accepted")) return finish("consent_unconfirmed");
      }
      const pair = await current();
      if (!pair) return finish("actor_changed");
      const op = { operation_id: frozen.operation_id, commitment_id: s.commitment_id, expected_version: 2,
        actor_soul_id: s.supplier.soul_id, evidence_id: events[0], action: "dispatch" };
      // The dispatch has its own deadline. Stop the agreement deadline before handing over; the dispatch owns the result.
      advanced = "dispatching";
      const outcome = await startRendezvousDispatch(bg, pair[0], pair[1], frozen, op);
      if (outcome === false) return finish("dispatch_preflight_rejected");
      if (outcome === "commands_submitted" || outcome === "native_indeterminate") {
        const p = await current();
        const watching = !!p && startRendezvousWatch(bg, p[0], p[1], frozen, (status, event) => {
          if (status === "meeting_observed") {
            try { materialTradeMeetingObserved(bg, frozen, event); } catch (err) { console.error("[adapter] meeting forward failed:", err); }
          }
          try { callback(status, event); } catch (err) { console.error("[adapter] rendezvous agreement callback failed:", err); }
        });
        if (!watching) return finish("dispatch_observation_unavailable");
      }
      finish(outcome);
    } catch (err) {
      console.error("[adapter] rendezvous agreement failed:", err);
      finish("agreement_unconfirmed");
    }
  });
  return true;
}

// ---------- 35_meeting_agreement.lua -------------------------------------------------------------

/**
 * Bilateral native offer and durable agreement for one already-permitted discovered plan. The model choices proposed
 * meeting; each current body must still produce its own native readiness offer before acceptance and exactly-once
 * dispatch. `callback(outcome, frozen)`; commands_submitted is the dispatch success.
 */
export function startMeetingAgreement(ctx: AdapterContext, first: number, second: number, intent: unknown,
  callback: (outcome: string, expected: Json) => void): boolean {
  const F = agreementState(ctx);
  const boot = sessions.boot(ctx);
  if (!env.dynamic() || !boot || typeof callback !== "function" || F.active >= 20 || F.count >= 1000) return false;
  let frozen: Json, key: string, refs: [Ref, Ref], accepts: [string, string];
  try {
    frozen = copy(intent);
    key = frozen.operation_id;
    const s = frozen.scope;
    if (!(typeof key === "string" && key === s.commitment_id && s.boot_id === boot && !F.attempted.has(key) &&
      frozen.command_authorized === false && frozen.native_offer_required === true && typeof frozen.expires_ms === "number" &&
      frozen.expires_ms > osMs(ctx) + 5000)) return false;
    if (first === second) return false;
    const r = [capture(ctx, first), capture(ctx, second)];
    if (!r[0] || !r[1]) return false;
    refs = r as [Ref, Ref];
    accepts = [uuid(), uuid()];
  } catch {
    return false;
  }
  F.attempted.add(key);
  F.active += 1;
  F.count += 1;
  let done = false;
  const events: string[] = [];
  const s = frozen.scope;
  const actors: [Actor, Actor] = [s.supplier, s.recipient];
  const finish = (outcome: string) => {
    if (done) return;
    done = true;
    F.active -= 1;
    try { callback(outcome, frozen); } catch (err) { console.error("[adapter] meeting agreement callback failed:", err); }
  };
  const current = async () => osMs(ctx) >= frozen.expires_ms ? null : currentPair(ctx, refs, actors, s.boot_id);
  meetingTimers.after(4000, () => finish("agreement_timeout"));
  const request = async (path: string, body: Json, next: (reply: Json) => Promise<void>): Promise<void> => {
    if (done) return;
    const r = await post(`/native/meeting-rendezvous/${path}`, body);
    if (done) return;
    if (r.status !== 200 || !r.json) return finish("agreement_unconfirmed");
    try {
      await next(r.json);
    } catch {
      finish("agreement_unconfirmed");
    }
  };
  const must = (v: unknown) => { if (!v) throw new Error("assert"); };
  ctx.queued().background("meeting-agreement", async (bg) => {
    for (const index of [0, 1]) {
      const pair = await current();
      if (!pair) return finish("actor_changed");
      const [actor, peer] = index === 0 ? pair : [pair[1], pair[0]];
      const offered = await publishDiscoveredOffer(bg, actor, peer, key, key, s.terms, "meet");
      if (!offered) return finish("offer_preflight_rejected");
      if (done || events[index]) return;
      if (offered.outcome !== "offer_recorded") return finish("offer_unconfirmed");
      events[index] = offered.event;
    }
    if (done || !events[0] || !events[1] || events[0] === events[1] || !(await current())) return finish("agreement_identity_changed");
    await request("propose", { commitment_id: key, source_event_id: events[0], participants: [s.supplier.soul_id, s.recipient.soul_id],
      terms: s.terms, deadline_ms: frozen.expires_ms }, async (r) => {
      must(r.state === "proposed" && r.version === 0);
      const accept = async (index: number): Promise<void> => {
        must(await current());
        await request("accept", { operation_id: accepts[index], commitment_id: key, expected_version: index,
          actor_soul_id: actors[index]!.soul_id, evidence_id: events[index], action: "accept" }, async (reply) => {
          must(reply.version === index + 1 && reply.state === (index === 0 ? "proposed" : "accepted"));
          if (index === 0) return accept(1);
          const pair = await current();
          must(pair);
          const operation = { operation_id: key, commitment_id: key, expected_version: 2, actor_soul_id: s.supplier.soul_id,
            evidence_id: events[0], action: "dispatch" };
          const outcome = await startMeetingDispatch(bg, pair![0], pair![1], frozen, operation);
          must(outcome !== false);
          finish(outcome as string);
        });
      };
      await accept(0);
    });
  });
  return true;
}

// ---------- 33_meeting_permits.lua --------------------------------------------------------------

/** The native permit reasons a permit failure may report verbatim (else native_rejected). */
const NATIVE_REASONS = new Set(["invalid_expiry", "gate_disabled", "actor_unavailable", "actor_map_mismatch", "ai_unavailable",
  "active_rendezvous", "actor_ineligible", "load_unready", "site_missing", "site_faction_missing", "actor_not_overworld",
  "site_incompatible", "permit_rejected"]);
/** Native denials before the durable permit claim that can change on the next world tick. */
const RETRYABLE_PRECLAIM = new Set(["actor_ineligible", "load_unready"]);

interface PermitState {
  active: number;
  count: number;
  attempted: Set<string>;
}

function permitState(ctx: AdapterContext): PermitState {
  return ctx.state<PermitState>("meetings-permits", () => ({ active: 0, count: 0, attempted: new Set() }));
}

export interface PermitIntent {
  operation_id: string;
  scope: Json;
  expires_ms: number;
  command_authorized: false;
  native_offer_required: true;
}

/**
 * F.request(first, second, commitment, callback): read the durable plan's intent and install its bounded native
 * capability (not an agreement, movement or item transfer). `callback(outcome, intent?)`: permit_installed, or
 * permit_<stage>_unconfirmed / permit_timeout_unconfirmed.
 */
export function requestMeetingPermit(ctx: AdapterContext, first: number, second: number, commitment: unknown,
  callback: (outcome: string, intent?: PermitIntent) => void): boolean {
  const F = permitState(ctx);
  const boot = sessions.boot(ctx);
  if (!env.dynamic() || !uuidLike(commitment) || F.attempted.has(commitment) || F.active >= 20 || F.count >= 1000 || !boot ||
    typeof callback !== "function") return false;
  if (first === second) return false;
  const r = [capture(ctx, first), capture(ctx, second)];
  if (!r[0] || !r[1] || !uuidLike(boot)) return false;
  const refs = r as [Ref, Ref];
  let done = false;
  const finish = (outcome: string, intent?: PermitIntent) => {
    if (done) return;
    done = true;
    F.active -= 1;
    try { callback(outcome, intent); } catch (err) { console.error("[adapter] meeting permit callback failed:", err); }
  };
  F.attempted.add(commitment);
  F.count += 1;
  F.active += 1;
  meetingTimers.after(4000, () => finish("permit_timeout_unconfirmed"));
  let stage = "response";
  const process = async (bg: AdapterContext, status: number, raw: Json | null): Promise<PermitIntent> => {
    const must = (v: unknown) => { if (!v) throw new Error(stage); };
    must(env.dynamic() && status === 200 && sessions.boot(bg) === boot);
    stage = "intent";
    must(record(raw));
    const reply = copy<Json>(raw);
    const sc = reply.scope;
    const now = osMs(bg);
    must(reply.command_authorized === false && reply.native_offer_required === true && reply.both_chose_meet === true &&
      reply.operation_id === commitment && record(sc) && sc.commitment_id === commitment && sc.boot_id === boot &&
      int(reply.expires_ms, now + 5001, now + 300001));
    const actors = [sc.supplier, sc.recipient];
    const choices = new Set<number>();
    must(Array.isArray(reply.choices) && reply.choices.length === 2);
    stage = "choices";
    for (const choice of reply.choices) {
      must(record(choice) && int(choice.soul_id, 1, MAX_SAFE) && !choices.has(choice.soul_id) && choice.choice === "meet" &&
        int(choice.expires_ms, reply.expires_ms, now + 300001));
      choices.add(choice.soul_id);
    }
    must(record(actors[0]) && record(actors[1]) && actors[0].soul_id !== actors[1].soul_id &&
      actors[0].character_guid !== actors[1].character_guid);
    const a = resolve(bg, refs[0]), b = resolve(bg, refs[1]);
    must(a && b && a !== b);
    stage = "actors";
    for (const [i, guid] of [a!, b!].entries()) must(choices.has(actors[i].soul_id) && (await matches(bg, guid, actors[i])));
    must(record(sc.terms) && sc.terms.kind === "rendezvous" && sc.terms.supplier_soul_id === actors[0].soul_id &&
      sc.terms.recipient_soul_id === actors[1].soul_id && record(sc.terms.meeting));
    const spawn = sc.terms.meeting.spawn_id;
    must(int(spawn, 1, MAX_U32));
    // The native admission rechecks current bodies, availability, load, site and its persistent per-operation claim.
    stage = "native_rejected";
    const later = bg.queued();
    const fence = fenceFor(later, a!, { ttl_ms: 10_000 });
    must(fence && fence.generation === actors[0].generation);
    const handle = lease(later, { adapter: "rendezvous_permit", fence: fence!,
      params: { peer: b, peer_generation: actors[1].generation, operation_id: commitment, spawn_id: spawn, expires_ms: reply.expires_ms } });
    const admission = await handle.admitted;
    if (!admission.ok || !admission.admitted) {
      const reason = typeof admission.native_reason === "string" ? admission.native_reason : "";
      stage = NATIVE_REASONS.has(reason) ? reason : "native_rejected";
      throw new Error("permit rejected");
    }
    const terminal = await handle.terminal;
    const permit = terminal.receipt;
    stage = "native_response";
    must(!terminal.synthetic && terminal.phase === "completed" && record(permit));
    if (permit.duplicate === true) {
      stage = "duplicate";
      throw new Error("permit duplicate");
    }
    must(permit.operation_id === commitment && permit.spawn_id === spawn && permit.expires_ms === reply.expires_ms &&
      permit.command_authorized === false && permit.duplicate === false);
    return { operation_id: commitment, scope: sc, expires_ms: reply.expires_ms, command_authorized: false, native_offer_required: true };
  };
  ctx.queued().background("meeting-permit", async (bg) => {
    const r = await post("/native/meeting-plans/intent", { commitment_id: commitment });
    if (done) return;
    let intent: PermitIntent | null = null;
    try {
      intent = await process(bg, r.status, r.json);
    } catch {
      intent = null;
    }
    // These native denials happen before the durable permit claim and can change on the next world tick. Every other
    // uncertain outcome stays one-shot so a possibly installed capability is never replayed.
    if (RETRYABLE_PRECLAIM.has(stage)) F.attempted.delete(commitment);
    finish(intent ? "permit_installed" : `permit_${stage}_unconfirmed`, intent ?? undefined);
  });
  return true;
}

