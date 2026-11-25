// F9 dungeon encounter motor (lua/scripts/12_continuous_dungeon_encounter.lua) on protocol v2.
//
// Persisted dispatch -> five own native reservations -> one-shot DB consumes. A separately gated finite action
// transports one exact native swing / approach / cast ticket; this side never attacks, moves, loots, caches
// current=true permits or emits wins. Every fact comes from the engine's own `dungeon_encounter` reader
// (ReadSoulDungeonEncounter); the per-member `dungeon_encounter` lease is the native mailbox: its start is
// SubmitSoulDungeonEncounter, its steps the consume acknowledgment and the action tickets, its cancel
// CancelSoulDungeonEncounter. The lease's own terminal is informational only.
//
// Idle on cores that do not hand `dungeon_encounter` to the sidecar (3.3.5 keeps its Lua).

import { randomUUID } from "node:crypto";
import { soulForBot } from "./bot-souls.ts";
import { bodyOf, hubBoot, lifeHub, readerFields, tryObserve } from "./continuous-life.ts";
import { fixedCohortSize, parseCohort } from "./controllers/social-callout.ts";
import { featureRoutes } from "./feature-routes.ts";
import { enqueueLifeEvent } from "./life-events.ts";
import { callRoute, type AdapterContext, type Controller } from "./runtime.ts";
import { lease, type LeaseHandle } from "./v2.ts";
import { DEADMINES_LFG_DUNGEON_ID, DEADMINES_MAP_ID } from "../soul-runtime/dungeon-ids.ts";

const MAX_SAFE = 9007199254740991;
const MAX_U32 = 4294967295;

type Row = Record<string, any>;

// ---------- seams (env, CreateLuaEvent timers, the 1 s driver, peer families) ----------------

/** CreateLuaEvent timeouts. Tests replace `after`. */
export const encounterTimers: { after(ms: number, fn: () => void): () => void } = {
  after(ms, fn) {
    const t = setTimeout(fn, ms);
    (t as { unref?: () => void }).unref?.();
    return () => clearTimeout(t);
  },
};

/** The 1 s RegisterServerEvent(13) driver. Tests turn the loop off and call drive() themselves. */
export const dungeonDriver: { loop: boolean } = { loop: true };

/** AI_MMO.continuous_dungeon.bodies (F7 preparation): bodies a preparation still owns. F7 installs its set. */
export const dungeonPeers: { preparationBodies: (ctx: AdapterContext) => ReadonlySet<number> } = {
  preparationBodies: () => new Set(),
};

/** AI_MMO.continuous_dungeon_loot.track (F10), installed by dungeon-loot.ts. */
export const encounterHooks: {
  trackLoot: ((ctx: AdapterContext, guid: number, generation: number, soul: number, boot: string, defeat: number) => boolean) | null;
} = { trackLoot: null };

/** The fixed cohort AI_MMO_SOUL_AUTONOMOUS_DUEL_GUIDS (exactly AI_MMO_FIXED_COHORT_SIZE ids), else empty. */
export function selectedCohort(env: Record<string, string | undefined> = process.env): Set<number> {
  return parseCohort(env.AI_MMO_SOUL_AUTONOMOUS_DUEL_GUIDS, fixedCohortSize(env.AI_MMO_FIXED_COHORT_SIZE));
}

export function encounterEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return selectedCohort(env).size > 0 && env.AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED === "1" &&
    env.AI_MMO_SOUL_DUNGEON_ENABLED === "1";
}

// ---------- value checks (the Lua integer/uuid/split/decimal) ----------------

export const integer = (v: unknown, max: number, zero = false): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= (zero ? 0 : 1) && v <= max;
export const uuid = (v: unknown): v is string =>
  typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v);
const isObject = (v: unknown): v is Row => typeof v === "object" && v !== null && !Array.isArray(v);

/** Exactly n non-empty parts, else null. */
export function split(value: unknown, separator: string, n: number): string[] | null {
  if (typeof value !== "string") return null;
  const parts = value.split(separator);
  if (parts.length !== n || parts.some((p) => p === "")) return null;
  return parts;
}

/** Canonical decimal (no sign, no leading zero, <= 16 digits) within [zero ? 0 : 1, max]. */
export function decimal(text: string | undefined, max: number, zero = false): number | null {
  if (text === undefined || text.length > 16 || !/^\d+$/.test(text) || (text.length > 1 && text[0] === "0")) return null;
  const n = Number(text);
  return integer(n, max, zero) ? n : null;
}

const osTime = (ctx: AdapterContext) => Math.floor(ctx.now() / 1000);

/** sidecar_post_async / sidecar_get_async + CreateLuaEvent(done(0,nil), ms): one settled answer, 0 on timeout. */
export function post(path: string, body: unknown, timeoutMs: number): Promise<{ status: number; json: any }> {
  return new Promise((resolve) => {
    let finished = false;
    const once = (status: number, json: any) => {
      if (finished) return;
      finished = true;
      cancelTimer();
      resolve({ status, json });
    };
    const cancelTimer = encounterTimers.after(timeoutMs, () => once(0, null));
    callRoute(featureRoutes.continuousLife, path, body)
      .then((r) => once(r.status, r.json))
      .catch(() => once(0, null));
  });
}

