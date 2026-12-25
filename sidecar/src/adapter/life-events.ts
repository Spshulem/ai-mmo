// Native life events for the continuous-life inbox: the bounded delivery FIFO of
// lua/scripts/07_soul_progress.lua (enqueueLifeEvent / DrainLifeQueue), moved
// into the sidecar. Delivery is an in-process call to the same /soul/life/events
// route the 3.3.5 realm posts to.
//
// - At most 512 queued events, delivered strictly one at a time, oldest first.
// - 2xx: delivered. 4xx other than 408/429: rejected and dropped. Anything else:
//   retried with the same event id and dedupe key, 2^n s backoff (max 60 s), at
//   most 10 attempts. Gameplay is never replayed here.
// - occurred_at_ms is the native instant (or now); it may not be in the future.
//   A sub-second native instant is accepted only from a matching terminal receipt.

import { randomUUID } from "node:crypto";
import { featureRoutes } from "./feature-routes.ts";
import { callRoute, type AdapterContext } from "./runtime.ts";
import { currentBoot } from "./v2.ts";

export const LIFE_QUEUE_MAX = 512;
export const LIFE_RETRY_LIMIT = 10;

export interface LifeActor {
  guid: number;
  generation: number;
  boot_id?: string;
  occurred_at_ms?: number;
}

type Payload = Record<string, any>;

interface Entry {
  kind: string;
  attempts: number;
  nextAt: number;
  body: Record<string, unknown>;
}

interface LifeQueue {
  queue: Entry[];
  active: boolean;
  sent: number;
  accepted: number;
  failed: number;
  timer: boolean;
}

function lifeQueue(ctx: AdapterContext): LifeQueue {
  return ctx.state<LifeQueue>("life-events", () => ({ queue: [], active: false, sent: 0, accepted: 0, failed: 0, timer: false }));
}

const isObject = (v: unknown): v is Payload => typeof v === "object" && v !== null && !Array.isArray(v);
const integer = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v);

/**
 * The 07_soul_progress.lua acceptance of a native sub-second instant: only an adapter terminal receipt of the event's
 * own kind supplies it, and it must be the receipt's own instant.
 */
export function nativeInstantAccepted(kind: string, actor: LifeActor, boot: string, payload: Payload, nativeOccurred: number): boolean {
  const party = kind === "party.departed" && isObject(payload.party_departure_receipt) &&
    payload.party_departure_receipt.departed_at_ms === nativeOccurred;
  const duel = (kind === "duel.completed" || kind === "duel.failed") && isObject(payload.duel_receipt) &&
    isObject(payload.peer_duel_receipt) && payload.duel_receipt.ended_at_ms === nativeOccurred &&
    payload.peer_duel_receipt.ended_at_ms === nativeOccurred;
  const preparation = (kind === "dungeon.preparation.ended" || kind === "dungeon.preparation.failed") &&
    isObject(payload.dungeon_preparation_receipt) && payload.dungeon_preparation_receipt.observed_at_ms === nativeOccurred &&
    payload.dungeon_preparation_receipt.gameplay_completion_observed === false;
  const receipt = payload.dungeon_encounter_receipt;
  const custody = payload.dungeon_loot_receipt;
  const lootTerminal = (kind === "dungeon.loot.completed" || kind === "dungeon.loot.failed") && isObject(custody) &&
    custody.observed_at_ms === nativeOccurred && custody.boot_id === boot && custody.character_guid === actor.guid &&
    custody.actor_generation === actor.generation && custody.lease_id === payload.execution_lease_id &&
    custody.reason === payload.reason && custody.evidence_source === "native_corpse_inventory_acquisition" &&
    custody.dungeon_completion_observed === false && typeof custody.in_inventory === "boolean" &&
    typeof custody.item_guid === "string" && custody.item_guid.length <= 20 &&
    typeof custody.defeat_observed_at_ms === "number" && typeof custody.expires_at_ms === "number" &&
    nativeOccurred >= custody.defeat_observed_at_ms && custody.expires_at_ms <= custody.defeat_observed_at_ms + 30000 &&
    ((kind === "dungeon.loot.completed" && custody.phase === "completed" && custody.custody_observed === true &&
      custody.reason === "native_corpse_inventory_acquisition" && /^[1-9][0-9]*$/.test(custody.item_guid) &&
      nativeOccurred < custody.expires_at_ms) ||
     (kind === "dungeon.loot.failed" && custody.custody_observed === false && custody.in_inventory === false &&
      custody.item_guid === "0" && ((custody.phase === "failed" &&
        (custody.reason === "native_scope_unavailable" || custody.reason === "native_loot_cancelled")) ||
       (custody.phase === "indeterminate" && ["native_replay_or_durability_uncertain", "native_slot_attempt_without_custody",
         "native_loot_cancelled", "native_consent_or_transport_uncertain"].includes(custody.reason)))));
  const read = payload.dungeon_loot_read;
  const loot = kind === "quest.snapshot" && isObject(read) && read.character_guid === actor.guid &&
    read.actor_generation === actor.generation && isObject(read.loot_observation) &&
    read.loot_observation.evidence_source === "native_attributed_corpse_loot" &&
    read.loot_observation.observed_at_ms === nativeOccurred && read.loot_observation.execution_available === false &&
    read.loot_observation.custody_observed === false && read.loot_observation.inventory_capacity_verified === false;
  const encounter = (kind === "dungeon.encounter.ended" || kind === "dungeon.encounter.failed") && isObject(receipt) &&
    receipt.observed_at_ms === nativeOccurred && receipt.evidence_source === "native_encounter_owner_bridge" &&
    receipt.gameplay_completion_observed === false && receipt.boot_id === boot && receipt.character_guid === actor.guid &&
    receipt.actor_generation === actor.generation && typeof receipt.lease_id === "string" &&
    receipt.lease_id === payload.execution_lease_id && receipt.reason === payload.reason &&
    ((kind === "dungeon.encounter.ended" && receipt.phase === "encounter_ended" && isObject(receipt.defeat) &&
      receipt.defeat.evidence_source === "native_unit_kill_action" && receipt.defeat.observed_at_ms === nativeOccurred &&
      typeof receipt.expires_at_ms === "number" && nativeOccurred < receipt.expires_at_ms) ||
     (kind === "dungeon.encounter.failed" && receipt.defeat === undefined &&
      ["denied", "cancelled", "expired", "failed"].includes(receipt.phase)));
  const instance = payload.dungeon_run_observation;
  const progress = isObject(instance) ? instance.run_progress : undefined;
  const dungeonRun = (kind === "dungeon.run.progress" || kind === "dungeon.run.completed") && isObject(progress) &&
    instance.character_guid === actor.guid && instance.actor_generation === actor.generation &&
    instance.gameplay_completion_observed === false && instance.encounter_authority_available === false &&
    instance.evidence_source === "native_dungeon_instance_membership" && progress.boot_id === boot &&
    progress.observed_at_ms === nativeOccurred && progress.execution_available === false &&
    progress.evidence_source === "native_loaded_encounter_catalog_and_mask" && payload.gameplay_certified === false &&
    payload.completion_scope === "own_native_catalog_observation" && typeof progress.required_mask === "number" &&
    progress.required_mask > 0 && ((kind === "dungeon.run.completed") === (progress.completed_mask === progress.required_mask));
  return party || duel || preparation || encounter || loot || lootTerminal || dungeonRun;
}

