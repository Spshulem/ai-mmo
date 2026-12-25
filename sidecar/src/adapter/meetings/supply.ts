// 36_supply_jobs.lua and 37_supply_scheduler.lua on protocol v2: short-lived supply intentions (not commitments,
// reservations or trade authority) and the bounded observation / planning loop behind them. Never dispatches movement
// or trade.
//
// The inventory snapshot and the authenticated supply plan belong to the professions family (F13,
// 17_profession_observation.lua: AI_MMO.profession_observation.snapshot / planSupplyCurrent, which calls
// AI_MMO.supply_jobs.consider). They are reached through `supplyPlanning`, and the professions family's supply hook
// calls `considerSupply`. Until both are registered the scheduler does not begin, exactly as 3.3.5 did without
// AI_MMO.profession_observation.

import type { AdapterContext } from "../runtime.ts";
import { capture, get, int, log, MAX_SAFE, MAX_U32, meetingTimers, osMs, playerbot, playersInWorld, record, resolve, seconds, sessions, soulOf,
  type Json, type Ref } from "./common.ts";

/** A captured soul body (the professions family's Body). */
export interface SupplyBody {
  guid: number;
  generation: number;
  soul: number;
  boot: string;
}

/** The professions family's planning interface (17_profession_observation.lua), registered when it is present. */
export const supplyPlanning: {
  planSupplyCurrent: ((ctx: AdapterContext, body: SupplyBody, itemIds: number[], reserves: Record<number, number>, expectedVersion: number,
    callback: (plan: Json | null) => void) => Promise<boolean>) | null;
  snapshot: ((ctx: AdapterContext, body: SupplyBody, recipeIds: number[], reserves: Record<number, number>, supplyItemIds?: number[]) =>
    Promise<{ inventory: Array<{ item_id: number; count: number }> } | null>) | null;
  busy: ((ctx: AdapterContext) => boolean) | null;
} = { planSupplyCurrent: null, snapshot: null, busy: null };

// ---------- 36_supply_jobs.lua -------------------------------------------------------------------

export interface SupplyJob {
  state: "considering_supply";
  soul_id: number;
  character_guid: number;
  boot_id: string;
  generation: number;
  preference_version: number;
  recipient_soul_id: number;
  demand_id: string;
  demand_version: number;
  item_id: number;
  count: number;
  reserve: number;
  expires_ms: number;
  command_authorized: false;
  recipient_accepted: false;
  completion_certified: false;
}

function jobs(ctx: AdapterContext): Map<number, SupplyJob> {
  return ctx.state("meetings-supply-jobs", () => new Map<number, SupplyJob>());
}

const uuid36 = (v: unknown): v is string =>
  typeof v === "string" && v.length === 36 && /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(v);

/** identity(p): soul, boot and generation of a confirmed, enrolled playerbot body (sync: the body's captured soul). */
function identityOf(ctx: AdapterContext, body: SupplyBody): { soul: number; boot: string; generation: number } | null {
  const boot = sessions.boot(ctx);
  const generation = sessions.generation(ctx, body.guid);
  if (!boot || generation === null || !sessions.confirmed(ctx, body.guid) || !sessions.enrolled(body.soul)) return null;
  return { soul: body.soul, boot, generation };
}

export function clearSupply(ctx: AdapterContext, soul: number | null): void {
  if (soul) jobs(ctx).delete(soul);
}

/**
 * J.consider(p, plan, version, reserves): keep the first valid supply candidate of a fresh native-store plan as this
 * soul's short-lived intention (at most 50 live). The professions family's supply hook.
 */
