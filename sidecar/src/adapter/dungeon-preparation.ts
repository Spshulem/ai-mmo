// F7 dungeon preparation (lua/scripts/12_continuous_dungeon.lua and the dungeon readiness / instance / run-progress
// observations of lua/scripts/13_continuous_quest_execution.lua) on protocol v2.
//
// Persisted independent consent -> value mailbox -> native owner update:
//   - Polls /soul/life/dungeon-preparations/candidates, re-observes each of the five cohort bodies via the engine's
//     `dungeon_readiness` reader, and claims/commits one-shot preparation dispatches (/native-claim, /claim, /dispatch).
//   - Submits the five `dungeon_preparation` leases, waits for all five native `admitted` updates, revalidates current
//     persisted consent (/dungeon-preparations/current) before sending the one-shot `dispatch` step, and cancels via
//     the `cancel` step when consent, scope, boot, readiness or lease lifetime ends.
//   - Preparation/queue phases never certify dungeon entry, bosses, loot or a win; only actual owner-thread terminal
//     receipts emit `dungeon.preparation.ended` / `dungeon.preparation.failed`.
//   - Contributes `dungeon_observation` (`dungeon_readiness`) and `dungeon_instance_observation` (`dungeon_instance`,
//     plus own catalog `dungeon.run.progress` / `dungeon.run.completed` when present) to due `quest.snapshot` events,
//     and publishes `preparationBodies` to `dungeonPeers.preparationBodies` (F9).

import { randomUUID } from "node:crypto";
import { soulForBot } from "./bot-souls.ts";
import { bodyOf, hubBoot, lifeHub, tryObserve } from "./continuous-life.ts";
import { dungeonDriver, dungeonPeers, encounterEnabled, integer, selectedCohort, uuid } from "./dungeon-encounter.ts";
import { featureRoutes } from "./feature-routes.ts";
import { enqueueLifeEvent } from "./life-events.ts";
import { callRoute, type AdapterContext, type Controller } from "./runtime.ts";
import { lease, type LeaseHandle } from "./v2.ts";
import { DEADMINES_LFG_DUNGEON_ID, DEADMINES_MAP_ID } from "../soul-runtime/dungeon-ids.ts";

const MAX_SAFE = 9007199254740991;
const MAX_U32 = 4294967295;

type Row = Record<string, any>;
type RoleName = "tank" | "healer" | "damage";

const ROLE_MASKS: Record<RoleName, number> = { tank: 2, healer: 4, damage: 8 };
const BINDING_FIELDS = [
  "lease_id", "soul_id", "activity_id", "activity_version", "character_guid",
  "actor_generation", "native_generation", "expires_at_ms", "native_role",
] as const;
const OBSERVATION_FIELDS = [
  "character_guid", "native_generation", "actor_generation", "dungeon_id", "dungeon_map_id",
  "level", "minimum_level", "maximum_level", "team_id", "talent_points", "native_role",
  "level_in_catalog_range", "native_lock_present", "idle_for_lfg", "execution_available", "evidence_source",
] as const;
const RECEIPT_FIELDS = [
  "lease_id", "run_id", "dispatch_id", "boot_id", "character_guid", "native_generation",
  "expires_at_ms", "observed_at_ms", "queued_at_ms", "phase", "reason",
  "evidence_source", "gameplay_completion_observed",
] as const;

const TERMINAL_REASONS: Record<string, ReadonlySet<string>> = {
  preparation_ended: new Set(["formed_group_or_instance_observed"]),
  denied: new Set(["native_preparation_admission_denied"]),
  cancelled: new Set(["native_cancelled"]),
  expired: new Set(["preparation_lease_expired"]),
  failed: new Set([
    "native_owner_or_boot_changed",
    "native_dungeon_disabled",
    "native_preparation_readiness_changed",
    "native_dungeon_queue_denied",
    "native_dungeon_reservation_unavailable",
    "native_dungeon_packet_queued_authority_withdrawn",
  ]),
};

const isObject = (v: unknown): v is Row => typeof v === "object" && v !== null && !Array.isArray(v);
const osTime = (ctx: AdapterContext) => Math.floor(ctx.now() / 1000);
const copy = <T>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)));

// ---------- seams (timers, 1 s driver, peer body set) ----------------

/** CreateLuaEvent timeouts for preparation HTTP calls. Tests replace `after`. */
export const preparationTimers: { after(ms: number, fn: () => void): () => void } = {
  after(ms, fn) {
    const t = setTimeout(fn, ms);
    (t as { unref?: () => void }).unref?.();
    return () => clearTimeout(t);
  },
};