// ---------- state ----------------

interface Member {
  soul_id: number;
  lease_id: string;
  character_guid: number;
  wire: string;
  native_generation: number;
  actor_generation: number;
  role: number;
}

export interface Run {
  boot: string;
  id: string;
  dispatch: string;
  expires: number;
  members: Member[];
  handles: Array<LeaseHandle | null>;
  terminals: Array<Row | undefined>;
  delivered: boolean[];
  consumeSent: boolean[] | null;
  checkPending: boolean;
  nextCheck: number;
  meleePending: boolean[];
  retireAt: number;
}

interface EncounterState {
  active: Map<string, Run>;
  retired: Map<string, Run>;
  bodies: Map<number, Run>;
  seen: Set<string>;
  seenCount: number;
  claimSeen: Set<string>;
  claimCount: number;
  pending: number;
  nextPoll: number;
  pollPending: boolean;
  candidatePollPending: boolean;
  observationNext: Map<string, number>;
  observationCount: number;
  driving: boolean;
  looping: boolean;
}

export function encounterState(ctx: AdapterContext): EncounterState {
  return ctx.state<EncounterState>("dungeon-encounter", () => ({
    active: new Map(), retired: new Map(), bodies: new Map(), seen: new Set(), seenCount: 0, claimSeen: new Set(),
    claimCount: 0, pending: 0, nextPoll: 0, pollPending: false, candidatePollPending: false, observationNext: new Map(),
    observationCount: 0, driving: false, looping: false,
  }));
}

/** E.bodies: the cohort bodies an active encounter owns (F7 reads it as AI_MMO.continuous_dungeon_encounter.bodies). */
export function encounterBodies(ctx: AdapterContext): ReadonlySet<number> {
  return new Set(encounterState(ctx).bodies.keys());
}

const preparationOwns = (ctx: AdapterContext, guid: number) => dungeonPeers.preparationBodies(ctx).has(guid);

// ---------- decode (persisted dispatch -> five exact owner wires) ----------------

export function decodeDispatch(ctx: AdapterContext, t: unknown): Run | null {
  const E = encounterState(ctx);
  const selected = selectedCohort();
  const boot = hubBoot(ctx);
  const nowMs = osTime(ctx) * 1000;
  if (!encounterEnabled() || !boot || !isObject(t) || t.boot_id !== boot || !uuid(t.boot_id) || !uuid(t.encounter_id) ||
      !uuid(t.dispatch_id) || t.native_execution_observed !== false ||
      t.evidence_source !== "persisted_dungeon_encounter_dispatch" || !integer(t.expires_at_ms, MAX_SAFE) ||
      t.expires_at_ms <= nowMs || t.expires_at_ms - nowMs > 121000 || !Array.isArray(t.members) || t.members.length !== 5) return null;
  const run: Run = { boot: t.boot_id, id: t.encounter_id, dispatch: t.dispatch_id, expires: t.expires_at_ms, members: [],
    handles: [null, null, null, null, null], terminals: [], delivered: [], consumeSent: null, checkPending: false, nextCheck: 0,
    meleePending: [], retireAt: 0 };
  const souls = new Set<number>(), leases = new Set<string>();
  let common: string | null = null;
  for (let i = 0; i < 5; i++) {
    const m = t.members[i];
    if (!isObject(m) || !integer(m.soul_id, MAX_SAFE) || souls.has(m.soul_id) || !uuid(m.lease_id) || leases.has(m.lease_id) ||
        !integer(m.character_guid, MAX_U32) || !selected.has(m.character_guid) || E.bodies.has(m.character_guid) ||
        (i > 0 && m.character_guid <= run.members[i - 1]!.character_guid) || typeof m.wire !== "string" || m.wire.length > 2048) return null;
    const f = split(m.wire, "|", 15);
    if (!f || f[0] !== "enc1" || f[1] !== run.boot || f[2] !== run.id || f[3] !== run.dispatch ||
        decimal(f[4], MAX_U32) !== m.character_guid || f[5] !== String(dungeonIdOf()) || f[6] !== String(dungeonMapOf()) ||
        decimal(f[13], MAX_SAFE) !== run.expires || f[14]!.length > 1024 || f[12]!.length !== 16 || !/^[0-9a-f]+$/.test(f[12]!) ||
        f[12] === "0000000000000000") return null;
    for (let k = 7; k <= 11; k++) if (decimal(f[k], MAX_U32) === null) return null;
    const signature = [...f.slice(0, 4), "owner", ...f.slice(5)].join("|");
    if (common !== null && signature !== common) return null;
    common = signature;
    const roster = split(f[14], ";", 5);
    if (!roster) return null;
    const own = split(roster[i], ":", 5);
    if (!own || decimal(own[0], MAX_U32) !== m.character_guid || own[4] !== m.lease_id ||
        decimal(own[1], MAX_SAFE) === null || decimal(own[2], MAX_SAFE, true) === null ||
        (own[3] !== "2" && own[3] !== "4" && own[3] !== "8")) return null;
    souls.add(m.soul_id);
    leases.add(m.lease_id);
    run.members.push({ soul_id: m.soul_id, lease_id: m.lease_id, character_guid: m.character_guid, wire: m.wire,
      native_generation: Number(own[1]), actor_generation: Number(own[2]), role: Number(own[3]) });
  }
  const roles: Record<number, number> = { 2: 0, 4: 0, 8: 0 };
  for (const m of run.members) roles[m.role] = (roles[m.role] ?? 0) + 1;
  if (roles[2] !== 1 || roles[4] !== 1 || roles[8] !== 3) return null;
  return run;
}