export function considerSupply(ctx: AdapterContext, body: SupplyBody, plan: Json | null, version: number, reserves: Record<number, number>): boolean {
  const id = identityOf(ctx, body);
  if (!id) return false;
  const selected = jobs(ctx);
  selected.delete(id.soul);
  if (!record(plan) || !record(reserves)) return false;
  let job: SupplyJob | undefined;
  try {
    if (!(plan.soul_id === id.soul && plan.boot_id === id.boot && plan.generation === id.generation && plan.preference_version === version &&
      int(version, 1, MAX_SAFE) && plan.demand_source === "native_store" && plan.command_authorized === false &&
      plan.completion_certified === false && Array.isArray(plan.supply_candidates) && plan.supply_candidates.length <= 100)) return false;
    const now = osMs(ctx);
    for (const v of plan.supply_candidates) {
      const r = v?.demand_revision;
      if (record(v) && v.kind === "supply" && uuid36(v.demand_id) && int(v.item_id, 1, MAX_U32) && int(v.count, 1, 20) &&
        v.command_authorized === false && v.completion_certified === false && int(v.capabilities_observed_ms, 1, MAX_SAFE) &&
        v.capabilities_observed_ms <= now + 999 && int(v.valid_until_ms, now + 1, now + 30000) &&
        v.valid_until_ms <= v.capabilities_observed_ms + 30000 && record(r) && r.demand_id === v.demand_id && int(r.version, 1, MAX_SAFE) &&
        int(r.soul_id, 1, MAX_U32) && r.soul_id !== id.soul && sessions.enrolled(r.soul_id) && int(reserves[v.item_id], 0, 100000)) {
        job = { state: "considering_supply", soul_id: id.soul, character_guid: body.guid, boot_id: id.boot, generation: id.generation,
          preference_version: version, recipient_soul_id: r.soul_id, demand_id: v.demand_id, demand_version: r.version, item_id: v.item_id,
          count: v.count, reserve: reserves[v.item_id]!, expires_ms: v.valid_until_ms, command_authorized: false, recipient_accepted: false,
          completion_certified: false };
        break;
      }
    }
  } catch {
    return false;
  }
  if (!job) return false;
  let size = 0;
  for (const [soul, v] of selected) {
    if (v.expires_ms <= osMs(ctx)) selected.delete(soul);
    else size += 1;
  }
  if (size >= 50) return false;
  selected.set(id.soul, job);
  return true;
}

/** J.current(p): the soul's live intention, re-reading its tradeable, non-quest bag stock first. */
export async function currentSupply(ctx: AdapterContext, body: SupplyBody): Promise<SupplyJob | undefined> {
  const id = identityOf(ctx, body);
  if (!id) return undefined;
  const selected = jobs(ctx);
  const job = selected.get(id.soul);
  if (!job) return undefined;
  if (job.boot_id !== id.boot || job.generation !== id.generation || job.character_guid !== body.guid || job.expires_ms <= osMs(ctx)) {
    selected.delete(id.soul);
    return undefined;
  }
  const snapshot = supplyPlanning.snapshot ? await supplyPlanning.snapshot(ctx, body, [], { [job.item_id]: job.reserve }, [job.item_id]) : null;
  let count = 0;
  for (const v of snapshot?.inventory ?? []) if (v.item_id === job.item_id) count = v.count;
  if (count - job.reserve < job.count) {
    selected.delete(id.soul);
    return undefined;
  }
  return { ...job };
}

// ---------- 37_supply_scheduler.lua --------------------------------------------------------------

interface SchedulerState {
  loaded: boolean;
  enabled: boolean;
  busy: boolean;
  attempts: number;
  planned: number;
  selected: number;
  no_candidate: number;
  declined: number;
  failed: number;
  timed_out: number;
  stale: number;
  items: number[];
  reserves: Record<number, number>;
  cooldown: Map<number, number>;
  cursor: number;
  nextTick: number;
  nextStatus: number;
}

type Counter = "planned" | "selected" | "no_candidate" | "declined" | "failed" | "timed_out" | "stale";

function supplyState(ctx: AdapterContext): SchedulerState {
  const S = ctx.state<SchedulerState>("meetings-supply", () => ({ loaded: false, enabled: false, busy: false, attempts: 0, planned: 0,
    selected: 0, no_candidate: 0, declined: 0, failed: 0, timed_out: 0, stale: 0, items: [], reserves: {}, cooldown: new Map(), cursor: 0,
    nextTick: 0, nextStatus: 0 }));
  if (!S.loaded) {
    S.loaded = true;
    const raw = process.env.LIVING_WORLD_SUPPLY_POLICY ?? "";
    if (raw.length > 0 && raw.length <= 4096) {
      try { configureSupply(ctx, JSON.parse(raw), S); } catch { /* an invalid policy leaves the scheduler disabled */ }
    }
  }
  return S;
}

/** S.configure(policy): 1..16 unique {item_id, reserve} rows, once. */
export function configureSupply(ctx: AdapterContext, policy: unknown, state?: SchedulerState): boolean {
  const S = state ?? supplyState(ctx);
  if (S.enabled || !Array.isArray(policy) || policy.length < 1 || policy.length > 16) return false;
  const ids: number[] = [];
  const protectedCounts: Record<number, number> = {};
  for (const row of policy) {
    if (!record(row) || !int(row.item_id, 1, MAX_U32) || protectedCounts[row.item_id] !== undefined || !int(row.reserve, 0, 100000)) return false;
    ids.push(row.item_id);
    protectedCounts[row.item_id] = row.reserve;
  }
  S.items = ids;
  S.reserves = protectedCounts;
  S.enabled = true;
  return true;
}