/** The 1 s RegisterServerEvent(13) driver. Tests turn the loop off and call drivePreparations() themselves. */
export const preparationDriver: { loop: boolean } = { loop: true };

export function preparationEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return encounterEnabled(env);
}

function callLife(path: string, body: unknown, timeoutMs: number): Promise<{ status: number; json: any }> {
  return new Promise((resolve) => {
    let finished = false;
    const once = (status: number, json: any) => {
      if (finished) return;
      finished = true;
      cancelTimer();
      resolve({ status, json });
    };
    const cancelTimer = preparationTimers.after(timeoutMs, () => once(0, null));
    callRoute(featureRoutes.continuousLife, path, body)
      .then((r) => once(r.status, r.json))
      .catch(() => once(0, null));
  });
}

// ---------- state ----------------

export interface PreparationMember {
  lease_id: string;
  soul_id: number;
  activity_id: string;
  activity_version: number;
  character_guid: number;
  actor_generation: number;
  native_generation: number;
  expires_at_ms: number;
  native_role: RoleName;
}

export interface PreparationRun {
  boot: string;
  id: string;
  constraint: string;
  team: 0 | 1;
  expires: number;
  dispatch: string | null;
  roster: string | null;
  members: PreparationMember[];
  handles: Array<LeaseHandle | null>;
  submitted: boolean[];
  receipts: Array<Row | null>;
  syntheticTerminals: boolean[];
  terminals: Array<Row | undefined>;
  delivered: boolean[];
  readyForCommands: boolean;
  commandsSent: boolean;
  checkPending: boolean;
  nextCheck: number;
  stopping: number;
}

interface ProgressRecord {
  identity: string;
  masks: Set<number>;
}

interface PreparationState {
  active: Map<string, PreparationRun>;
  bodies: Map<number, PreparationRun>;
  seen: Set<string>;
  seenCount: number;
  pending: number;
  pollPending: boolean;
  nextPoll: number;
  progressSent: Map<number, ProgressRecord>;
  driving: boolean;
  looping: boolean;
}

export function preparationState(ctx: AdapterContext): PreparationState {
  return ctx.state<PreparationState>("dungeon-preparation", () => ({
    active: new Map(),
    bodies: new Map(),
    seen: new Set(),
    seenCount: 0,
    pending: 0,
    pollPending: false,
    nextPoll: 0,
    progressSent: new Map(),
    driving: false,
    looping: false,
  }));
}

/** AI_MMO.continuous_dungeon.bodies: bodies a preparation currently owns (installed on dungeonPeers). */
export function preparationBodies(ctx: AdapterContext): ReadonlySet<number> {
  return new Set(preparationState(ctx).bodies.keys());
}
dungeonPeers.preparationBodies = preparationBodies;

// ---------- readers: dungeon_readiness, dungeon_instance, run_progress ----------------

const isRole = (v: unknown): v is RoleName => v === "tank" || v === "healer" || v === "damage";

/** E.dungeon_observation(player, true): bounded readiness observation of `guid` at `generation`, or null. */
export function dungeonObservation(raw: unknown, guid: number, generation: number): Row | null {
  if (!isObject(raw) || raw.available === false || raw.evidence_source !== "native_lfg_readiness" ||
      raw.character_guid !== guid || !integer(raw.native_generation, MAX_SAFE, true) ||
      raw.execution_available !== false || raw.dungeon_id !== DEADMINES_LFG_DUNGEON_ID ||
      raw.dungeon_map_id !== DEADMINES_MAP_ID || !integer(raw.level, 80) || !integer(raw.minimum_level, 80) ||
      !integer(raw.maximum_level, 80) || raw.minimum_level > raw.maximum_level ||
      (raw.team_id !== 0 && raw.team_id !== 1) || !integer(raw.talent_points, 80, true) ||
      (raw.native_role !== "tank" && raw.native_role !== "healer" && raw.native_role !== "damage" && raw.native_role !== "unknown") ||
      typeof raw.level_in_catalog_range !== "boolean" ||
      raw.level_in_catalog_range !== (raw.level >= raw.minimum_level && raw.level <= raw.maximum_level) ||
      typeof raw.native_lock_present !== "boolean" || typeof raw.idle_for_lfg !== "boolean") {
    return null;
  }
  const out: Row = {};
  for (const key of OBSERVATION_FIELDS) {
    out[key] = key === "actor_generation" ? generation : raw[key];
  }
  return out;
}

