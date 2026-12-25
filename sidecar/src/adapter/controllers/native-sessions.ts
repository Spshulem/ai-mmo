// Native session evidence for the living-world cohort (lua/scripts/09_native_sessions.lua),
// fed by the engine's protocol v2 identity instead of a Lua reporter:
//
// - boot: the core's adapter.hello boot_id registers the native runtime
//   (/living-world/native/boot). A sidecar restart re-registers the same boot
//   with its stored start time.
// - cohort manifest: /living-world/native/cohort for this boot maps every
//   enrolled soul to its character guid. A partial manifest authorizes nothing;
//   it is refreshed every minute, three failed attempts back off for a minute.
// - mapping verification: each manifest body is confirmed by the authoritative
//   soul resolver (/playerbot/lookup), backing off 2^n s (max 60 s) on a miss or
//   mismatch, at most two lookups in flight.
// - sessions: actor.session (login, logout, and the engine's 5 s heartbeat for
//   adapter.config.cohort_guids) of a verified body becomes one
//   /living-world/native/session observation, oldest pending soul first, one in
//   flight, superseded by newer data, dropped after 25 s. A human in a bot body
//   retires its bot session.
//
// All calls are in-process (callRoute). Idle unless LIVING_WORLD_NATIVE_EVIDENCE_ENABLED
// and an explicit 1-50 soul cohort are configured, and on cores that do not hand
// the native_sessions feature to the sidecar (3.3.5 keeps 09_native_sessions.lua).

import type { RowDataPacket } from "mysql2";
import { pool } from "../../db.ts";
import { knownSoulForBot, soulForBot } from "../bot-souls.ts";
import { livingWorldCohortSouls } from "../cohort.ts";
import { featureRoutes } from "../feature-routes.ts";
import { callRoute, type AdapterContext, type Controller } from "../runtime.ts";
import { sessionOf } from "../v2.ts";

const MANIFEST_REFRESH_MS = 60_000;
const SESSION_FRESH_MS = 30_000;
const PENDING_DROP_MS = 25_000;

interface Target {
  expected: number;
  verified: boolean;
  pending: boolean;
  attempts: number;
  nextTry: number;
  lastError: string | null;
}

export interface NativeSessionEvent {
  boot_id: string;
  soul_id: number;
  character_guid: number;
  generation: number;
  sequence_number: number;
  online: boolean;
  is_bot: true;
  observed_ms: number;
}

interface SessionsState {
  bootId: string | null;
  ready: boolean;
  registering: boolean;
  nextBootTry: number;
  bootRetries: number;
  targets: Map<number, Target> | null;   // character guid -> manifest target
  manifestPending: boolean;
  manifestAttempts: number;
  nextManifest: number;
  manifestAt: number;
  lookups: number;
  sequence: number;
  order: number;
  pending: Map<number, NativeSessionEvent>;
  waiting: Map<number, number>;
  acknowledged: Map<number, NativeSessionEvent>;
  active: boolean;
  nextTry: number;
  retries: number;
  sends: number;
  accepted: number;
  failed: number;
  lastStatus: number;
  nextLog: number;
}

function sessions(ctx: AdapterContext): SessionsState {
  return ctx.state<SessionsState>("native-sessions", () => ({
    bootId: null, ready: false, registering: false, nextBootTry: 0, bootRetries: 0, targets: null,
    manifestPending: false, manifestAttempts: 0, nextManifest: 0, manifestAt: 0, lookups: 0, sequence: 0, order: 0,
    pending: new Map(), waiting: new Map(), acknowledged: new Map(), active: false, nextTry: 0, retries: 0,
    sends: 0, accepted: 0, failed: 0, lastStatus: 0, nextLog: 0,
  }));
}

/** The enrolled cohort (soul ids); [] disables the controller. */
export const sessionCohort: { souls: () => number[] } = { souls: () => livingWorldCohortSouls() };

interface RuntimeRow extends RowDataPacket {
  boot_id: string;
  started_ms: number | string;
}

async function startedMsFor(bootId: string, now: number): Promise<number> {
  try {
    const [rows] = await pool().execute<RuntimeRow[]>("SELECT boot_id,started_ms FROM soul_native_runtime WHERE singleton=1");
    if (rows[0] && String(rows[0].boot_id) === bootId) return Number(rows[0].started_ms);
  } catch {
    // A missing runtime row is a first registration.
  }
  return now;
}