// The wire's dungeon/map fields are the dialect's (dungeon-ids.ts).
const dungeonIdOf = () => DEADMINES_LFG_DUNGEON_ID;
const dungeonMapOf = () => DEADMINES_MAP_ID;

/** resolve(run, i): the same online body, generation and soul as the dispatch, in this boot. */
async function resolve(ctx: AdapterContext, run: Run, i: number) {
  const m = run.members[i]!;
  if (hubBoot(ctx) !== run.boot) return null;
  const p = bodyOf(ctx, m.character_guid);
  if (!p || p.player.guid !== m.character_guid || !selectedCohort().has(m.character_guid) ||
      p.generation !== m.actor_generation) return null;
  let soul: number | null = null;
  try {
    soul = await soulForBot(ctx, m.character_guid);
  } catch {
    soul = null;
  }
  const again = bodyOf(ctx, m.character_guid);
  return soul === m.soul_id && again && again.generation === m.actor_generation ? again : null;
}

/** p:ReadSoulDungeonEncounter(lease): the reader's mailbox, or null. */
async function readMailbox(ctx: AdapterContext, guid: number, generation: number, leaseId: string): Promise<Row | null> {
  const data = await tryObserve(ctx, guid, generation, ["dungeon_encounter"], { lease_id: leaseId });
  const row = data?.dungeon_encounter?.mailbox;
  return isObject(row) ? row : null;
}

async function stop(ctx: AdapterContext, run: Run): Promise<void> {
  const E = encounterState(ctx);
  if (E.active.get(run.id) !== run) return;
  E.active.delete(run.id);
  run.retireAt = osTime(ctx) + 30;
  E.retired.set(run.id, run);
  for (let i = 0; i < run.members.length; i++) {
    const m = run.members[i]!;
    if (E.bodies.get(m.character_guid) === run) E.bodies.delete(m.character_guid);
  }
  for (let i = 0; i < run.members.length; i++) {
    const p = await resolve(ctx, run, i);
    if (p) run.handles[i]?.cancel("stop");
  }
}

// ---------- terminals (copied own native facts only) ----------------

const TERMINAL_REASONS: Record<string, Set<string>> = {
  denied: new Set(["native_encounter_admission_denied"]),
  cancelled: new Set(["native_cancelled"]),
  expired: new Set(["encounter_lease_expired"]),
  failed: new Set(["native_encounter_scope_changed", "native_encounter_replay_unavailable", "native_encounter_replay_uncertain",
    "native_encounter_readiness_changed", "native_encounter_consume_denied", "native_encounter_path_unavailable"]),
};
const LOOT_KEYS = ["evidence_source", "defeat_action_id", "target_guid", "target_entry", "observed_at_ms", "map_id", "instance_id",
  "group_guid", "phase_mask", "target_phase_mask", "loot_method", "distance_yards", "native_loot_allowed", "copper_available",
  "actor_in_combat", "execution_available", "custody_observed", "inventory_capacity_verified"] as const;

function sameRead(run: Run, m: Member, r: Row | null): r is Row {
  return !!r && r.boot_id === run.boot && r.encounter_id === run.id && r.dispatch_id === run.dispatch && r.lease_id === m.lease_id &&
    r.character_guid === m.character_guid && r.native_generation === m.native_generation &&
    r.actor_generation === m.actor_generation && r.expires_at_ms === run.expires &&
    r.evidence_source === "native_encounter_owner_bridge" && r.gameplay_completion_observed === false;
}