/** E.dungeon_instance_observation(player, true): own native dungeon membership facts, or null. */
export function dungeonInstanceObservation(raw: unknown, guid: number, generation: number): Row | null {
  if (!isObject(raw) || raw.available === false || raw.evidence_source !== "native_dungeon_instance_membership" ||
      raw.character_guid !== guid || !integer(raw.native_generation, MAX_SAFE) ||
      raw.dungeon_id !== DEADMINES_LFG_DUNGEON_ID || raw.map_id !== DEADMINES_MAP_ID ||
      !integer(raw.instance_id, MAX_U32) || !integer(raw.group_guid, MAX_U32) ||
      !integer(raw.actor_phase_mask, MAX_U32) || raw.encounter_authority_available !== false ||
      raw.gameplay_completion_observed !== false || typeof raw.alive !== "boolean" ||
      typeof raw.in_combat !== "boolean" ||
      (raw.native_role !== "tank" && raw.native_role !== "healer" && raw.native_role !== "damage" && raw.native_role !== "unknown") ||
      !Array.isArray(raw.member_character_guids) || raw.member_character_guids.length !== 5) {
    return null;
  }
  let prior = 0;
  let own = false;
  const members: number[] = [];
  for (const id of raw.member_character_guids) {
    if (!integer(id, MAX_U32) || id <= prior) return null;
    prior = id;
    own = own || id === guid;
    members.push(id);
  }
  if (!own) return null;
  const out: Row = {
    character_guid: guid,
    native_generation: raw.native_generation,
    actor_generation: generation,
    dungeon_id: raw.dungeon_id,
    map_id: raw.map_id,
    instance_id: raw.instance_id,
    group_guid: raw.group_guid,
    actor_phase_mask: raw.actor_phase_mask,
    member_character_guids: members,
    native_role: raw.native_role,
    alive: raw.alive,
    in_combat: raw.in_combat,
    encounter_authority_available: false,
    gameplay_completion_observed: false,
    evidence_source: "native_dungeon_instance_membership",
  };
  if (isObject(raw.run_progress)) out.run_progress = copy(raw.run_progress);
  return out;
}

export async function observeDungeonReadiness(ctx: AdapterContext, guid: number, generation: number): Promise<Row | null> {
  const observed = await tryObserve(ctx, guid, generation, ["dungeon_readiness"]);
  return dungeonObservation(observed?.dungeon_readiness, guid, generation);
}

export async function observeDungeonInstance(ctx: AdapterContext, guid: number, generation: number): Promise<Row | null> {
  const observed = await tryObserve(ctx, guid, generation, ["dungeon_instance"]);
  return dungeonInstanceObservation(observed?.dungeon_instance, guid, generation);
}

/** E.dungeon_run_progress: publish own catalog observations once per mask; never certifies five-soul completion. */
export function publishDungeonRunProgress(
  ctx: AdapterContext,
  guid: number,
  generation: number,
  soul: number,
  boot: string,
  own: Row | null,
): boolean {
  const p = own?.run_progress;
  if (!own || !isObject(p) || p.boot_id !== boot || p.execution_available !== false ||
      p.evidence_source !== "native_loaded_encounter_catalog_and_mask" || !uuid(p.run_id) ||
      !integer(p.observed_at_ms, MAX_SAFE) || !integer(p.completed_mask, MAX_U32, true) ||
      !integer(p.required_mask, MAX_U32)) {
    return false;
  }
  const S = preparationState(ctx);
  const identity = `${boot}:${p.run_id}:${own.character_guid}:${own.actor_generation}:${own.instance_id}:${own.group_guid}`;
  let prior = S.progressSent.get(soul);
  if (!prior || prior.identity !== identity) {
    prior = { identity, masks: new Set() };
    S.progressSent.set(soul, prior);
  }
  if (prior.masks.has(p.completed_mask)) return false;
  const kind = p.completed_mask === p.required_mask ? "dungeon.run.completed" : "dungeon.run.progress";
  const queued = enqueueLifeEvent(
    ctx,
    { guid, generation },
    soul,
    kind,
    `dungeon:run:${identity}:mask:${p.completed_mask}`,
    {
      dungeon_run_observation: copy(own),
      completion_scope: "own_native_catalog_observation",
      gameplay_certified: false,
      available_adapters: [],
    },
    p.observed_at_ms,
  );
  if (queued) prior.masks.add(p.completed_mask);
  return queued;
}

// ---------- body resolution, claim/transport validation, cancellation ----------------