interface SeqRow extends RowDataPacket {
  max_seq: number | string | null;
}

async function maxSequenceFor(bootId: string): Promise<number> {
  try {
    const [rows] = await pool().execute<SeqRow[]>(
      "SELECT COALESCE(MAX(sequence_number), 0) AS max_seq FROM soul_native_actor_session WHERE boot_id=?",
      [bootId]
    );
    const n = Number(rows[0]?.max_seq ?? 0);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  } catch {
    return 0;
  }
}

function backoff(attempts: number): number {
  return Math.min(2 ** Math.min(attempts, 6), 60) * 1000;
}

function registerBoot(ctx: AdapterContext, st: SessionsState): void {
  if (!st.bootId || st.ready || st.registering || ctx.now() < st.nextBootTry) return;
  st.registering = true;
  const boot = st.bootId;
  ctx.background("native-boot", async (bg) => {
    let ok = false;
    try {
      const started = await startedMsFor(boot, bg.now());
      const floorSeq = await maxSequenceFor(boot);
      if (st.bootId === boot && floorSeq > st.sequence) {
        st.sequence = floorSeq;
        for (const [soul, ev] of st.pending) {
          if (ev.boot_id === boot && ev.sequence_number <= st.sequence) {
            st.sequence += 1;
            st.pending.set(soul, { ...ev, sequence_number: st.sequence });
          }
        }
      }
      st.sends += 1;
      const res = await callRoute(featureRoutes.livingWorld, "/native/boot", { boot_id: boot, started_ms: started });
      st.lastStatus = res.status;
      ok = res.status >= 200 && res.status < 300 && st.bootId === boot;
    } finally {
      st.registering = false;
    }
    if (ok) {
      st.accepted += 1;
      st.ready = true;
      st.bootRetries = 0;
    } else {
      st.failed += 1;
      st.bootRetries = Math.min(st.bootRetries + 1, 6);
      st.nextBootTry = bg.now() + backoff(st.bootRetries);
    }
  });
}

function warmManifest(ctx: AdapterContext, st: SessionsState, cohort: number[]): void {
  const now = ctx.now();
  const stale = st.targets !== null && now - st.manifestAt >= MANIFEST_REFRESH_MS;
  if ((st.targets && !stale) || st.manifestPending || now < st.nextManifest || !st.bootId) return;
  // A transient startup outage must not disable cohort hints for the entire process. Three failed attempts enter a
  // minute cooldown before a new batch.
  if (st.manifestAttempts >= 3) st.manifestAttempts = 0;
  st.manifestPending = true;
  st.manifestAttempts += 1;
  const boot = st.bootId;
  ctx.background("native-cohort", async (bg) => {
    try {
      const res = await callRoute<{ boot_id?: string; members?: Array<{ soul_id: number; character_guid: number }> }>(
        featureRoutes.livingWorld, `/native/cohort?boot_id=${boot}`, null);
      if (res.status !== 200 || res.json?.boot_id !== boot || !Array.isArray(res.json.members)) return;
      const enrolled = new Set(cohort);
      const found = new Map<number, number>();
      const souls = new Set<number>();
      for (const m of res.json.members) {
        if (!enrolled.has(m.soul_id) || !(m.character_guid > 0) || found.has(m.character_guid) || souls.has(m.soul_id)) return;
        found.set(m.character_guid, m.soul_id);
        souls.add(m.soul_id);
      }
      // Partial manifests cannot authorize a subset of an enrolled cohort.
      if (found.size !== enrolled.size) return;
      const next = new Map<number, Target>();
      for (const [guid, soul] of found) {
        const prior = st.targets?.get(guid);
        next.set(guid, { expected: soul, verified: !!prior && prior.expected === soul && prior.verified, pending: false,
          attempts: 0, nextTry: 0, lastError: null });
      }
      st.targets = next;
      st.manifestAt = bg.now();
    } finally {
      st.manifestPending = false;
      st.nextManifest = bg.now() + (st.manifestAttempts >= 3 ? 60_000 : 10_000);
    }
  });
}