/** The terminal payload for one member's own read, or null (no boundary yet). */
export function terminalPayload(run: Run, m: Member, r: Row): Row | null {
  let phase = r.phase, reason = r.reason, at = r.observed_at_ms;
  let defeat: Row | undefined;
  const f = split(m.wire, "|", 15);
  if (r.target_defeat_observed === true && r.defeat_evidence_source === "native_unit_kill_action" && uuid(r.defeat_action_id) &&
      integer(r.defeat_spell_id, MAX_U32, true) && integer(r.defeat_observed_at_ms, MAX_SAFE) && r.defeat_observed_at_ms < run.expires &&
      f && r.defeat_target_guid === f[12] && r.defeat_target_entry === Number(f[11])) {
    phase = "encounter_ended";
    reason = "native_exact_target_defeated";
    at = r.defeat_observed_at_ms;
    defeat = { action_id: r.defeat_action_id, spell_id: r.defeat_spell_id, target_guid: r.defeat_target_guid,
      target_entry: r.defeat_target_entry, observed_at_ms: at, evidence_source: r.defeat_evidence_source };
  }
  if (!integer(at, MAX_SAFE) || !(defeat || (TERMINAL_REASONS[phase]?.has(reason) ?? false))) return null;
  // Absent defeat evidence stays absent, never fabricated.
  const receipt: Row = { lease_id: m.lease_id, encounter_id: run.id, dispatch_id: run.dispatch, boot_id: run.boot,
    character_guid: m.character_guid, native_generation: m.native_generation, actor_generation: m.actor_generation,
    expires_at_ms: run.expires, observed_at_ms: at, phase, reason, evidence_source: r.evidence_source,
    gameplay_completion_observed: false, ...(defeat ? { defeat } : {}) };
  if (defeat && isObject(r.loot_observation)) {
    // Copy the native optional observation; never retain the reader's object across retries.
    const loot = r.loot_observation, copy: Row = {};
    for (const key of LOOT_KEYS) if (loot[key] !== undefined) copy[key] = loot[key];
    copy.items = [];
    if (Array.isArray(loot.items) && loot.items.length <= 16) {
      for (const item of loot.items) {
        if (isObject(item)) copy.items.push({ slot: item.slot, item_id: item.item_id, count: item.count,
          blocked_by_native_distribution: item.blocked_by_native_distribution });
      }
    }
    receipt.loot_observation = copy;
  }
  return { execution_lease_id: m.lease_id, reason, dungeon_encounter_receipt: receipt, available_adapters: [] };
}

async function collectTerminals(ctx: AdapterContext, run: Run, reads: Map<number, Row | null>): Promise<{ boundary: boolean; delivered: number }> {
  let boundary = false, delivered = 0;
  for (let i = 0; i < run.members.length; i++) {
    const m = run.members[i]!;
    const p = await resolve(ctx, run, i);
    if (p && !run.terminals[i]) {
      const r = reads.has(i) ? reads.get(i)! : await readMailbox(ctx, m.character_guid, m.actor_generation, m.lease_id);
      reads.set(i, r);
      if (sameRead(run, m, r)) {
        const payload = terminalPayload(run, m, r);
        if (payload) {
          run.terminals[i] = JSON.parse(JSON.stringify(payload));
          boundary = true;
        }
      }
    }
    const payload = run.terminals[i];
    if (p && payload && !run.delivered[i]) {
      const receipt = payload.dungeon_encounter_receipt as Row;
      const kind = receipt.phase === "encounter_ended" ? "dungeon.encounter.ended" : "dungeon.encounter.failed";
      const sent = enqueueLifeEvent(ctx, { guid: m.character_guid, generation: m.actor_generation }, m.soul_id, kind,
        `dungeon:encounter:${m.lease_id}:terminal`, JSON.parse(JSON.stringify(payload)), receipt.observed_at_ms);
      if (sent) {
        run.delivered[i] = true;
        const defeat = receipt.defeat as Row | undefined;
        if (defeat) encounterHooks.trackLoot?.(ctx, m.character_guid, m.actor_generation, m.soul_id, run.boot, defeat.observed_at_ms);
      }
    }
    if (run.delivered[i]) delivered += 1;
  }
  return { boundary, delivered };
}

// ---------- accept (persisted dispatch -> five native mailboxes) ----------------

export async function accept(ctx: AdapterContext, t: unknown): Promise<boolean> {
  const E = encounterState(ctx);
  const run = decodeDispatch(ctx, t);
  if (!run || E.seen.has(run.id) || E.seenCount >= 12800) return false;
  // Validate all bodies before touching any mailbox; never read outside the pilot.
  for (let i = 0; i < 5; i++) {
    const m = run.members[i]!;
    if (preparationOwns(ctx, m.character_guid)) return false;
    const p = bodyOf(ctx, m.character_guid);
    if (!p || p.generation !== m.actor_generation) return false;
    let soul: number | null = null;
    try {
      soul = await soulForBot(ctx, m.character_guid);
    } catch {
      soul = null;
    }
    if (soul !== m.soul_id) return false;
  }
  if (E.seen.has(run.id) || E.seenCount >= 12800) return false;
  for (const m of run.members) if (E.bodies.has(m.character_guid)) return false;
  E.seen.add(run.id);
  E.seenCount += 1;
  E.active.set(run.id, run);
  for (const m of run.members) E.bodies.set(m.character_guid, run);
  for (let i = 0; i < 5; i++) {
    const m = run.members[i]!;
    const p = await resolve(ctx, run, i);
    let ok = false;
    if (p && E.active.get(run.id) === run) {
      const h = lease(ctx, { lease_id: m.lease_id, adapter: "dungeon_encounter",
        fence: { boot_id: run.boot, guid: m.character_guid, generation: m.actor_generation,
          native_generation: m.native_generation, expires_at_ms: run.expires },
        params: { wire: m.wire } });
      run.handles[i] = h;
      ok = (await h.admitted).admitted === true;
    }
    if (!ok) {
      await stop(ctx, run);
      return false;
    }
  }
  return true; // enqueued values, not consumed, permitted or gameplay
}

function input(run: Run): Row {
  return { boot_id: run.boot, encounter_id: run.id, dispatch_id: run.dispatch, lease_ids: run.members.map((m) => m.lease_id) };
}