async function resolve(ctx: AdapterContext, run: PreparationRun, i: number) {
  const b = run.members[i]!;
  if (hubBoot(ctx) !== run.boot) return null;
  const p = bodyOf(ctx, b.character_guid);
  if (!p || p.player.guid !== b.character_guid || !selectedCohort().has(b.character_guid) ||
      p.generation !== b.actor_generation) {
    return null;
  }
  let soul: number | null = null;
  try {
    soul = await soulForBot(ctx, b.character_guid);
  } catch {
    soul = null;
  }
  const again = bodyOf(ctx, b.character_guid);
  return soul === b.soul_id && again && again.generation === b.actor_generation ? again : null;
}

function forget(ctx: AdapterContext, run: PreparationRun): void {
  const S = preparationState(ctx);
  for (let i = 0; i < run.members.length; i++) {
    const b = run.members[i]!;
    if (S.bodies.get(b.character_guid) === run) S.bodies.delete(b.character_guid);
    run.handles[i]?.cancel("forget");
  }
  if (S.active.get(run.id) === run) S.active.delete(run.id);
}

async function cancel(ctx: AdapterContext, run: PreparationRun): Promise<void> {
  const S = preparationState(ctx);
  if (run.stopping) return;
  run.stopping = osTime(ctx) + 30;
  for (let i = 0; i < run.members.length; i++) {
    const h = run.handles[i];
    if (!h) continue;
    const p = await resolve(ctx, run, i);
    if (p) {
      try {
        await h.step("cancel", {});
      } catch {
        // Already terminal or unstarted; never synthesize a native receipt.
      }
    }
  }
  // Retain dispatched runs briefly for actual owner-thread terminal receipts.
  // Missing receipts remain unknown; callbacks/timeouts never synthesize them.
  if (!run.dispatch || S.active.get(run.id) !== run) forget(ctx, run);
}

async function claimedRun(ctx: AdapterContext, raw: unknown, boot: string): Promise<PreparationRun | null> {
  const S = preparationState(ctx);
  const selected = selectedCohort();
  const nowMs = osTime(ctx) * 1000;
  if (hubBoot(ctx) !== boot || !isObject(raw) || raw.execution_available !== false ||
      typeof raw.run_constraint !== "string" || !raw.run_constraint.startsWith("dungeon_run:") ||
      !uuid(raw.run_constraint.slice(12)) || (raw.team_id !== 0 && raw.team_id !== 1) ||
      !Array.isArray(raw.bindings) || raw.bindings.length !== 5) {
    return null;
  }
  const id = raw.run_constraint.slice(12);
  const guids = new Set<number>();
  const souls = new Set<number>();
  const leases = new Set<string>();
  const activities = new Set<string>();
  const roles = { tank: 0, healer: 0, damage: 0 };
  const members: PreparationMember[] = [];
  let expires: number | undefined;

  for (const b of raw.bindings) {
    if (!isObject(b) || !integer(b.character_guid, MAX_U32) || !selected.has(b.character_guid) ||
        S.bodies.has(b.character_guid) || guids.has(b.character_guid) ||
        !integer(b.soul_id, MAX_SAFE) || souls.has(b.soul_id) ||
        !uuid(b.lease_id) || leases.has(b.lease_id) ||
        !uuid(b.activity_id) || activities.has(b.activity_id) ||
        !integer(b.activity_version, MAX_SAFE) || !integer(b.actor_generation, MAX_SAFE) ||
        !integer(b.native_generation, MAX_SAFE) || !isRole(b.native_role) ||
        !integer(b.expires_at_ms, MAX_SAFE) || b.expires_at_ms <= nowMs ||
        b.expires_at_ms - nowMs > 300_000 || (expires !== undefined && expires !== b.expires_at_ms)) {
      return null;
    }
    expires = b.expires_at_ms;
    guids.add(b.character_guid);
    souls.add(b.soul_id);
    leases.add(b.lease_id);
    activities.add(b.activity_id);
    roles[b.native_role] += 1;
    members.push({
      lease_id: b.lease_id,
      soul_id: b.soul_id,
      activity_id: b.activity_id,
      activity_version: b.activity_version,
      character_guid: b.character_guid,
      actor_generation: b.actor_generation,
      native_generation: b.native_generation,
      expires_at_ms: b.expires_at_ms,
      native_role: b.native_role,
    });
  }
  if (roles.tank !== 1 || roles.healer !== 1 || roles.damage !== 3 || expires === undefined) return null;
  members.sort((a, b) => a.character_guid - b.character_guid);

  const run: PreparationRun = {
    boot,
    id,
    constraint: raw.run_constraint,
    team: raw.team_id,
    expires,
    dispatch: null,
    roster: null,
    members,
    handles: [null, null, null, null, null],
    submitted: [false, false, false, false, false],
    receipts: [null, null, null, null, null],
    syntheticTerminals: [false, false, false, false, false],
    terminals: [],
    delivered: [],
    readyForCommands: false,
    commandsSent: false,
    checkPending: false,
    nextCheck: 0,
    stopping: 0,
  };
  for (let i = 0; i < 5; i++) {
    if (!(await resolve(ctx, run, i))) return null;
  }
  return run;
}

