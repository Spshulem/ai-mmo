// 30_meeting_sites.lua, 31_meeting_site_publish.lua and 32_meeting_site_discovery.lua on protocol v2: advisory meeting
// site selection over bounded nearby anchors, the one published site observation, and the bounded discovery loop. No
// models, manifests, reservations, travel or consent; the engine's `meeting_site_candidates`, `meeting_site` and
// `delivery_stock` readers stand in for GetCreaturesInRange / Player:ReadMeetingSite / the bag scan.

import type { AdapterContext } from "../runtime.ts";
import {
  env, get, identity, int, log, matches, MAX_U32, online, osMs, post, read, record, seconds, sessions, soulOf, uuid, type Actor, type Json,
} from "./common.ts";

// ---------- 30_meeting_sites.lua ---------------------------------------------------------------

interface SiteState {
  outcome?: string;
  publishBusy: boolean;
  discoveryBusy: boolean;
  discoveryOutcome: string;
  cursor: number;
}

function siteState(ctx: AdapterContext): SiteState {
  return ctx.state<SiteState>("meetings-sites", () => ({ publishBusy: false, discoveryBusy: false, discoveryOutcome: "disabled", cursor: 0 }));
}

export interface SiteChoice {
  site: Json;
  boot_id: string;
  command_authorized: false;
  path_verified: false;
  scope: "bounded_nearby_candidates";
}

/** F.choose(first, second): the nearest shared, reachable anchor of the two actors. Advisory only. */
export async function chooseMeetingSite(ctx: AdapterContext, first: number, second: number): Promise<SiteChoice | undefined> {
  const F = siteState(ctx);
  const boot = sessions.boot(ctx);
  if (!env.evidence() || !boot) return undefined;
  let stage = "actor_scope";
  let result: SiteChoice | undefined;
  let ok = true;
  try {
    const must = (v: unknown) => { if (!v) throw new Error(stage); };
    must(first !== second);
    const scope = await read(ctx, first, "meeting_site_candidates", { peer: second });
    must(scope && scope.same_map === true && scope.open_world === true);
    const refs: Array<{ guid: number; generation: number; soul: number }> = [];
    for (const guid of [first, second]) {
      const soul = await soulOf(ctx, guid);
      const generation = sessions.generation(ctx, guid);
      must(soul !== null && generation !== null && sessions.confirmed(ctx, guid) && sessions.enrolled(soul));
      refs.push({ guid, generation: generation!, soul: soul! });
    }
    stage = "native_site";
    const candidates: Array<{ spawn: number; score: number }> = [];
    const seen = new Set<number>();
    const raw = process.env.AI_MMO_MEETING_ANCHOR_SPAWN_ID;
    const configured = raw === undefined || raw.trim() === "" ? NaN : Number(raw);
    if (int(configured, 1, MAX_U32)) {
      seen.add(configured);
      candidates.push({ spawn: configured, score: -1 });
    }
    // Native range queries are limited to local grids (32 creatures within 100 yd of each actor), never a realm-wide
    // scan. Anchors may be neutral to both actors: the site reader validates map, phase, spawn and both distances.
    for (const c of Array.isArray(scope!.candidates) ? scope!.candidates : []) {
      if (!record(c) || !int(c.spawn_id, 1, MAX_U32) || seen.has(c.spawn_id) || typeof c.score !== "number" || !Number.isFinite(c.score)) continue;
      seen.add(c.spawn_id);
      candidates.push({ spawn: c.spawn_id, score: c.score });
    }
    candidates.sort((a, b) => a.score === b.score ? a.spawn - b.spawn : a.score - b.score);
    let best: { score: number; site: Json } | undefined;
    for (const candidate of candidates.slice(0, 8)) {
      const read2 = await read(ctx, first, "meeting_site", { peer: second, spawn_id: candidate.spawn });
      const s = read2?.site;
      const now = seconds(ctx);
      if (record(s) && s.spawn_id === candidate.spawn && s.first_guid === refs[0]!.guid && s.second_guid === refs[1]!.guid &&
        typeof s.observed_ms === "number" && s.observed_ms < (now + 1) * 1000 && s.observed_ms >= now * 1000 - 4000 &&
        typeof s.first_distance === "number" && typeof s.second_distance === "number" && s.first_distance >= 0 &&
        s.first_distance <= 5000 && s.second_distance >= 0 && s.second_distance <= 5000) {
        const score = Math.max(s.first_distance, s.second_distance);
        if (!best || score < best.score || (score === best.score && s.spawn_id < best.site.spawn_id)) best = { score, site: s };
      }
    }
    if (best) {
      stage = "identity_revalidation";
      must(sessions.boot(ctx) === boot);
      for (const [i, guid] of [first, second].entries()) {
        must(sessions.confirmed(ctx, guid) && sessions.generation(ctx, guid) === refs[i]!.generation && (await soulOf(ctx, guid)) === refs[i]!.soul);
      }
      result = { site: best.site, boot_id: boot, command_authorized: false, path_verified: false, scope: "bounded_nearby_candidates" };
    }
  } catch {
    ok = false;
  }
  const next = ok && result ? "site_selected" : stage;
  if (F.outcome !== next) {
    F.outcome = next;
    log(`meeting_site_selection outcome=${next}`);
  }
  return ok ? result : undefined;
}

// ---------- 31_meeting_site_publish.lua --------------------------------------------------------

/**
 * F.publish(first, second, opportunity): publish one observed destination, never consent or a movement command.
 * false = preflight rejected; else site_recorded | site_unconfirmed with the event id.
 */
