// F11 gathering (lua/scripts/12_continuous_gathering.lua and the gathering parts of
// 13_continuous_quest_execution.lua) on protocol v2: one model-approved resource, one
// finite native lease, a real inventory receipt.
//
//   contributor  quest.snapshot gathering_observations (E.gathering_observations) and
//                gathering_execution_receipt (G.observe_active), from the gathering_nodes reader
//   claimer      "gather" (G.claim): the exact approved node, re-found, then one fenced gather lease
//   revoker      "gather" (G.revoke): the lease's `revoke` step stops only the exact native owner
//
// The engine owns the motor and the completion predicate; its terminal receipt becomes
// gathering.completed / gathering.failed (G.drive). Indeterminate outcomes (another boot,
// the body gone or relogged, an unanswered start) report nothing, as on 3.3.5.

import { gatheringExecutionBodies } from "../soul-runtime/gathering.ts";
import { featureRoutes } from "./feature-routes.ts";
import { knownSoulForBot, soulForBot } from "./bot-souls.ts";
import { enqueueLifeEvent } from "./life-events.ts";
import { bodyOf, count, hubBoot, lifeHub, tryObserve, type LifeClaim } from "./continuous-life.ts";
import { callRoute, type AdapterContext } from "./runtime.ts";
import { fenceFor, lease, openLeases, type LeaseHandle, type LeaseTerminal } from "./v2.ts";

export const GATHERING_FEATURE = "gathering";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** G.claim: the soul's lease may run at most 121 s from the claim answer (the engine admits <= 120 s). */
export const GATHER_MAX_MS = 121_000;
/** G.claim: an unanswered claim is abandoned after 8 s. */
export const CLAIM_TIMEOUT_MS = 8_000;
const OBSERVE_PARAMS = { range: 80, max: 20 } as const;
const SAME_KEYS = ["node_guid", "entry", "map_id", "phase_mask", "actor_phase_mask", "native_generation", "skill_id",
  "spell_id", "required_skill"] as const;

export type GatheringRow = Record<string, unknown> & { spawn_id: number; native_generation: number };

interface ClaimedLease {
  lease_id: string;
  activity_id: string;
  activity_version: number;
  adapter: string;
  target_id: number;
  expires_at_ms: number;
}

interface ActiveLease extends ClaimedLease {
  soul_id: number;
  generation: number;
  origin: GatheringRow;
  handle?: LeaseHandle;
}

interface GatheringTable {
  pending: Set<number>;
  active: Map<number, ActiveLease>;
  attempted: Set<string>;
}

function table(ctx: AdapterContext): GatheringTable {
  return ctx.state<GatheringTable>("gathering", () => ({ pending: new Set(), active: new Map(), attempted: new Set() }));
}

const integer = (v: unknown, min: number, max: number): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;

export function gatheringEnabled(source: Record<string, string | undefined> = process.env): boolean {
  return source.AI_MMO_SOUL_GATHERING_ENABLED === "1";
}

/** G.allowed_actor: execution needs the switch and the explicit body selector. */
export function allowedActor(guid: number): boolean {
  return gatheringEnabled() && gatheringExecutionBodies().has(guid);
}

/**
 * E.gathering_observations: the reader's nodes, bounded to four, fail closed. A node the engine would execute is
 * kept only while gathering is enabled, and stays executable only for a selected body; otherwise observation only.
 */
export function gatheringObservations(raw: unknown, guid: number): GatheringRow[] {
  const out: GatheringRow[] = [];
  if (!Array.isArray(raw)) return out;
  for (const row of raw as Record<string, unknown>[]) {
    if (!row || typeof row !== "object") continue;
    const executable = row.execution_available === true;
    if (row.evidence_source === "native_gathering_node" &&
        (row.execution_available === false || (executable && gatheringEnabled())) &&
        row.inventory_capacity_verified === false &&
        integer(row.node_guid, 1, 0xffffffff) && integer(row.entry, 1, 0xffffffff) &&
        integer(row.skill_id, 1, 65535) && integer(row.required_skill, 0, 65535) &&
        integer(row.skill_value, 1, 65535) && row.skill_value >= row.required_skill &&
        typeof row.distance_yards === "number" && row.distance_yards >= 0 && row.distance_yards <= 80) {
      out.push({ ...row, execution_available: executable && allowedActor(guid) } as unknown as GatheringRow);
      if (out.length >= 4) break;
    }
  }
  return out;
}