export function bindTransport(run: PreparationRun, t: unknown): boolean {
  if (!isObject(t) || t.run_id !== run.id || !uuid(t.dispatch_id) || t.boot_id !== run.boot ||
      t.dungeon_id !== DEADMINES_LFG_DUNGEON_ID || t.dungeon_map_id !== DEADMINES_MAP_ID ||
      t.team_id !== run.team || t.expires_at_ms !== run.expires ||
      t.evidence_source !== "persisted_dungeon_preparation" || t.native_execution_observed !== false ||
      !Array.isArray(t.members) || t.members.length !== 5) {
    return false;
  }
  const encoded: string[] = [];
  for (let i = 0; i < 5; i++) {
    const b = run.members[i]!;
    const m = t.members[i];
    if (!isObject(m) || m.role_mask !== ROLE_MASKS[b.native_role]) return false;
    for (const key of BINDING_FIELDS) {
      if (m[key] !== b[key]) return false;
    }
    encoded.push(`${b.character_guid}:${b.native_generation}:${m.role_mask}:${b.lease_id}`);
  }
  if (t.roster_encoding !== encoded.join(";")) return false;
  run.dispatch = t.dispatch_id;
  run.roster = t.roster_encoding;
  return true;
}

async function revalidate(ctx: AdapterContext, run: PreparationRun): Promise<void> {
  const S = preparationState(ctx);
  if (run.stopping || run.checkPending || osTime(ctx) < run.nextCheck) return;
  run.checkPending = true;
  run.nextCheck = osTime(ctx) + 2;
  const leaseIds = run.members.map((b) => b.lease_id);
  const res = await callLife(
    "/dungeon-preparations/current",
    { boot_id: run.boot, run_id: run.id, dispatch_id: run.dispatch, lease_ids: leaseIds },
    8000,
  );
  run.checkPending = false;
  if (S.active.get(run.id) !== run || run.stopping) return;
  const result = res.json;
  if (res.status !== 200 || !isObject(result) || result.boot_id !== run.boot || result.run_id !== run.id ||
      result.dispatch_id !== run.dispatch || result.current !== true || !preparationEnabled() ||
      osTime(ctx) * 1000 >= run.expires) {
    await cancel(ctx, run);
    return;
  }
  if (!run.commandsSent && run.readyForCommands) {
    run.commandsSent = true;
    for (let i = 0; i < 5; i++) {
      const p = await resolve(ctx, run, i);
      const h = run.handles[i];
      if (!p || !h) {
        await cancel(ctx, run);
        return;
      }
      try {
        await h.step("dispatch", {});
      } catch {
        await cancel(ctx, run);
        return;
      }
    }
  }
}

// ---------- request, candidate observation, polling, and 1 s drive ----------------