/** S.begin(p): plan one body's supply from its profession preference (60 s cooldown per soul). */
export async function beginSupply(ctx: AdapterContext, guid: number): Promise<boolean> {
  const S = supplyState(ctx);
  const boot = sessions.boot(ctx);
  const planner = supplyPlanning.planSupplyCurrent;
  if (!S.enabled || S.busy || !boot || !planner || (supplyPlanning.busy && supplyPlanning.busy(ctx)) || !sessions.confirmed(ctx, guid) ||
    !playerbot(ctx, guid)) return false;
  const soul = await soulOf(ctx, guid);
  if (!soul || !sessions.enrolled(soul) || seconds(ctx) < (S.cooldown.get(soul) ?? 0) || S.busy) return false;
  const ref = capture(ctx, guid) as Ref;
  const generation = ref.generation;
  S.busy = true;
  S.attempts += 1;
  S.cooldown.set(soul, seconds(ctx) + 60);
  let finished = false;
  const finish = (outcome?: Counter) => {
    if (finished) return;
    finished = true;
    S.busy = false;
    if (outcome) S[outcome] += 1;
  };
  const current = (): SupplyBody | null => {
    const actor = resolve(ctx, ref);
    return actor && sessions.boot(ctx) === boot && sessions.generation(ctx, actor) === generation && sessions.confirmed(ctx, actor)
      ? { guid: actor, generation, soul, boot } : null;
  };
  meetingTimers.after(25_000, () => finish("timed_out"));
  ctx.queued().background("supply-scheduler", async (bg) => {
    try {
      const r = await get(`/souls/${soul}/profession-preferences`);
      if (finished) return;
      const actor = current();
      if (!actor || (await soulOf(bg, actor.guid)) !== soul) return finish("stale");
      const preference = r.json;
      if (r.status !== 200 || !preference || preference.soul_id !== soul || !int(preference.version, 0, MAX_SAFE) ||
        !Array.isArray(preference.preferred_skills)) return finish("failed");
      if (preference.version === 0 || preference.preferred_skills.length === 0) {
        clearSupply(bg, soul);
        return finish("declined");
      }
      const started = await planner(bg, actor, S.items, S.reserves, preference.version, (plan) => {
        if (finished) return;
        const live = current();
        if (!live) return finish("stale");
        if (!record(plan) || plan.soul_id !== soul || plan.boot_id !== boot || plan.generation !== generation ||
          plan.preference_version !== preference.version || plan.demand_source !== "native_store" || plan.command_authorized !== false ||
          plan.completion_certified !== false || !Array.isArray(plan.supply_candidates)) {
          clearSupply(bg, soul);
          return finish("failed");
        }
        S.planned += 1;
        // Selection is still neither recipient acceptance nor native execution.
        currentSupply(bg, live).then((job) => finish(job ? "selected" : "no_candidate"), () => finish("failed"));
      });
      if (!started) finish("failed");
    } catch {
      finish("failed");
    }
  });
  return true;
}

/** The 5 s scheduler round: begin at most one body from a rotating cursor over ≤ 32 bodies. */
export async function supplyTick(ctx: AdapterContext): Promise<void> {
  const S = supplyState(ctx);
  if (!S.enabled || S.busy) return;
  const players = playersInWorld(ctx);
  const count = players.length;
  for (let i = 0; i < Math.min(count, 32); i++) {
    S.cursor = (S.cursor % count) + 1;
    try {
      if (await beginSupply(ctx, players[S.cursor - 1]!)) return;
    } catch { /* the next body */ }
  }
}

/** Fixed aggregate fields only: no chat, identities, item ids or private scope. Not transaction receipts. */
export function supplyStatus(ctx: AdapterContext) {
  const S = supplyState(ctx);
  return { enabled: S.enabled, busy: S.busy, attempts: S.attempts, planned: S.planned, selected: S.selected, no_candidate: S.no_candidate,
    declined: S.declined, failed: S.failed, timed_out: S.timed_out, stale: S.stale, command_authorized: false, completion_certified: false };
}

/** The controller's cadence: the 5 s round and the 60 s status line. */
export function supplyCadence(ctx: AdapterContext): void {
  const S = supplyState(ctx);
  if (!S.enabled) return;
  const now = ctx.now();
  if (now >= S.nextTick) {
    S.nextTick = now + 5000;
    ctx.queued().background("supply-tick", (bg) => supplyTick(bg));
  }
  if (now >= S.nextStatus) {
    if (S.nextStatus !== 0) {
      log(`supply_scheduler attempts=${S.attempts} planned=${S.planned} selected=${S.selected} no_candidate=${S.no_candidate} ` +
        `declined=${S.declined} failed=${S.failed} timed_out=${S.timed_out} stale=${S.stale} busy=${S.busy}`);
    }
    S.nextStatus = now + 60_000;
  }
}