async function step(run: Run, i: number, name: string, params: Row): Promise<boolean> {
  const h = run.handles[i];
  if (!h) return false;
  try {
    await h.step(name, params);
    return true;
  } catch {
    return false;
  }
}

async function consume(ctx: AdapterContext, run: Run, i: number): Promise<void> {
  if (!run.consumeSent || run.consumeSent[i]) return;
  run.consumeSent[i] = true;
  const E = encounterState(ctx);
  const m = run.members[i]!;
  const request = { ...input(run), owner_soul_id: m.soul_id, owner_lease_id: m.lease_id, wire: m.wire };
  const res = await post("/dungeon-encounters/consume", request, 8000);
  if (E.active.get(run.id) !== run) return;
  const result = res.json;
  const p = await resolve(ctx, run, i);
  if (res.status !== 200 || !isObject(result) || result.consumed !== true || result.native_execution_observed !== false || !p ||
      !encounterEnabled() || osTime(ctx) * 1000 >= run.expires) {
    await stop(ctx, run);
    return;
  }
  // Acknowledge exactly once, only on this resolved owner and original wire.
  if (!(await step(run, i, "consume_ack", { consumed: true }))) await stop(ctx, run);
}

async function current(ctx: AdapterContext, run: Run): Promise<void> {
  if (run.checkPending || osTime(ctx) < run.nextCheck) return;
  run.checkPending = true;
  run.nextCheck = osTime(ctx) + 2;
  const E = encounterState(ctx);
  const res = await post("/dungeon-encounters/current", input(run), 8000);
  run.checkPending = false;
  if (E.active.get(run.id) !== run) return;
  const r = res.json;
  if (res.status !== 200 || !isObject(r) || r.boot_id !== run.boot || r.encounter_id !== run.id || r.dispatch_id !== run.dispatch ||
      r.current !== true || r.native_execution_observed !== false || !encounterEnabled() || osTime(ctx) * 1000 >= run.expires) {
    await stop(ctx, run);
  }
  // No cached current=true permit is stored or passed to any motor.
}

async function motor(ctx: AdapterContext, run: Run, i: number, native: Row): Promise<void> {
  const E = encounterState(ctx);
  const m = run.members[i]!;
  const kind = native.cast_ready === true ? "cast" : native.approach_needed === true ? "approach" : "melee";
  if (process.env.AI_MMO_SOUL_DUNGEON_MOTOR_ENABLED !== "1" || (kind === "melee" && (m.role === 4 || native.melee_ready !== true)) ||
      native.cast_action_pending === true || native.approach_action_pending === true || native.melee_action_pending === true ||
      run.meleePending[i]) return;
  const id = randomUUID();
  const request: Row = { ...input(run), owner_soul_id: m.soul_id, owner_lease_id: m.lease_id, wire: m.wire, action_id: id };
  if (kind === "cast") {
    if (!integer(native.cast_spell_id, MAX_U32) || typeof native.cast_recipient_guid !== "string" ||
        native.cast_recipient_guid.length !== 16 || !/^[0-9a-f]+$/.test(native.cast_recipient_guid) ||
        typeof native.cast_heal !== "boolean" || (native.cast_heal && m.role !== 4) || (!native.cast_heal && m.role === 4)) {
      await stop(ctx, run);
      return;
    }
    request.spell_id = native.cast_spell_id;
    request.recipient_guid = native.cast_recipient_guid;
    request.heal = native.cast_heal;
  }
  run.meleePending[i] = true;
  const res = await post(`/dungeon-encounters/${kind}-action`, request, 3000);
  run.meleePending[i] = false;
  if (E.active.get(run.id) !== run) return;
  const r = res.json;
  const p = await resolve(ctx, run, i);
  const nowMs = osTime(ctx) * 1000;
  if (res.status !== 200 || !isObject(r) || r.action_id !== id || r.owner_lease_id !== m.lease_id || r.wire !== m.wire ||
      r.native_execution_observed !== false || !p || !encounterEnabled() || !integer(r.expires_at_ms, MAX_SAFE) ||
      r.expires_at_ms <= nowMs || r.expires_at_ms > run.expires || r.expires_at_ms - nowMs > (kind === "cast" ? 9000 : 3000) ||
      (kind === "cast" && (r.spell_id !== request.spell_id || r.recipient_guid !== request.recipient_guid || r.heal !== request.heal))) {
    await stop(ctx, run);
    return;
  }
  const params: Row = { action_id: id, expires_at_ms: r.expires_at_ms };
  if (kind === "cast") Object.assign(params, { spell_id: r.spell_id, recipient_guid: r.recipient_guid, heal: r.heal });
  if (!(await step(run, i, kind, params))) await stop(ctx, run);
}

// ---------- observations (bootstrap offers from an existing native group) ----------------

const SAME_INSTANCE = ["character_guid", "actor_generation", "native_generation", "dungeon_id", "map_id", "instance_id", "group_guid",
  "actor_phase_mask", "native_role", "alive", "in_combat", "evidence_source", "encounter_authority_available",
  "gameplay_completion_observed"] as const;
const SAME_TARGET = ["guid", "entry", "phase_mask", "alive", "hostile", "attackable", "evidence_source"] as const;