/** D.request: claim five independent consents, burn replay, commit dispatch, and submit five preparation leases. */
export function requestPreparation(
  ctx: AdapterContext,
  input: unknown,
  nativeEvents?: unknown[],
): boolean {
  const S = preparationState(ctx);
  const boot = hubBoot(ctx);
  if (!preparationEnabled() || !boot || !uuid(boot) || S.pending >= 20 || !isObject(input) ||
      input.boot_id !== boot || !Array.isArray(input.fresh_event_ids) || input.fresh_event_ids.length !== 5) {
    return false;
  }
  const ids: string[] = [];
  const unique = new Set<string>();
  for (const id of input.fresh_event_ids) {
    if (!uuid(id) || unique.has(id)) return false;
    unique.add(id);
    ids.push(id);
  }
  if (nativeEvents !== undefined &&
      (!Array.isArray(nativeEvents) || nativeEvents.length !== 5 || typeof input.run_constraint !== "string")) {
    return false;
  }
  const runConstraint = typeof input.run_constraint === "string" ? input.run_constraint : undefined;
  S.pending += 1;
  ctx.background("dungeon-preparation-request", async (bg) => {
    let claimRes: { status: number; json: any };
    try {
      const path = nativeEvents ? "/dungeon-preparations/native-claim" : "/dungeon-preparations/claim";
      const reqBody = nativeEvents
        ? { boot_id: boot, run_constraint: runConstraint, events: nativeEvents }
        : { boot_id: boot, fresh_event_ids: ids };
      claimRes = await callLife(path, reqBody, 8000);
    } finally {
      S.pending -= 1;
    }
    if (!preparationEnabled() || hubBoot(bg) !== boot || claimRes.status !== 200) return;
    const run = await claimedRun(bg, claimRes.json, boot);
    if (!run || (nativeEvents && run.constraint !== runConstraint) || S.seen.has(run.id) || S.seenCount >= 12800) {
      return;
    }
    for (const b of run.members) {
      if (S.bodies.has(b.character_guid)) return;
    }
    // Burn the run before the irreversible database dispatch request. A
    // timeout/lost acknowledgment is not permission to retry native work.
    S.seen.add(run.id);
    S.seenCount += 1;
    for (const b of run.members) S.bodies.set(b.character_guid, run);

    const dispatchRes = await callLife(
      "/dungeon-preparations/dispatch",
      { boot_id: run.boot, fresh_event_ids: ids, run_constraint: run.constraint },
      8000,
    );
    if (dispatchRes.status !== 200 || !preparationEnabled() || hubBoot(bg) !== run.boot ||
        !bindTransport(run, dispatchRes.json) || osTime(bg) * 1000 >= run.expires) {
      await cancel(bg, run);
      return;
    }
    for (let i = 0; i < 5; i++) {
      if (!(await resolve(bg, run, i))) {
        await cancel(bg, run);
        return;
      }
    }
    S.active.set(run.id, run);
    for (let i = 0; i < 5; i++) {
      const b = run.members[i]!;
      const p = await resolve(bg, run, i);
      let ok = false;
      if (p && S.active.get(run.id) === run && !run.stopping) {
        const h = lease(bg, {
          adapter: "dungeon_preparation",
          lease_id: b.lease_id,
          fence: {
            boot_id: run.boot,
            guid: b.character_guid,
            generation: b.actor_generation,
            native_generation: b.native_generation,
            expires_at_ms: run.expires,
          },
          params: {
            run_id: run.id,
            dispatch_id: run.dispatch!,
            boot_id: run.boot,
            expires_at_ms: run.expires,
            team_id: run.team,
            roster: run.roster!,
          },
        });
        run.handles[i] = h;
        h.onUpdate((u) => {
          if (isObject(u.receipt)) run.receipts[i] = copy(u.receipt);
        });
        void h.terminal.then((term) => {
          if (!term.synthetic && isObject(term.receipt) && Object.keys(term.receipt).length > 0) {
            run.receipts[i] = copy(term.receipt);
          } else {
            run.syntheticTerminals[i] = true;
          }
        });
        const adm = await h.admitted;
        if (adm.admitted === true) {
          run.submitted[i] = true;
          if (isObject(adm.data.receipt) && Object.keys(adm.data.receipt).length > 0) {
            run.receipts[i] = copy(adm.data.receipt);
          }
          ok = true;
        }
      }
      if (!ok) {
        await cancel(bg, run);
        return;
      }
    }
  });
  return true;
}

