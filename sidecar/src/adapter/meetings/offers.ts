// 30_rendezvous_offers.lua and 30_rendezvous_results.lua on protocol v2: actor-scoped native meeting offers and the
// pair observation publisher. Neither installs polling or travel; the engine's `rendezvous_readiness` and
// `rendezvous_pair` readers stand in for Player:ReadRendezvousReadiness / ReadRendezvousPair.

import type { AdapterContext } from "../runtime.ts";
import {
  env, finite, identity, int, MAX_SAFE, MAX_U32, osMs, post, read, record, sessions, uuid, uuidLike, type Actor, type Json,
} from "./common.ts";

const point = (p: unknown): p is Json =>
  record(p) && int(p.map_id, 0, 65535) && int(p.phase_mask, 1, MAX_U32) && finite(p.x) && finite(p.y) && finite(p.z);
const copyPoint = (p: Json) => ({ map_id: p.map_id, phase_mask: p.phase_mask, x: p.x, y: p.y, z: p.z });

interface OfferState {
  pending: Set<number>;
}

function offerState(ctx: AdapterContext): OfferState {
  return ctx.state<OfferState>("meetings-offers", () => ({ pending: new Set() }));
}

export type OfferResult = { outcome: "offer_recorded" | "offer_duplicate" | "offer_unconfirmed"; event: string };

async function offer(ctx: AdapterContext, player: number, peer: number, operation: unknown, commitment: unknown, terms: unknown,
  decision: unknown, dynamic: boolean): Promise<false | OfferResult> {
  const F = offerState(ctx);
  const scoped = dynamic ? env.dynamicFlag() && operation === commitment : operation === env.trial();
  const boot = sessions.boot(ctx);
  if (!env.evidence() || !uuidLike(operation) || !scoped || !uuidLike(commitment) || !boot || !record(terms) ||
    (decision !== "meet" && decision !== "decline")) return false;
  let body: Json;
  let actor: Actor;
  try {
    if (!uuidLike(boot) || player === peer || terms.kind !== "rendezvous") return false;
    const a = await identity(ctx, player), o = await identity(ctx, peer);
    if (!a || !o) return false;
    actor = a;
    const other = o;
    if (actor.soul_id === other.soul_id || actor.character_guid === other.character_guid || F.pending.has(actor.soul_id)) return false;
    if (!((terms.supplier_soul_id === actor.soul_id && terms.recipient_soul_id === other.soul_id) ||
      (terms.recipient_soul_id === actor.soul_id && terms.supplier_soul_id === other.soul_id))) return false;
    if (!uuidLike(terms.craft_operation_id) || !uuidLike(terms.demand_id) || !int(terms.item_id, 1, MAX_U32) ||
      !int(terms.count, 1, 100000) || !point(terms.meeting) || !int(terms.meeting.spawn_id, 1, MAX_U32)) return false;
    const observed = await read(ctx, player, "rendezvous_readiness", { operation_id: operation, spawn_id: terms.meeting.spawn_id });
    if (!observed) return false;
    let sample: Json | null;
    if (decision === "decline") {
      // Refusing is not a movement request. Observe this actor directly even if combat, a quest or another commitment
      // makes travel unavailable. The meeting here is the proposal's terms, not a new spawn-readiness claim.
      if (!point(observed.position)) return false;
      sample = { operation_id: operation, character_guid: actor.character_guid, observed_ms: osMs(ctx), eligible: false,
        attempted: false, position: copyPoint(observed.position), meeting: { ...copyPoint(terms.meeting), spawn_id: terms.meeting.spawn_id } };
    } else sample = record(observed.sample) ? observed.sample : null;
    if (!record(sample) || sample.operation_id !== operation || sample.character_guid !== actor.character_guid ||
      typeof sample.eligible !== "boolean" || (decision !== "decline" && sample.eligible !== true) || sample.attempted !== false ||
      !point(sample.position) || !point(sample.meeting) || !int(sample.observed_ms, 1, MAX_SAFE)) return false;
    const now = osMs(ctx);
    // os.time has whole-second precision; the sidecar enforces the exact 5 s age.
    if (!(sample.observed_ms < now + 1000 && sample.observed_ms >= now - 4000)) return false;
    for (const key of ["spawn_id", "map_id", "phase_mask", "x", "y", "z"]) if (sample.meeting[key] !== terms.meeting[key]) return false;
    if (decision !== "decline" && sample.position.map_id !== terms.meeting.map_id) return false;
    const current = await identity(ctx, player), currentPeer = await identity(ctx, peer);
    if (!current || !currentPeer || sessions.boot(ctx) !== boot) return false;
    for (const key of ["soul_id", "character_guid", "generation"] as const) {
      if (current[key] !== actor[key] || currentPeer[key] !== other[key]) return false;
    }
    const meeting = { ...copyPoint(sample.meeting), spawn_id: sample.meeting.spawn_id };
    // A new payload from whitelisted terms and the native observation: callers cannot overwrite native position,
    // freshness, identity or readiness.
    body = { kind: "rendezvous_offer", commitment_id: commitment, boot_id: boot, actor, peer: other, observed_ms: sample.observed_ms,
      decision, eligible: sample.eligible, attempted: false, position: copyPoint(sample.position),
      terms: { kind: "rendezvous", supplier_soul_id: terms.supplier_soul_id, recipient_soul_id: terms.recipient_soul_id,
        craft_operation_id: terms.craft_operation_id, demand_id: terms.demand_id, item_id: terms.item_id, count: terms.count, meeting } };
  } catch {
    return false;
  }
  if (F.pending.has(actor.soul_id)) return false;
  const event = uuid();
  body.event_id = event;
  F.pending.add(actor.soul_id);
  const path = dynamic ? "/native/meeting-rendezvous/evidence" : "/native/rendezvous/evidence";
  return (async () => {
    try {
      const r = await post(path, body);
      let outcome: OfferResult["outcome"] = "offer_unconfirmed";
      if (r.status === 200 && r.json && r.json.command_authorized === false && typeof r.json.duplicate === "boolean") {
        outcome = r.json.duplicate ? "offer_duplicate" : "offer_recorded";
      }
      // Event identity is a reference, not acceptance or dispatch authority.
      return { outcome, event };
    } finally {
      F.pending.delete(actor.soul_id);
    }
  })();
}