/** The gathering_nodes reader of a body: its nodes, the ledger receipt, and (for params.spawn_id) the node fence. */
async function readNodes(ctx: AdapterContext, guid: number, generation: number, params: Record<string, unknown>):
  Promise<{ nodes: unknown; receipt?: Record<string, unknown>; snapshot?: string } | null> {
  const data = await tryObserve(ctx, guid, generation, ["gathering_nodes"], params);
  const row = data?.gathering_nodes;
  if (!row) return null;
  return {
    nodes: row.nodes,
    receipt: row.receipt && typeof row.receipt === "object" ? row.receipt as Record<string, unknown> : undefined,
    snapshot: typeof row.snapshot === "string" ? row.snapshot : undefined,
  };
}

/** node(): the approved resource, re-found with every identifying key unchanged and still executable. */
export function sameNode(origin: GatheringRow, row: Record<string, unknown> | undefined): boolean {
  return !!row && row.execution_available === true && row.spawn_id === origin.spawn_id &&
    SAME_KEYS.every((k) => row[k] === origin[k]);
}

function validLease(l: unknown, origin: GatheringRow, now: number): l is ClaimedLease {
  const v = l as Partial<ClaimedLease> | null;
  return !!v && v.adapter === "gather" && typeof v.lease_id === "string" && UUID.test(v.lease_id) &&
    typeof v.activity_id === "string" && UUID.test(v.activity_id) && typeof v.activity_version === "number" &&
    v.activity_version >= 1 && v.target_id === origin.spawn_id && typeof v.expires_at_ms === "number" &&
    v.expires_at_ms > now && v.expires_at_ms <= now + GATHER_MAX_MS;
}

/**
 * G.drive's reading of a v2 terminal: the receipt (null when native admission was not observed), or null for an
 * indeterminate outcome the durable boot/generation reconciliation owns (no event).
 */
export function gatheringTerminal(terminal: LeaseTerminal, origin: GatheringRow):
  { receipt: Record<string, unknown> | null } | null {
  const raw = terminal.receipt?.gathering_receipt;
  const receipt = raw && typeof raw === "object" && (raw as Record<string, unknown>).native_generation === origin.native_generation
    ? raw as Record<string, unknown> : null;
  switch (terminal.phase) {
    case "completed":
    case "failed":
      return { receipt };
    case "expired":
      return terminal.synthetic ? null : { receipt };
    case "denied":
      // The body left, relogged, or the boot changed before dispatch: the claim is dropped. Any other refusal is a
      // dispatch the engine did not admit (3.3.5: node() not found or ExecuteSoulGathering false).
      if (terminal.reason === "stale_boot" || terminal.reason === "actor_unavailable" || terminal.reason === "stale_generation")
        return null;
      return { receipt: null };
    default:
      return null;   // revoked (relog, restart) or cancelled: indeterminate
  }
}

/** The G.drive life event. */
export function gatheringEvent(claimed: ClaimedLease, origin: GatheringRow, receipt: Record<string, unknown> | null) {
  const acquired = receipt && Array.isArray(receipt.acquired) ? receipt.acquired : [];
  const completed = !!receipt && receipt.phase === "completed" && acquired.length > 0;
  return {
    kind: completed ? "gathering.completed" : "gathering.failed",
    payload: {
      execution_lease_id: claimed.lease_id, activity_id: claimed.activity_id, activity_version: claimed.activity_version,
      resource_spawn_id: origin.spawn_id, ...(receipt ? { gathering_receipt: receipt } : {}),
      native_admission_status: receipt ? "admitted" : "unobserved",
      reason: receipt ? receipt.reason : "native_admission_unobserved",
      evidence_source: receipt ? receipt.evidence_source : "native_execution_admission_observation",
      available_adapters: [], eligible_target_ids: [],
    },
  };
}