/** D.observe_candidate: re-observe all five cohort bodies independently before submitting a native-claim. */
export async function observePreparationCandidate(ctx: AdapterContext, candidate: unknown, boot: string): Promise<boolean> {
  const S = preparationState(ctx);
  const selected = selectedCohort();
  const nowMs = osTime(ctx) * 1000;
  if (!preparationEnabled() || hubBoot(ctx) !== boot || !uuid(boot) || S.pending >= 20 || !isObject(candidate) ||
      !uuid(candidate.run_id) || S.seen.has(candidate.run_id) || !Array.isArray(candidate.members) ||
      candidate.members.length !== 5 || candidate.native_execution_observed !== false ||
      !integer(candidate.expires_at_ms, MAX_SAFE) || candidate.expires_at_ms <= nowMs ||
      candidate.expires_at_ms > nowMs + 300_000) {
    return false;
  }
  // Reject outside-cohort or duplicate roster entries before any body lookup or native read.
  const souls = new Set<number>();
  const bodies = new Set<number>();
  for (const m of candidate.members) {
    const expected = isObject(m) ? m.observation : undefined;
    if (!isObject(m) || !integer(m.soul_id, MAX_SAFE) || souls.has(m.soul_id) || !isObject(expected) ||
        !integer(expected.character_guid, MAX_U32) || bodies.has(expected.character_guid) ||
        !selected.has(expected.character_guid) || S.bodies.has(expected.character_guid)) {
      return false;
    }
    souls.add(m.soul_id);
    bodies.add(expected.character_guid);
  }
  const ids: string[] = [];
  const events: Row[] = [];
  for (const m of candidate.members as Row[]) {
    const expected = m.observation as Row;
    const guid = expected.character_guid as number;
    const p = bodyOf(ctx, guid);
    if (!p || p.generation !== expected.actor_generation) return false;
    let soul: number | null = null;
    try {
      soul = await soulForBot(ctx, guid);
    } catch {
      soul = null;
    }
    if (soul !== m.soul_id) return false;
    const row = await observeDungeonReadiness(ctx, guid, p.generation);
    const current = bodyOf(ctx, guid);
    if (!row || !current || current.generation !== p.generation || hubBoot(ctx) !== boot) return false;
    for (const key of OBSERVATION_FIELDS) {
      if (row[key] !== expected[key]) return false;
    }
    const id = randomUUID();
    const now = osTime(ctx) * 1000;
    ids.push(id);
    events.push({
      event_id: id,
      soul_id: m.soul_id,
      source: { kind: "native", identity: "worldserver.quest", boot_id: boot },
      dedupe_key: `dungeon-readiness:${id}`,
      kind: "dungeon.preparation.snapshot",
      actor_soul_id: m.soul_id,
      actor_generation: row.actor_generation,
      occurred_at_ms: now,
      observed_at_ms: now,
      audience: "self",
      authority: "observed",
      payload_version: 1,
      payload: { dungeon_observation: row },
    });
  }
  return requestPreparation(
    ctx,
    { boot_id: boot, fresh_event_ids: ids, run_constraint: `dungeon_run:${candidate.run_id}` },
    events,
  );
}

async function pollCandidates(ctx: AdapterContext): Promise<void> {
  const S = preparationState(ctx);
  const boot = hubBoot(ctx);
  if (S.pollPending || S.pending > 0 || !preparationEnabled() || !boot || !uuid(boot)) return;
  S.pollPending = true;
  let res: { status: number; json: any };
  try {
    res = await callLife(`/dungeon-preparations/candidates?boot_id=${boot}`, null, 8000);
  } finally {
    S.pollPending = false;
  }
  const result = res.json;
  if (res.status !== 200 || !isObject(result) || !preparationEnabled() || hubBoot(ctx) !== boot ||
      result.boot_id !== boot || !Array.isArray(result.candidates) || result.candidates.length > 10) {
    return;
  }
  for (const candidate of result.candidates) {
    if (await observePreparationCandidate(ctx, candidate, boot)) break;
  }
}

function sameReceipt(run: PreparationRun, b: PreparationMember, r: Row | null): r is Row {
  return !!r && r.run_id === run.id && r.dispatch_id === run.dispatch && r.boot_id === run.boot &&
    r.lease_id === b.lease_id && r.character_guid === b.character_guid &&
    r.native_generation === b.native_generation && r.expires_at_ms === run.expires &&
    r.evidence_source === "native_dungeon_preparation" && r.gameplay_completion_observed === false;
}

/** Validated terminal payload for one member's own native receipt, or null. */
export function preparationTerminalPayload(b: PreparationMember, r: Row): Row | null {
  if (!TERMINAL_REASONS[r.phase]?.has(r.reason) || !integer(r.observed_at_ms, MAX_SAFE) ||
      !integer(r.queued_at_ms, MAX_SAFE, true) || r.queued_at_ms > r.observed_at_ms ||
      (r.phase === "preparation_ended" && r.queued_at_ms === 0) ||
      (r.reason === "native_dungeon_packet_queued_authority_withdrawn" && r.queued_at_ms === 0) ||
      (r.phase === "denied" && r.queued_at_ms !== 0)) {
    return null;
  }
  const receipt: Row = {};
  for (const key of RECEIPT_FIELDS) receipt[key] = r[key];
  return {
    execution_lease_id: b.lease_id,
    activity_id: b.activity_id,
    activity_version: b.activity_version,
    dungeon_id: DEADMINES_LFG_DUNGEON_ID,
    reason: r.reason,
    dungeon_preparation_receipt: receipt,
    available_adapters: [],
  };
}