export function sameObservation(a: unknown, b: unknown): boolean {
  if (!isObject(a) || !isObject(b) || !isObject(a.instance) || !isObject(b.instance) || !isObject(a.target) || !isObject(b.target)) return false;
  for (const key of SAME_INSTANCE) if (a.instance[key] !== b.instance[key]) return false;
  const ra = a.instance.member_character_guids, rb = b.instance.member_character_guids;
  if (!Array.isArray(ra) || !Array.isArray(rb) || ra.length !== 5 || rb.length !== 5) return false;
  for (let i = 0; i < 5; i++) if (ra[i] !== rb[i]) return false;
  for (const key of SAME_TARGET) if (a.target[key] !== b.target[key]) return false;
  return true; // distance may change; the exact native reader still requires LOS/range
}

/** Q.dungeon_encounter_observation(p, true, guid) and, when asked, R.observe(p) in one engine read. */
async function observeEncounter(ctx: AdapterContext, guid: number, generation: number, expected: string, recovery: boolean):
  Promise<{ row: Row | null; recovery: Row | null } | null> {
  const kinds = recovery ? ["dungeon_encounter", "recovery_state"] : ["dungeon_encounter"];
  const data = await tryObserve(ctx, guid, generation, kinds, { expected_guid: expected });
  if (!data) return null;
  const row = data.dungeon_encounter?.observation;
  return { row: isObject(row) ? row : null, recovery: recovery ? readerFields(data.recovery_state) : null };
}

function lifeEvent(ctx: AdapterContext, id: string, soul: number, generation: number, boot: string, dedupe: string, payload: Row): Row {
  const now = osTime(ctx) * 1000;
  return { event_id: id, soul_id: soul, source: { kind: "native", identity: "worldserver.quest", boot_id: boot },
    dedupe_key: dedupe, kind: "quest.snapshot", actor_soul_id: soul, actor_generation: generation, occurred_at_ms: now,
    observed_at_ms: now, audience: "self", authority: "observed", payload_version: 1, payload };
}

/**
 * E.observe_group: bootstrap independent offers from an ALREADY existing native group. No roster creation, shared
 * consent, native dispatch or gameplay happens here. True when the five observations were queued.
 */
export async function observeGroup(ctx: AdapterContext, guid: number, soul: number, boot: string, own: unknown): Promise<boolean> {
  const E = encounterState(ctx);
  const selected = selectedCohort();
  const self = bodyOf(ctx, guid);
  if (!encounterEnabled() || hubBoot(ctx) !== boot || E.pending >= 20 || !isObject(own) || !isObject(own.instance) ||
      !isObject(own.target) || !selected.has(guid) || !self || own.instance.character_guid !== guid ||
      own.instance.actor_generation !== self.generation) return false;
  try {
    if ((await soulForBot(ctx, guid)) !== soul) return false;
  } catch {
    return false;
  }
  const roster = own.instance.member_character_guids;
  if (!Array.isArray(roster) || roster.length !== 5) return false;
  // Validate every selected body before resolving any peer or taking a read.
  let contains = false;
  for (let i = 0; i < 5; i++) {
    const g = roster[i];
    if (!integer(g, MAX_U32) || !selected.has(g) || (i > 0 && g <= roster[i - 1]) || E.bodies.has(g) || preparationOwns(ctx, g)) return false;
    contains = contains || g === guid;
  }
  if (!contains) return false;
  const key = `${boot}:${own.instance.instance_id}:${own.instance.group_guid}:${roster.join(",")}`;
  if ((E.observationNext.get(key) ?? 0) > osTime(ctx)) return false;
  // Bounded per boot/group. Never repeatedly submit after uncertain delivery.
  if (E.observationCount >= 12800) return false;
  const events: Row[] = [];
  const souls = new Set<number>();
  for (let i = 0; i < 5; i++) {
    const g = roster[i] as number;
    const p = bodyOf(ctx, g);
    const id = randomUUID();
    let s: number | null = null;
    try {
      s = p ? await soulForBot(ctx, g) : null;
    } catch {
      s = null;
    }
    if (!p || !integer(s, MAX_SAFE) || souls.has(s)) return false;
    const read = await observeEncounter(ctx, g, p.generation, String(own.target.guid), true);
    const row = read?.row, recovery = read?.recovery;
    if (!row || !isObject(row.instance) || !isObject(row.target) || !recovery || recovery.generation !== p.generation ||
        recovery.native_generation !== row.instance.native_generation || recovery.map_id !== dungeonMapOf() ||
        recovery.instance_id !== row.instance.instance_id || recovery.in_dungeon !== true || recovery.grouped !== true ||
        row.instance.character_guid !== g || row.instance.actor_generation !== p.generation) return false;
    for (const k of ["dungeon_id", "map_id", "instance_id", "group_guid", "actor_phase_mask"]) {
      if (row.instance[k] !== own.instance[k]) return false;
    }
    const members = row.instance.member_character_guids;
    if (!Array.isArray(members) || members.length !== 5) return false;
    for (let j = 0; j < 5; j++) if (members[j] !== roster[j]) return false;
    for (const k of ["guid", "entry", "phase_mask"]) if (row.target[k] !== own.target[k]) return false;
    souls.add(s);
    events.push(lifeEvent(ctx, id, s, p.generation, boot, `encounter-observation:${id}`,
      { recovery, dungeon_encounter_observation: row }));
  }
  E.observationNext.set(key, osTime(ctx) + 120);
  E.observationCount += 1;
  E.pending += 1;
  ctx.background("dungeon-encounter-observations", async () => {
    try {
      await post("/dungeon-encounters/observations", { boot_id: boot, events }, 8000);
    } finally {
      E.pending -= 1; // no HTTP response grants authority or submits a native mailbox
    }
  });
  return true;
}