export async function publishMeetingSite(ctx: AdapterContext, first: number, second: number, opportunity: unknown):
  Promise<false | { outcome: "site_recorded" | "site_unconfirmed"; event: string }> {
  const F = siteState(ctx);
  const boot = sessions.boot(ctx);
  if (!env.evidence() || F.publishBusy || !boot) return false;
  F.publishBusy = true;
  let body: Json;
  try {
    const q = opportunity as Json;
    const now = seconds(ctx);
    if (!record(q) || q.boot_id !== boot || typeof q.checked_ms !== "number" || !(q.checked_ms < (now + 1) * 1000 &&
      q.checked_ms >= now * 1000 - 4000)) return false;
    const t = q.terms;
    if (!record(t) || !int(t.item_id, 1, Number.MAX_SAFE_INTEGER) || !int(t.count, 1, Number.MAX_SAFE_INTEGER)) return false;
    const stock = await read(ctx, first, "delivery_stock", { item_id: t.item_id, count: t.count });
    if (!stock || stock.available !== true) return false;
    const actors: Actor[] = [];
    for (const [i, guid] of [first, second].entries()) {
      const a = i === 0 ? q.supplier : q.recipient;
      if (!record(a) || !(await matches(ctx, guid, a as Actor))) return false;
      actors.push({ soul_id: a.soul_id, character_guid: a.character_guid, generation: a.generation });
    }
    const selected = await chooseMeetingSite(ctx, first, second);
    if (!selected || selected.boot_id !== sessions.boot(ctx) || selected.command_authorized !== false) return false;
    const site: Json = {};
    for (const k of ["first_guid", "second_guid", "observed_ms", "spawn_id", "map_id", "phase_mask", "x", "y", "z", "first_distance",
      "second_distance"]) site[k] = selected.site[k];
    body = { kind: "meeting_site_observation", event_id: uuid(), boot_id: selected.boot_id, supplier: actors[0], recipient: actors[1], site,
      terms: { craft_operation_id: t.craft_operation_id, demand_id: t.demand_id, item_id: t.item_id, count: t.count } };
  } catch {
    return false;
  } finally {
    F.publishBusy = false;
  }
  F.publishBusy = true;
  try {
    const r = await post("/native/meeting-sites", body);
    const confirmed = r.status === 200 && r.json && r.json.event_id === body.event_id && typeof r.json.duplicate === "boolean" &&
      r.json.command_authorized === false;
    return { outcome: confirmed ? "site_recorded" : "site_unconfirmed", event: body.event_id };
  } finally {
    F.publishBusy = false;
  }
}

// ---------- 32_meeting_site_discovery.lua ------------------------------------------------------

export const discoveryEnabled = () => process.env.AI_MMO_MEETING_SITE_DISCOVERY_ENABLED === "1" && env.evidence();

function setDiscoveryOutcome(F: SiteState, value: string): void {
  if (F.discoveryOutcome !== value) {
    F.discoveryOutcome = value;
    log(`meeting_site_discovery outcome=${value}`);
  }
}

/** O.tick(): one bounded observation round (60 s cadence). Resolves when the round finished. */
export async function discoveryTick(ctx: AdapterContext): Promise<void> {
  const F = siteState(ctx);
  if (!discoveryEnabled()) return;
  if (F.discoveryOutcome === "disabled") setDiscoveryOutcome(F, "waiting");
  const boot = sessions.boot(ctx);
  if (F.discoveryBusy || !boot || boot.length !== 36 || /[^0-9a-f-]/.test(boot)) return;
  F.discoveryBusy = true;
  try {
    const r = await get(`/native/delivery-opportunities?boot_id=${boot}`);
    const q0 = r.json;
    if (r.status !== 200 || !q0 || sessions.boot(ctx) !== boot || q0.boot_id !== boot || q0.command_authorized !== false ||
      q0.revalidation_required !== true || !Array.isArray(q0.opportunities) || q0.opportunities.length > 20) {
      return setDiscoveryOutcome(F, "discovery_unavailable");
    }
    if (q0.opportunities.length === 0) return setDiscoveryOutcome(F, "no_current_opportunity");
    F.cursor = (F.cursor % q0.opportunities.length) + 1;
    const q = q0.opportunities[F.cursor - 1];
    if (!record(q) || !record(q.supplier) || !record(q.recipient)) return setDiscoveryOutcome(F, "invalid_opportunity");
    const first = online(ctx, q.supplier.character_guid), second = online(ctx, q.recipient.character_guid);
    if (!first || !second) return setDiscoveryOutcome(F, "actors_unavailable");
    let published: Awaited<ReturnType<typeof publishMeetingSite>>;
    try {
      published = await publishMeetingSite(ctx, first, second, q);
    } catch {
      published = false;
    }
    if (!published) return setDiscoveryOutcome(F, "site_unavailable");
    if (published.outcome !== "site_recorded") return setDiscoveryOutcome(F, "site_unconfirmed");
    const plan = await post("/native/meeting-plans", { event_id: published.event });
    const p = plan.json;
    setDiscoveryOutcome(F, plan.status === 200 && p && p.command_authorized === false && p.native_offer_required === true &&
      p.state === "current" && sessions.boot(ctx) === boot ? "plan_recorded" : "plan_unconfirmed");
  } catch {
    setDiscoveryOutcome(F, "discovery_unconfirmed");
  } finally {
    F.discoveryBusy = false;
  }
}

export function discoveryOutcome(ctx: AdapterContext): string {
  return siteState(ctx).discoveryOutcome;
}

void identity;
void osMs;