/** D.drive(): one RegisterServerEvent(13) second. */
export async function drivePreparations(ctx: AdapterContext): Promise<void> {
  const S = preparationState(ctx);
  for (const run of [...S.active.values()]) {
    if (S.active.get(run.id) !== run) continue;
    if (!preparationEnabled() || osTime(ctx) * 1000 >= run.expires) {
      await cancel(ctx, run);
    }
    if (S.active.get(run.id) !== run) continue;

    let admitted = 0;
    let ended = 0;
    let valid = true;

    for (let i = 0; i < run.members.length; i++) {
      const b = run.members[i]!;
      const p = await resolve(ctx, run, i);
      const r = run.receipts[i];
      if (!p) {
        valid = false;
      } else if (r === null) {
        if (!run.submitted[i] || run.syntheticTerminals[i]) valid = false;
      } else if (!sameReceipt(run, b, r)) {
        valid = false;
      } else if (r.phase === "admitted") {
        admitted += 1;
      } else if (
        r.phase === "preparation_ended" ||
        r.phase === "denied" ||
        r.phase === "cancelled" ||
        r.phase === "expired" ||
        r.phase === "failed"
      ) {
        valid = false;
        if (!run.terminals[i]) {
          const payload = preparationTerminalPayload(b, r);
          if (payload) run.terminals[i] = copy(payload);
        }
        const payload = run.terminals[i];
        if (payload && !run.delivered[i]) {
          const receipt = payload.dungeon_preparation_receipt as Row;
          const kind = receipt.phase === "preparation_ended"
            ? "dungeon.preparation.ended"
            : "dungeon.preparation.failed";
          const sent = enqueueLifeEvent(
            ctx,
            { guid: b.character_guid, generation: b.actor_generation },
            b.soul_id,
            kind,
            `dungeon:preparation:${b.lease_id}:terminal`,
            copy(payload),
            receipt.observed_at_ms,
          );
          if (sent) run.delivered[i] = true;
        }
      } else if (r.phase !== "submitted" && r.phase !== "queued") {
        valid = false;
        break;
      }
      if (run.delivered[i]) ended += 1;
    }

    if (ended === 5) {
      forget(ctx, run);
    } else if (run.stopping && osTime(ctx) >= run.stopping) {
      forget(ctx, run);
    } else if (!valid) {
      await cancel(ctx, run);
    } else {
      run.readyForCommands = admitted === 5;
      ctx.background("dungeon-preparation-revalidate", (bg) => revalidate(bg, run));
    }
  }

  if (osTime(ctx) >= S.nextPoll) {
    S.nextPoll = osTime(ctx) + 5;
    await pollCandidates(ctx);
  }
}

async function driveOnce(ctx: AdapterContext): Promise<void> {
  const S = preparationState(ctx);
  if (S.driving) return;
  S.driving = true;
  try {
    await drivePreparations(ctx);
  } finally {
    S.driving = false;
  }
}

// Snapshot contributor (13_continuous_quest_execution.lua): dungeon_readiness -> dungeon_observation, and
// dungeon_instance -> dungeon_instance_observation (+ own catalog run_progress events when present).
lifeHub.contributors.push({
  readers: (candidate) => candidate.observe_dungeon === true ? ["dungeon_readiness", "dungeon_instance"] : [],
  contribute({ ctx, boot, candidate, body, observed }) {
    if (candidate.observe_dungeon !== true) return null;
    const fields: Row = {};
    const readiness = dungeonObservation(observed.dungeon_readiness, body.player.guid, body.generation);
    if (readiness) fields.dungeon_observation = readiness;
    const instance = dungeonInstanceObservation(observed.dungeon_instance, body.player.guid, body.generation);
    if (instance) {
      fields.dungeon_instance_observation = instance;
      publishDungeonRunProgress(ctx, body.player.guid, body.generation, candidate.soul_id, boot, instance);
    }
    return Object.keys(fields).length > 0 ? { fields } : null;
  },
});

export const dungeonPreparationController: Controller<"world.snapshot"> = {
  name: "dungeon-preparation",
  feature: "dungeon_preparation",
  kinds: ["world.snapshot"],
  handle(ctx) {
    const S = preparationState(ctx);
    if (!preparationEnabled() || !hubBoot(ctx) || !dungeonDriver.loop || !preparationDriver.loop || S.looping) return;
    S.looping = true;
    ctx.background("dungeon-preparation-drive", async (bg) => {
      try {
        while (dungeonDriver.loop && preparationDriver.loop && preparationEnabled() && hubBoot(bg)) {
          await driveOnce(bg);
          await bg.sleep(1000);
        }
      } finally {
        S.looping = false;
      }
    });
  },
};