async function deliver(ctx: AdapterContext, send: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 30; attempt++) {
    if (send()) return;
    await ctx.sleep(1000);
  }
}

/** The claim route, abandoned (no lease) when it has not answered within 8 s. */
async function claimRoute(body: Record<string, unknown>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), CLAIM_TIMEOUT_MS); });
  try {
    return await Promise.race([callRoute<ClaimedLease>(featureRoutes.continuousLife, "/quest-executions/claim", body), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** G.claim. Returns whether the candidate slot was consumed. */
export function claimGathering(claim: LifeClaim): boolean {
  const { ctx, boot, candidate, body } = claim;
  const guid = body.player.guid;
  const soul = candidate.soul_id;
  const target = candidate.target_id;
  const t = table(ctx);
  if (!ctx.has(GATHERING_FEATURE) || !allowedActor(guid) || t.pending.has(guid) || t.active.has(guid) ||
      !integer(target, 1, 0xffffffff)) return false;
  const known = knownSoulForBot(ctx, guid);
  if (known !== null && known !== soul) return false;
  t.pending.add(guid);
  ctx.background("gathering-claim", async (bg) => {
    let claimed: ClaimedLease | null = null;
    let origin: GatheringRow | null = null;
    try {
      if ((await soulForBot(bg, guid)) !== soul) return;
      const observed = await readNodes(bg, guid, body.generation, { ...OBSERVE_PARAMS });
      origin = gatheringObservations(observed?.nodes, guid).find((row) => row.execution_available === true && row.spawn_id === target) ?? null;
      if (!origin) return;
      count(bg, "gathering_claim_requested");
      const res = await claimRoute({ soul_id: soul, boot_id: boot, character_guid: guid, actor_generation: body.generation,
        gathering: origin });
      if (!res || res.status !== 200 || !validLease(res.json, origin, bg.now()) || t.attempted.has(res.json.lease_id)) return;
      claimed = res.json;
      t.attempted.add(claimed.lease_id);
    } finally {
      t.pending.delete(guid);
    }
    if (!claimed || !origin) return;
    const current = bodyOf(bg, guid);
    if (!current || current.generation !== body.generation || !allowedActor(guid) || hubBoot(bg) !== boot ||
        (await soulForBot(bg, guid)) !== soul) return;
    const active: ActiveLease = { ...claimed, soul_id: soul, generation: body.generation, origin };
    t.active.set(guid, active);
    try {
      await drive(bg, boot, guid, active);
    } finally {
      if (t.active.get(guid) === active) t.active.delete(guid);
    }
  });
  return true;
}

/** Dispatch the claimed lease (node() + ExecuteSoulGathering), then follow it to its terminal (G.drive). */
async function drive(ctx: AdapterContext, boot: string, guid: number, active: ActiveLease): Promise<void> {
  const origin = active.origin;
  const report = (receipt: Record<string, unknown> | null) => {
    const event = gatheringEvent(active, origin, receipt);
    count(ctx, event.kind === "gathering.completed" ? "gathering_completed" : "gathering_failed");
    return deliver(ctx, () => enqueueLifeEvent(ctx, { guid, generation: active.generation }, active.soul_id, event.kind,
      `gathering:${active.lease_id}:terminal`, event.payload));
  };
  // node(): re-find the exact approved resource; its fence is what the engine recomputes at admission.
  const fresh = await readNodes(ctx, guid, active.generation, { ...OBSERVE_PARAMS, spawn_id: origin.spawn_id });
  const row = gatheringObservations(fresh?.nodes, guid).find((r) => r.spawn_id === origin.spawn_id);
  if (!fresh || !sameNode(origin, row) || !fresh.snapshot) return report(null);
  const fence = fenceFor(ctx, guid, { ttl_ms: active.expires_at_ms - ctx.now(), snapshot: fresh.snapshot });
  if (!fence || fence.generation !== active.generation) return;
  fence.expires_at_ms = active.expires_at_ms;
  count(ctx, "gathering_dispatched");
  const handle = lease(ctx, {
    adapter: "gather", lease_id: active.lease_id, fence,
    params: { spawn_id: origin.spawn_id, node_guid: origin.node_guid, entry: origin.entry, map_id: origin.map_id,
      actor_phase_mask: origin.actor_phase_mask, phase_mask: origin.phase_mask, native_generation: origin.native_generation,
      skill_id: origin.skill_id, spell_id: origin.spell_id },
  });
  active.handle = handle;
  const terminal = await handle.terminal;
  const outcome = gatheringTerminal(terminal, origin);
  // Durable boot/generation reconciliation owns indeterminate attempts.
  const current = bodyOf(ctx, guid);
  if (!outcome || !current || current.generation !== active.generation || hubBoot(ctx) !== boot ||
      knownSoulForBot(ctx, guid) !== active.soul_id) {
    count(ctx, "gathering_indeterminate");
    return;
  }
  let receipt = outcome.receipt;
  if (!receipt && terminal.phase === "expired") {
    // The engine's own deadline: read the ledger receipt, as G.drive did at its deadline.
    const late = await readNodes(ctx, guid, active.generation, { ...OBSERVE_PARAMS });
    const r = late?.receipt;
    if (r && r.lease_id === active.lease_id && r.native_generation === origin.native_generation) receipt = r;
  }
  await report(receipt);
}

/** G.revoke: stop only the exact native owner of a revoked soul plan. */
export function revokeGathering(ctx: AdapterContext, row: Record<string, unknown>): boolean {
  if (!ctx.has(GATHERING_FEATURE) || typeof row.lease_id !== "string" || !UUID.test(row.lease_id) ||
      !row.gathering || typeof row.gathering !== "object" || !integer(row.character_guid, 1, 0xffffffff)) return false;
  const guid = row.character_guid;
  const body = bodyOf(ctx, guid);
  if (!body || knownSoulForBot(ctx, guid) !== row.soul_id || body.generation !== row.actor_generation) return false;
  const nativeGeneration = (row.gathering as Record<string, unknown>).native_generation;
  if (!integer(nativeGeneration, 1, Number.MAX_SAFE_INTEGER)) return false;
  const active = table(ctx).active.get(guid);
  const handle = active?.lease_id === row.lease_id && active.handle ? active.handle
    : openLeases(ctx).find((h) => h.lease_id === row.lease_id && h.adapter === "gather");
  if (!handle) return false;
  ctx.background("gathering-revoke", async () => {
    try {
      await handle.step("revoke", { native_generation: nativeGeneration });
      count(ctx, "gathering_revoked");
    } catch {
      // Not the exact active native owner (already terminal, another login): nothing to stop.
    }
  });
  return true;
}

/** G.observe_active: the native receipt of this body's active lease, for its quest.snapshot. */
function activeReceipt(ctx: AdapterContext, guid: number, receipt: unknown): Record<string, unknown> | undefined {
  const active = table(ctx).active.get(guid);
  const r = receipt as Record<string, unknown> | undefined;
  return active && r && typeof r === "object" && r.lease_id === active.lease_id ? r : undefined;
}

lifeHub.claimers.set("gather", claimGathering);
lifeHub.revokers.set("gather", revokeGathering);
lifeHub.contributors.push({
  readers: (candidate) => (candidate.observe_gathering === true ? ["gathering_nodes"] : []),
  contribute: ({ ctx, candidate, body, observed }) => {
    if (!ctx.has(GATHERING_FEATURE)) return null;
    const row = observed.gathering_nodes;
    if (!row) return null;
    const fields: Record<string, unknown> = {
      gathering_observations: candidate.observe_gathering === true ? gatheringObservations(row.nodes, body.player.guid) : [],
    };
    const receipt = activeReceipt(ctx, body.player.guid, row.receipt);
    if (receipt) fields.gathering_execution_receipt = receipt;
    return { fields };
  },
});