function warmMappings(ctx: AdapterContext, st: SessionsState): void {
  if (!st.targets || st.lookups >= 2) return;
  const now = ctx.now();
  let started = 0;
  for (const [guid, target] of st.targets) {
    if (st.lookups >= 2 || started >= 2) break;
    if (target.verified || target.pending || now < target.nextTry) continue;
    // The resolver is authoritative for mapping only; a session still needs a live bot body.
    target.pending = true;
    target.attempts += 1;
    st.lookups += 1;
    started += 1;
    ctx.background("native-mapping", async (bg) => {
      let resolved: number | null = null;
      let error: string | null = null;
      try {
        resolved = await soulForBot(bg, guid);
      } catch {
        error = "lookup_failed";
      } finally {
        st.lookups = Math.max(0, st.lookups - 1);
        target.pending = false;
      }
      if (resolved === target.expected) {
        target.verified = true;
        target.attempts = 0;
        target.nextTry = 0;
        target.lastError = null;
      } else {
        target.verified = false;
        target.lastError = resolved ? "identity_mismatch" : error ?? "not_found";
        target.nextTry = bg.now() + backoff(target.attempts);
      }
    });
  }
}

function mappedSoul(ctx: AdapterContext, st: SessionsState, guid: number, cohort: readonly number[]): number | null {
  if (st.targets) {
    const target = st.targets.get(guid);
    return target && target.verified ? target.expected : null;
  }
  // No manifest yet: the resolver's own cached answer for an enrolled soul (09_native_sessions.lua mapped()).
  const soul = knownSoulForBot(ctx, guid);
  return soul && cohort.includes(soul) ? soul : null;
}

/** Cold cache without a manifest: warm the resolver for bot bodies, at most two lookups in flight. */
function warmUnlisted(ctx: AdapterContext, st: SessionsState, guid: number): void {
  if (st.targets || st.lookups >= 2 || knownSoulForBot(ctx, guid)) return;
  st.lookups += 1;
  ctx.background("native-mapping", async (bg) => {
    try {
      await soulForBot(bg, guid);
    } catch {
      // A failed lookup is retried on the body's next session.
    } finally {
      st.lookups = Math.max(0, st.lookups - 1);
    }
  });
}

function enqueue(ctx: AdapterContext, st: SessionsState, soul: number, guid: number, generation: number, online: boolean): void {
  if (!st.bootId) return;
  st.sequence += 1;
  if (!st.waiting.has(soul)) {
    st.order += 1;
    st.waiting.set(soul, st.order);
  }
  st.pending.set(soul, {
    boot_id: st.bootId, soul_id: soul, character_guid: guid, generation, sequence_number: st.sequence,
    online, is_bot: true, observed_ms: ctx.now(),
  });
}

function drain(ctx: AdapterContext, st: SessionsState): void {
  const now = ctx.now();
  if (!st.ready || st.active || now < st.nextTry) return;
  // Oldest pending actor first, not fixed numeric order. A new heartbeat supersedes queued data.
  let selected: number | null = null;
  for (const soul of st.pending.keys()) {
    if (selected === null || st.waiting.get(soul)! < st.waiting.get(selected)!) selected = soul;
  }
  if (selected === null) return;
  const soul = selected;
  const event = st.pending.get(soul)!;
  if (now - event.observed_ms > PENDING_DROP_MS) {
    st.pending.delete(soul);
    st.waiting.delete(soul);
    return;
  }
  st.active = true;
  st.sends += 1;
  ctx.background("native-session", async (bg) => {
    let status = 0;
    try {
      status = (await callRoute(featureRoutes.livingWorld, "/native/session", event)).status;
    } catch {
      status = 0;
    } finally {
      st.active = false;
    }
    st.lastStatus = status;
    const ok = status >= 200 && status < 300;
    if (ok) {
      st.accepted += 1;
      st.retries = 0;
      st.nextTry = 0;
      st.acknowledged.set(soul, event);
      if (st.pending.get(soul) === event) {
        st.pending.delete(soul);
        st.waiting.delete(soul);
      }
    } else {
      st.failed += 1;
      st.retries = Math.min(st.retries + 1, 6);
      st.nextTry = bg.now() + backoff(st.retries);
      if (st.pending.get(soul) === event) {
        st.order += 1;
        st.waiting.set(soul, st.order);
      }
    }
    drain(bg, st);
  });
}