/** E.observe_candidate: a candidate is only a hint for five independent exact own observations. */
export async function observeCandidate(ctx: AdapterContext, candidate: unknown, boot: string): Promise<boolean> {
  const E = encounterState(ctx);
  const selected = selectedCohort();
  const nowMs = osTime(ctx) * 1000;
  if (!encounterEnabled() || hubBoot(ctx) !== boot || E.pending >= 20 || E.claimCount >= 12800 || !isObject(candidate) ||
      !uuid(candidate.encounter_id) || E.claimSeen.has(candidate.encounter_id) || E.seen.has(candidate.encounter_id) ||
      candidate.native_execution_observed !== false || !integer(candidate.expires_at_ms, MAX_SAFE) ||
      candidate.expires_at_ms <= nowMs || candidate.expires_at_ms - nowMs > 121000 || !Array.isArray(candidate.members) ||
      candidate.members.length !== 5) return false;
  // Reject the complete roster before any body lookup or native read.
  const souls = new Set<number>(), bodies = new Set<number>();
  for (const m of candidate.members) {
    const o = isObject(m) ? m.observation : undefined;
    const own = isObject(o) ? o.instance : undefined;
    if (!isObject(m) || !integer(m.soul_id, MAX_SAFE) || souls.has(m.soul_id) || !isObject(own) ||
        !integer(own.character_guid, MAX_U32) || !selected.has(own.character_guid) || bodies.has(own.character_guid) ||
        E.bodies.has(own.character_guid) || preparationOwns(ctx, own.character_guid) || !isObject(o!.target) ||
        typeof o!.target.guid !== "string") return false;
    souls.add(m.soul_id);
    bodies.add(own.character_guid);
  }
  const events: Row[] = [];
  for (const m of candidate.members as Row[]) {
    const expected = m.observation as Row;
    const g = expected.instance.character_guid as number;
    const p = bodyOf(ctx, g);
    let s: number | null = null;
    try {
      s = p ? await soulForBot(ctx, g) : null;
    } catch {
      s = null;
    }
    if (!p || p.generation !== expected.instance.actor_generation || s !== m.soul_id) return false;
    const read = await observeEncounter(ctx, g, p.generation, expected.target.guid, false);
    if (!read || !sameObservation(read.row, expected)) return false;
    const id = randomUUID();
    events.push(lifeEvent(ctx, id, m.soul_id, p.generation, boot, `encounter-readiness:${id}`,
      { dungeon_encounter_observation: read.row }));
  }
  if (E.claimSeen.has(candidate.encounter_id)) return false;
  E.claimSeen.add(candidate.encounter_id);
  E.claimCount += 1;
  E.pending += 1;
  const encounterId = candidate.encounter_id, expires = candidate.expires_at_ms;
  ctx.background("dungeon-encounter-native-dispatch", async (bg) => {
    let res: { status: number; json: any };
    try {
      res = await post("/dungeon-encounters/native-dispatch", { boot_id: boot, encounter_id: encounterId, events }, 8000);
    } finally {
      E.pending -= 1;
    }
    if (!encounterEnabled() || hubBoot(bg) !== boot) return;
    const t = res.json;
    if (res.status !== 200 || !isObject(t) || t.encounter_id !== encounterId || t.expires_at_ms !== expires) return;
    await accept(bg, t); // no retained body, caller consent, renewal or native win
  });
  return true;
}

async function pollCandidates(ctx: AdapterContext): Promise<void> {
  const E = encounterState(ctx);
  const boot = hubBoot(ctx);
  if (E.candidatePollPending || E.pending > 0 || !encounterEnabled() || !boot) return;
  E.candidatePollPending = true;
  let res: { status: number; json: any };
  try {
    res = await post(`/dungeon-encounters/candidates?boot_id=${boot}`, null, 8000);
  } finally {
    E.candidatePollPending = false;
  }
  const r = res.json;
  if (res.status !== 200 || !isObject(r) || r.boot_id !== boot || !Array.isArray(r.candidates) || r.candidates.length > 10 ||
      !encounterEnabled() || hubBoot(ctx) !== boot) return;
  for (const candidate of r.candidates) if (await observeCandidate(ctx, candidate, boot)) break;
}