/** F.publish: the configured operator trial (AI_MMO_RENDEZVOUS_TRIAL_ID). false = preflight rejected. */
export function publishOffer(ctx: AdapterContext, player: number, peer: number, operation: unknown, commitment: unknown,
  terms: unknown, decision: unknown) {
  return offer(ctx, player, peer, operation, commitment, terms, decision, false);
}

/** F.publishDiscovered: native readiness must match an installed per-meeting permit; no configured-trial fallback. */
export function publishDiscoveredOffer(ctx: AdapterContext, player: number, peer: number, operation: unknown, commitment: unknown,
  terms: unknown, decision: unknown) {
  return offer(ctx, player, peer, operation, commitment, terms, decision, true);
}

// ---------- 30_rendezvous_results.lua --------------------------------------------------------

const TERMINAL = new Set(["wait_expired", "stalled", "expired", "interrupted", "cancelled"]);

interface ResultState {
  busy: boolean;
  dynamicActive: number;
  dynamicCount: number;
  dynamicPending: Set<string>;
}

function resultState(ctx: AdapterContext): ResultState {
  return ctx.state<ResultState>("meetings-results", () => ({ busy: false, dynamicActive: 0, dynamicCount: 0, dynamicPending: new Set() }));
}

export type ObservationResult = {
  outcome: "observation_recorded" | "observation_duplicate" | "observation_unconfirmed";
  event: string;
  projection: "meeting_observed" | "both_legs_ended" | "unconfirmed" | null;
};