function schedule(ctx: AdapterContext, delayMs: number): void {
  const q = lifeQueue(ctx);
  if (q.timer) return;
  q.timer = true;
  ctx.background("life-events-drain", async (bg) => {
    await bg.sleep(delayMs);
    q.timer = false;
    await drain(bg);
  });
}

async function drain(ctx: AdapterContext): Promise<void> {
  const q = lifeQueue(ctx);
  if (q.active || q.queue.length === 0) return;
  const entry = q.queue[0]!;
  if (ctx.now() < entry.nextAt) {
    schedule(ctx, Math.max(100, entry.nextAt - ctx.now()));
    return;
  }
  q.active = true;
  q.sent += 1;
  let status = 0;
  try {
    status = (await callRoute(featureRoutes.continuousLife, "/events", entry.body)).status;
  } catch {
    status = 0;
  } finally {
    q.active = false;
  }
  if (status >= 200 && status < 300) {
    q.accepted += 1;
    q.queue.shift();
  } else if (status >= 400 && status < 500 && status !== 408 && status !== 429) {
    q.failed += 1;
    console.warn(`[adapter] continuous_life_event rejected status=${status} kind=${entry.kind}`);
    q.queue.shift();
  } else {
    q.failed += 1;
    entry.attempts += 1;
    if (entry.attempts >= LIFE_RETRY_LIMIT) {
      console.warn(`[adapter] continuous_life_event exhausted kind=${entry.kind} attempts=${entry.attempts}`);
      q.queue.shift();
    } else {
      entry.nextAt = ctx.now() + Math.min(2 ** entry.attempts, 60) * 1000;
    }
  }
  if (q.queue.length > 0) schedule(ctx, 100);
}

/**
 * Queue one native life event for `soul`. Returns false when it cannot be accepted (no boot, a full queue, a
 * future or malformed instant, or a native instant without its receipt).
 */
export function enqueueLifeEvent(
  ctx: AdapterContext,
  actor: LifeActor,
  soul: number,
  kind: string,
  dedupe: string,
  payload: Payload,
  nativeOccurred?: number,
): boolean {
  const q = lifeQueue(ctx);
  const boot = actor.boot_id ?? currentBoot(ctx);
  if (!boot || q.queue.length >= LIFE_QUEUE_MAX || !Number.isSafeInteger(soul) || soul <= 0) {
    console.warn(`[adapter] continuous_life_event unavailable kind=${kind} queued=${q.queue.length}`);
    return false;
  }
  let now = ctx.now();
  let occurred = actor.occurred_at_ms ?? now;
  if (!integer(occurred) || occurred < 0 || occurred > now + 999) return false;
  if (nativeOccurred !== undefined) {
    if (!integer(nativeOccurred) || nativeOccurred < 0 || nativeOccurred > now + 999 ||
        !nativeInstantAccepted(kind, actor, boot, payload, nativeOccurred)) return false;
    occurred = nativeOccurred;
    now = Math.max(now, occurred);
  }
  if (kind === "quest.snapshot" && isObject(payload.party_departure)) payload.party_departure.observed_at_ms = now;
  if (kind === "quest.snapshot" && Array.isArray(payload.duel_observations)) {
    for (const row of payload.duel_observations) if (isObject(row)) row.observed_at_ms = now;
  }
  q.queue.push({
    kind,
    attempts: 0,
    nextAt: 0,
    body: {
      event_id: randomUUID(), soul_id: soul, source: { kind: "native", identity: "worldserver.quest", boot_id: boot },
      dedupe_key: dedupe, kind, actor_soul_id: soul, actor_generation: actor.generation,
      occurred_at_ms: occurred, observed_at_ms: now, audience: "self", authority: "observed", payload_version: 1,
      payload,
    },
  });
  schedule(ctx, 1);
  return true;
}

export function lifeEventStatus(ctx: AdapterContext) {
  const q = lifeQueue(ctx);
  return { queued: q.queue.length, active: q.active, sent: q.sent, accepted: q.accepted, failed: q.failed };
}