async function pollDispatches(ctx: AdapterContext): Promise<void> {
  const E = encounterState(ctx);
  const boot = hubBoot(ctx);
  if (E.pollPending || !encounterEnabled() || !boot) return;
  E.pollPending = true;
  let res: { status: number; json: any };
  try {
    res = await post(`/dungeon-encounters/dispatches?boot_id=${boot}`, null, 8000);
  } finally {
    E.pollPending = false;
  }
  const r = res.json;
  if (res.status !== 200 || !isObject(r) || r.boot_id !== boot || !Array.isArray(r.dispatches) || r.dispatches.length > 10 ||
      !encounterEnabled() || hubBoot(ctx) !== boot) return;
  for (const t of r.dispatches) await accept(ctx, t);
}

// ---------- the 1 s drive ----------------

/** E.drive(): one RegisterServerEvent(13) second. */
export async function driveEncounters(ctx: AdapterContext): Promise<void> {
  const E = encounterState(ctx);
  for (const [id, run] of [...E.retired]) {
    const { delivered } = await collectTerminals(ctx, run, new Map());
    if (delivered === 5 || osTime(ctx) >= run.retireAt) E.retired.delete(id);
  }
  for (const run of [...E.active.values()]) {
    if (E.active.get(run.id) !== run) continue;
    const reads = new Map<number, Row | null>();
    const { boundary } = await collectTerminals(ctx, run, reads);
    if (boundary || !encounterEnabled() || osTime(ctx) * 1000 >= run.expires) {
      await stop(ctx, run);
      continue;
    }
    let reserved = 0, consumed = 0, valid = true;
    const native: Row[] = [];
    for (let i = 0; i < run.members.length; i++) {
      const m = run.members[i]!;
      const p = await resolve(ctx, run, i);
      const r = !p ? null : reads.has(i) ? reads.get(i)! : await readMailbox(ctx, m.character_guid, m.actor_generation, m.lease_id);
      if (!sameRead(run, m, r)) {
        valid = false;
        break;
      }
      native[i] = r;
      if (r.phase === "native_reserved") reserved += 1;
      else if (r.phase === "consumed") consumed += 1;
      else if (r.phase !== "submitted" && r.phase !== "database_acknowledged") {
        valid = false;
        break;
      }
    }
    if (!valid) await stop(ctx, run);
    else if (reserved === 5 && !run.consumeSent) {
      run.consumeSent = [];
      for (let i = 0; i < 5; i++) {
        if (E.active.get(run.id) !== run) break;
        ctx.background("dungeon-encounter-consume", (bg) => consume(bg, run, i));
      }
    } else if (consumed === 5) {
      ctx.background("dungeon-encounter-current", (bg) => current(bg, run));
      for (let i = 0; i < 5; i++) {
        if (E.active.get(run.id) !== run) break;
        ctx.background("dungeon-encounter-motor", (bg) => motor(bg, run, i, native[i]!));
      }
    }
  }
  if (osTime(ctx) >= E.nextPoll) {
    E.nextPoll = osTime(ctx) + 5;
    await pollDispatches(ctx);
    await pollCandidates(ctx);
  }
}

async function driveOnce(ctx: AdapterContext): Promise<void> {
  const E = encounterState(ctx);
  if (E.driving) return;
  E.driving = true;
  try {
    await driveEncounters(ctx);
  } finally {
    E.driving = false;
  }
}

// The snapshot contributor (13_continuous_quest_execution.lua snapshot()): own encounter observation and loot read for
// a dungeon-observing candidate, and the observe_group short-circuit.
lifeHub.contributors.push({
  readers: (candidate) => candidate.observe_dungeon === true ? ["dungeon_encounter", "dungeon_loot"] : [],
  async preempt({ ctx, boot, candidate, body, observed }) {
    if (candidate.observe_dungeon !== true || !ctx.has("dungeon_encounter")) return false;
    const own = observed.dungeon_encounter?.observation;
    return isObject(own) && await observeGroup(ctx, body.player.guid, candidate.soul_id, boot, own);
  },
  contribute({ candidate, body, observed }) {
    if (candidate.observe_dungeon !== true) return null;
    const fields: Row = {};
    const encounter = observed.dungeon_encounter?.observation;
    if (isObject(encounter)) fields.dungeon_encounter_observation = encounter;
    const loot = observed.dungeon_loot?.read;
    let nativeOccurred: number | undefined;
    if (isObject(loot) && loot.character_guid === body.player.guid && loot.actor_generation === body.generation &&
        isObject(loot.loot_observation)) {
      fields.dungeon_loot_read = loot;
      nativeOccurred = loot.loot_observation.observed_at_ms;
    }
    return { fields, ...(nativeOccurred !== undefined ? { nativeOccurred } : {}) };
  },
});

export const dungeonEncounterController: Controller<"world.snapshot"> = {
  name: "dungeon-encounter",
  feature: "dungeon_encounter",
  kinds: ["world.snapshot"],
  handle(ctx) {
    const E = encounterState(ctx);
    if (!encounterEnabled() || !hubBoot(ctx)) return;
    if (!dungeonDriver.loop) return;
    if (E.looping) return;
    E.looping = true;
    ctx.background("dungeon-encounter-drive", async (bg) => {
      try {
        while (dungeonDriver.loop && encounterEnabled() && hubBoot(bg)) {
          await driveOnce(bg);
          await bg.sleep(1000);
        }
      } finally {
        E.looping = false;
      }
    });
  },
};