async function result(ctx: AdapterContext, first: number, second: number, operation: unknown, commitment: unknown, spawn: unknown,
  dynamic: boolean): Promise<false | ObservationResult> {
  const F = resultState(ctx);
  const scoped = dynamic ? env.dynamicFlag() && operation === commitment : operation === env.trial();
  const boot = sessions.boot(ctx);
  if ((!dynamic && F.busy) || (dynamic && (F.dynamicPending.has(operation as string) || F.dynamicActive >= 20 || F.dynamicCount >= 10000)) ||
    !env.evidence() || !boot || !uuidLike(operation) || !scoped || !uuidLike(commitment) || !int(spawn, 1, MAX_U32)) return false;
  const actors: Actor[] = [];
  let sample: Json;
  try {
    if (!uuidLike(boot) || first === second) return false;
    for (const guid of [first, second]) {
      const a = await identity(ctx, guid);
      if (!a) return false;
      actors.push(a);
    }
    if (actors[0]!.soul_id === actors[1]!.soul_id || actors[0]!.character_guid === actors[1]!.character_guid) return false;
    const observed = await read(ctx, first, "rendezvous_pair", { peer: second, operation_id: operation, spawn_id: spawn });
    const s = observed?.sample;
    if (!record(s) || s.operation_id !== operation || s.spawn_id !== spawn || !int(s.observed_ms, 1, MAX_SAFE) ||
      !Array.isArray(s.actors) || s.actors.length !== 2) return false;
    for (let i = 0; i < 2; i++) {
      const guid = [first, second][i]!;
      const again = await identity(ctx, guid);
      if (sessions.boot(ctx) !== boot || !again || again.generation !== actors[i]!.generation || again.soul_id !== actors[i]!.soul_id ||
        guid !== actors[i]!.character_guid) return false;
      const o = s.actors[i];
      if (!record(o) || o.character_guid !== actors[i]!.character_guid || !int(o.checked_ms, 1, s.observed_ms) ||
        !(TERMINAL.has(o.state) || s.observed_ms - o.checked_ms <= 5000) || !record(o.position) || typeof o.eligible !== "boolean") return false;
    }
    sample = s;
  } catch {
    return false;
  }
  if ((!dynamic && F.busy) || (dynamic && F.dynamicPending.has(operation))) return false;
  const event = uuid();
  const body: Json = { format: "native-rendezvous-result-v1", event_id: event, operation_id: operation, commitment_id: commitment,
    boot_id: boot, spawn_id: spawn, observed_ms: sample.observed_ms, actors: [] };
  // Copy only native fields and locally confirmed identities, never caller prose.
  (sample.actors as Json[]).forEach((o, i) => {
    const p = o.position;
    body.actors.push({ actor: actors[i], checked_ms: o.checked_ms, state: o.state, eligible: o.eligible,
      position: { map_id: p.map_id, phase_mask: p.phase_mask, x: p.x, y: p.y, z: p.z } });
  });
  if (dynamic) {
    F.dynamicPending.add(operation);
    F.dynamicActive += 1;
    F.dynamicCount += 1;
  } else F.busy = true;
  const path = dynamic ? "/native/meeting-rendezvous/result" : "/native/rendezvous/result";
  return (async () => {
    let r: { status: number; json: Json | null };
    try {
      r = await post(path, body);
    } finally {
      if (dynamic) {
        F.dynamicPending.delete(operation);
        F.dynamicActive -= 1;
      } else F.busy = false;
    }
    let outcome: ObservationResult["outcome"] = "observation_unconfirmed";
    const reply = r.json;
    if (r.status === 200 && reply && reply.command_authorized === false && reply.reservations_releasable === false &&
      typeof reply.duplicate === "boolean") outcome = reply.duplicate ? "observation_duplicate" : "observation_recorded";
    let projection = reply ? reply.status : null;
    if (projection !== "meeting_observed" && projection !== "both_legs_ended" && projection !== "unconfirmed") projection = null;
    // Only a newly recorded result carries a fresh projection. Duplicate acknowledgements must not be interpreted as a
    // new meeting or stop.
    if (outcome !== "observation_recorded") projection = null;
    return { outcome, event, projection };
  })();
}

/** F.publish (the operator trial). */
export function publishResult(ctx: AdapterContext, first: number, second: number, operation: unknown, commitment: unknown, spawn: unknown) {
  return result(ctx, first, second, operation, commitment, spawn, false);
}

/** F.publishDiscovered (a discovered meeting). */
export function publishDiscoveredResult(ctx: AdapterContext, first: number, second: number, operation: unknown, commitment: unknown,
  spawn: unknown) {
  return result(ctx, first, second, operation, commitment, spawn, true);
}