/** N.confirmed: the body's current session was acknowledged in this boot within 30 s. */
export function nativeSessionConfirmed(ctx: AdapterContext, guid: number): boolean {
  const st = sessions(ctx);
  const soul = mappedSoul(ctx, st, guid, sessionCohort.souls());
  const ack = soul ? st.acknowledged.get(soul) : undefined;
  const session = sessionOf(ctx, guid);
  return st.ready && !!ack && ack.online && ack.character_guid === guid && !!session && session.online &&
    session.player.is_bot && ack.generation === session.generation && ctx.now() - ack.observed_ms <= SESSION_FRESH_MS;
}

/** The registered native boot of this core (null until /native/boot succeeded). */
export function nativeSessionsReady(ctx: AdapterContext): string | null {
  const st = sessions(ctx);
  return st.ready ? st.bootId : null;
}

export function nativeSessionStatus(ctx: AdapterContext) {
  const st = sessions(ctx);
  let fresh = 0, verified = 0;
  for (const [soul, ack] of st.acknowledged) {
    const target = st.targets?.get(ack.character_guid);
    const current = !st.targets || (target?.expected === soul && target.verified);
    if (current && ack.online && ctx.now() - ack.observed_ms <= SESSION_FRESH_MS) fresh += 1;
  }
  for (const t of st.targets?.values() ?? []) if (t.verified) verified += 1;
  return { enabled: sessionCohort.souls().length > 0, ready: st.ready, active: st.active, pending: st.pending.size,
    fresh_acknowledged: fresh, targets: st.targets?.size ?? 0, verified_targets: verified,
    cohort_size: sessionCohort.souls().length, manifest_attempts: st.manifestAttempts, lookups: st.lookups,
    retries: st.retries, sends: st.sends, accepted: st.accepted, failed: st.failed, last_status: st.lastStatus };
}

function tick(ctx: AdapterContext, st: SessionsState, cohort: number[]): void {
  registerBoot(ctx, st);
  if (st.ready) {
    warmManifest(ctx, st, cohort);
    warmMappings(ctx, st);
  }
  drain(ctx, st);
  if (st.nextLog === 0) st.nextLog = ctx.now() + 60_000;
  if (ctx.now() >= st.nextLog) {
    st.nextLog = ctx.now() + 60_000;
    const s = nativeSessionStatus(ctx);
    console.log(`[adapter] native_sessions ready=${s.ready} active=${s.active} pending=${s.pending} acknowledged=${s.fresh_acknowledged} ` +
      `targets=${s.targets} verified_targets=${s.verified_targets} manifest_attempts=${s.manifest_attempts} lookups=${s.lookups} ` +
      `retries=${s.retries} sends=${s.sends} accepted=${s.accepted} failed=${s.failed} last_status=${s.last_status}`);
  }
}

export const nativeSessionsController: Controller<"adapter.hello" | "actor.session" | "world.snapshot"> = {
  name: "native-sessions",
  feature: "native_sessions",
  kinds: ["adapter.hello", "actor.session", "world.snapshot"],
  handle(ctx, event) {
    const cohort = sessionCohort.souls();
    if (cohort.length < 1 || cohort.length > 50) return;
    const st = sessions(ctx);
    if (event.kind === "adapter.hello") {
      if (!event.boot_id || event.boot_id === st.bootId) return;
      // A new engine boot: everything acknowledged for the old one is void.
      st.bootId = event.boot_id;
      st.ready = false;
      st.targets = null;
      st.pending.clear();
      st.waiting.clear();
      st.acknowledged.clear();
      st.nextBootTry = 0;
      st.nextManifest = 0;
      tick(ctx, st, cohort);
      return;
    }
    if (event.kind === "actor.session") {
      const guid = event.player.guid;
      if (event.player.is_bot && event.online) warmUnlisted(ctx, st, guid);
      const soul = mappedSoul(ctx, st, guid, cohort);
      if (soul) {
        // A human can log into a formerly bot-controlled body: retire its bot session; a remembered mapping never
        // promotes that human to a bot.
        enqueue(ctx, st, soul, guid, event.generation, event.online && event.player.is_bot);
      }
    }
    tick(ctx, st, cohort);
  },
};
