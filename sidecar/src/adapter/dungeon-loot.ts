// F10 dungeon loot custody (lua/scripts/12_continuous_dungeon_loot.lua) on protocol v2.
//
// Own fresh reads -> separate persisted soul choice -> one-shot dispatch and consume -> native owner motor -> copied
// factual terminal. Never opens or stores here, renews the defeat window or infers custody from transport
// responses. The `dungeon_loot` lease start is SubmitSoulDungeonLoot (the engine's owner motor burns native replay,
// checks persisted currency and stores exactly one ordinary slot); its cancel is CancelSoulDungeonLoot; every
// receipt fact comes from the `dungeon_loot` reader (ReadSoulDungeonLootReceipt).
//
// Idle on cores that do not hand `dungeon_loot` to the sidecar (3.3.5 keeps its Lua).

import { soulForBot } from "./bot-souls.ts";
import { bodyOf, hubBoot, readerFields, tryObserve } from "./continuous-life.ts";
import { encounterEnabled, encounterHooks, decimal, integer, post, selectedCohort, split, uuid } from "./dungeon-encounter.ts";
import { enqueueLifeEvent } from "./life-events.ts";
import type { AdapterContext, Controller } from "./runtime.ts";
import { lease, type LeaseHandle } from "./v2.ts";
import { DEADMINES_MAP_ID } from "../soul-runtime/dungeon-ids.ts";

const MAX_SAFE = 9007199254740991;
const MAX_U32 = 4294967295;
type Row = Record<string, any>;
const isObject = (v: unknown): v is Row => typeof v === "object" && v !== null && !Array.isArray(v);
const osTime = (ctx: AdapterContext) => Math.floor(ctx.now() / 1000);
const copy = <T>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)));

/** The 1 s driver loop. Tests turn it off and call driveLoot() themselves. */
export const lootDriver: { loop: boolean } = { loop: true };

export function lootEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return encounterEnabled(env) && env.AI_MMO_SOUL_DUNGEON_MOTOR_ENABLED === "1";
}

interface Tracked {
  body: number;
  epoch: number;
  soul: number;
  boot: string;
  defeat: number;
  nextRead: number;
}

interface LootRun {
  body: number;
  epoch: number;
  soul: number;
  boot: string;
  activity: string;
  version: number;
  lease?: string;
  claimExpires?: number;
  wire?: string;
  expires?: number;
  expected?: Row;
  handle?: LeaseHandle;
  submitted?: boolean;
  cancelled?: boolean;
  terminal?: Row;
}

interface LootState {
  tracked: Map<number, Tracked>;
  pending: Map<number, LootRun>;
  active: Map<number, LootRun>;
  seen: Set<string>;
  seenCount: number;
  nextPoll: number;
  pollPending: boolean;
  readCursor: number;
  driving: boolean;
  looping: boolean;
}

export function lootState(ctx: AdapterContext): LootState {
  return ctx.state<LootState>("dungeon-loot", () => ({ tracked: new Map(), pending: new Map(), active: new Map(), seen: new Set(),
    seenCount: 0, nextPoll: 0, pollPending: false, readCursor: 0, driving: false, looping: false }));
}

async function resolve(ctx: AdapterContext, run: { body: number; epoch: number; soul: number; boot: string }) {
  if (hubBoot(ctx) !== run.boot) return null;
  const p = bodyOf(ctx, run.body);
  if (!p || !selectedCohort().has(run.body) || p.generation !== run.epoch) return null;
  let soul: number | null = null;
  try {
    soul = await soulForBot(ctx, run.body);
  } catch {
    soul = null;
  }
  const again = bodyOf(ctx, run.body);
  return soul === run.soul && again && again.generation === run.epoch ? again : null;
}

/**
 * L.track: only an actual already-copied own native defeat starts this bounded read window. It is not consent and
 * cannot refresh the original defeat timestamp.
 */
export function trackLoot(ctx: AdapterContext, guid: number, generation: number, soul: number, boot: string, defeat: number): boolean {
  const L = lootState(ctx);
  const p = bodyOf(ctx, guid);
  const nowMs = osTime(ctx) * 1000;
  if (!lootEnabled() || !ctx.has("dungeon_loot") || hubBoot(ctx) !== boot || !uuid(boot) || !p || p.generation !== generation ||
      !selectedCohort().has(guid) || !integer(soul, MAX_U32) || !integer(defeat, MAX_SAFE, true) || defeat > nowMs + 999 ||
      defeat + 30000 <= nowMs) return false;
  const prior = L.tracked.get(guid);
  if (prior && prior.boot === boot && prior.defeat === defeat) return true;
  L.tracked.set(guid, { body: guid, epoch: generation, soul, boot, defeat, nextRead: 0 });
  return true;
}
encounterHooks.trackLoot = trackLoot;

async function readLoot(ctx: AdapterContext, guid: number, generation: number, leaseId?: string): Promise<Row | null> {
  const data = await tryObserve(ctx, guid, generation, ["dungeon_loot"], leaseId ? { lease_id: leaseId } : undefined);
  const row = data?.dungeon_loot;
  return isObject(row) ? row : null;
}

async function observeTracked(ctx: AdapterContext, run: Tracked): Promise<void> {
  const p = await resolve(ctx, run);
  if (!p) return;
  const data = await tryObserve(ctx, run.body, run.epoch, ["dungeon_loot", "recovery_state"]);
  const row = data?.dungeon_loot?.read;
  if (!isObject(row) || row.character_guid !== run.body || row.actor_generation !== run.epoch ||
      row.defeat_observed_at_ms !== run.defeat || !uuid(row.defeat_action_id) || !isObject(row.loot_observation)) return;
  const o = row.loot_observation;
  const nowMs = osTime(ctx) * 1000;
  if (!integer(o.observed_at_ms, MAX_SAFE) || o.observed_at_ms < run.defeat || o.observed_at_ms >= run.defeat + 30000 ||
      o.observed_at_ms > nowMs + 999 || o.actor_in_combat !== false || o.execution_available !== false ||
      o.custody_observed !== false || o.inventory_capacity_verified !== false ||
      o.evidence_source !== "native_attributed_corpse_loot") return;
  const recovery = readerFields(data?.recovery_state) ?? undefined;
  enqueueLifeEvent(ctx, { guid: run.body, generation: run.epoch }, run.soul, "quest.snapshot",
    `loot:read:${row.defeat_action_id}:${o.observed_at_ms}`,
    { available_adapters: [], eligible_target_ids: [], evidence_source: "native_quest_log", recovery, dungeon_loot_read: copy(row) },
    o.observed_at_ms);
}

/** decode(t, run): the persisted dispatch's exact own ordinary-slot wire, or null. */
export function decodeLootDispatch(ctx: AdapterContext, t: unknown, run: LootRun): { wire: string; expires: number; expected: Row } | null {
  const selected = selectedCohort();
  const nowMs = osTime(ctx) * 1000;
  if (!isObject(t) || t.boot_id !== run.boot || t.soul_id !== run.soul || t.character_guid !== run.body ||
      t.actor_generation !== run.epoch || t.lease_id !== run.lease || t.activity_id !== run.activity ||
      t.activity_version !== run.version || t.evidence_source !== "persisted_dungeon_loot_dispatch" ||
      t.native_execution_observed !== false || typeof t.wire !== "string" || t.wire.length > 1024) return null;
  const f = split(t.wire, "|", 26);
  if (!f || f[0] !== "loot1" || f[1] !== run.lease || f[2] !== run.boot) return null;
  for (let i = 1; i <= 6; i++) if (!uuid(f[i])) return null;
  if (f[1] === f[5] || f[23] !== "ordinary" || f[24] !== "own" || f[8] !== String(DEADMINES_MAP_ID)) return null;
  const numeric: Record<number, number> = {};
  for (let i = 7; i <= 19; i++) {
    const max = i >= 18 ? MAX_SAFE : MAX_U32;
    const n = decimal(f[i], max, i === 16 || i === 17 || i === 19);
    if (n === null) return null;
    numeric[i] = n;
  }
  const defeat = decimal(f[21], MAX_SAFE, true), expires = decimal(f[22], MAX_SAFE);
  if (numeric[7] !== run.body || numeric[19] !== run.epoch || numeric[18] !== t.native_generation || numeric[15]! > 255 ||
      numeric[16]! > 15 || numeric[17]! > 4 || defeat === null || expires === null || expires !== t.expires_at_ms ||
      expires !== run.claimExpires || expires > defeat + 30000 || expires <= nowMs || defeat > nowMs + 999 ||
      f[20]!.length !== 16 || !/^[0-9a-f]+$/.test(f[20]!) || f[20] === "0000000000000000") return null;
  const roster = split(f[25], ";", 5);
  if (!roster) return null;
  const members: number[] = [];
  let own = 0, prior = 0;
  for (const v of roster) {
    const body = decimal(v, MAX_U32);
    if (body === null || body <= prior || !selected.has(body)) return null;
    members.push(body);
    prior = body;
    if (body === run.body) own += 1;
  }
  if (own !== 1) return null;
  return { wire: t.wire, expires, expected: { lease_id: run.lease, boot_id: run.boot, encounter_id: f[3], dispatch_id: f[4],
    defeat_lease_id: f[5], defeat_action_id: f[6], character_guid: run.body, native_generation: numeric[18],
    actor_generation: run.epoch, map_id: DEADMINES_MAP_ID, instance_id: numeric[9], group_guid: numeric[10], phase_mask: numeric[11],
    target_phase_mask: numeric[12], target_entry: numeric[13], item_id: numeric[14], quantity: numeric[15], slot: numeric[16],
    loot_method: numeric[17], target_guid: f[20], defeat_observed_at_ms: defeat, expires_at_ms: expires,
    member_character_guids: members } };
}

function clearPending(ctx: AdapterContext, run: LootRun): void {
  const L = lootState(ctx);
  if (L.pending.get(run.body) === run) L.pending.delete(run.body);
}

/** L.claim: claim -> dispatch -> consume -> one exact owner submission. True when the claim was sent. */
export function claimLoot(ctx: AdapterContext, candidate: unknown): boolean {
  const L = lootState(ctx);
  const boot = hubBoot(ctx);
  const c = candidate as Row;
  if (!lootEnabled() || !boot || !isObject(c) || c.boot_id !== boot || !uuid(c.boot_id) || !uuid(c.activity_id) ||
      !uuid(c.fresh_event_id) || !integer(c.activity_version, MAX_SAFE) || !integer(c.soul_id, MAX_U32) ||
      !integer(c.actor_generation, MAX_SAFE, true) || !selectedCohort().has(c.character_guid) ||
      L.pending.has(c.character_guid) || L.active.has(c.character_guid) || L.seenCount >= 12800) return false;
  const p = bodyOf(ctx, c.character_guid);
  if (!p || p.generation !== c.actor_generation) return false;
  const run: LootRun = { body: c.character_guid, epoch: c.actor_generation, soul: c.soul_id, boot: c.boot_id,
    activity: c.activity_id, version: c.activity_version };
  L.pending.set(run.body, run);
  ctx.background("dungeon-loot-claim", async (bg) => {
    // cached_playerbot_soul: the body must still carry the candidate's soul.
    if (!(await resolve(bg, run))) {
      clearPending(bg, run);
      return;
    }
    const claim = await post("/dungeon-loot/claim", { boot_id: run.boot, soul_id: run.soul, fresh_event_id: c.fresh_event_id }, 8000);
    if (L.pending.get(run.body) !== run) return;
    const l = claim.json;
    const nowMs = osTime(bg) * 1000;
    if (claim.status !== 200 || !isObject(l) || !lootEnabled() || !(await resolve(bg, run)) || l.adapter !== "dungeon_loot" ||
        !uuid(l.lease_id) || l.activity_id !== run.activity || l.activity_version !== run.version || l.soul_id !== run.soul ||
        l.execution_available !== false || l.native_execution_observed !== false || !isObject(l.offer) ||
        l.offer.boot_id !== run.boot || l.offer.character_guid !== run.body || l.offer.actor_generation !== run.epoch ||
        !integer(l.expires_at_ms, MAX_SAFE) || l.expires_at_ms <= nowMs || L.seen.has(l.lease_id)) {
      clearPending(bg, run);
      return;
    }
    run.lease = l.lease_id;
    run.claimExpires = l.expires_at_ms;
    L.seen.add(l.lease_id);
    L.seenCount += 1;
    // The server rereads the newest own snapshot under the approval locks. A lost dispatch response is never retried.
    const dispatch = await post("/dungeon-loot/dispatch", { boot_id: run.boot, soul_id: run.soul, lease_id: run.lease }, 8000);
    if (L.pending.get(run.body) !== run) return;
    const parsed = decodeLootDispatch(bg, dispatch.json, run);
    if (dispatch.status !== 200 || !parsed || !lootEnabled() || !(await resolve(bg, run))) {
      clearPending(bg, run);
      return;
    }
    run.wire = parsed.wire;
    run.expires = parsed.expires;
    run.expected = parsed.expected;
    L.active.set(run.body, run);
    const consumed = await post("/dungeon-loot/consume", { boot_id: run.boot, soul_id: run.soul, lease_id: run.lease, wire: run.wire }, 8000);
    clearPending(bg, run);
    if (L.active.get(run.body) !== run) return;
    const value = consumed.json;
    const own = await resolve(bg, run);
    if (consumed.status !== 200 || !isObject(value) || value.consumed !== true || value.native_execution_observed !== false ||
        !lootEnabled() || !own || osTime(bg) * 1000 >= run.expires) return;
    // Enqueue only. The owner motor burns native replay and checks persisted currency before opening AND storage.
    run.handle = lease(bg, { adapter: "dungeon_loot", lease_id: run.lease,
      fence: { boot_id: run.boot, guid: run.body, generation: run.epoch, native_generation: parsed.expected.native_generation,
        expires_at_ms: run.expires }, params: { wire: run.wire } });
    run.submitted = (await run.handle.admitted).admitted === true;
  });
  return true;
}

const TERMINAL_REASONS: Record<string, Set<string>> = {
  completed: new Set(["native_corpse_inventory_acquisition"]),
  failed: new Set(["native_scope_unavailable", "native_loot_cancelled"]),
  indeterminate: new Set(["native_replay_or_durability_uncertain", "native_slot_attempt_without_custody", "native_loot_cancelled",
    "native_consent_or_transport_uncertain"]),
};

/** The copied terminal for one own receipt, or null (not terminal / not this exact lease). */
export function lootTerminal(run: LootRun, r: unknown): Row | null {
  if (!isObject(r) || !TERMINAL_REASONS[r.phase]?.has(r.reason) || r.evidence_source !== "native_corpse_inventory_acquisition" ||
      r.dungeon_completion_observed !== false || !integer(r.observed_at_ms, MAX_SAFE) || typeof r.in_inventory !== "boolean") return null;
  for (const [k, v] of Object.entries(run.expected ?? {})) {
    if (k === "member_character_guids") {
      if (!Array.isArray(r[k]) || r[k].length !== 5) return null;
      for (let i = 0; i < (v as number[]).length; i++) if (r[k][i] !== (v as number[])[i]) return null;
    } else if (r[k] !== v) return null;
  }
  if (r.observed_at_ms < r.defeat_observed_at_ms || typeof r.item_guid !== "string") return null;
  if (r.phase === "completed") {
    if (r.custody_observed !== true || r.observed_at_ms >= run.expires! || !/^[1-9]\d*$/.test(r.item_guid) || r.item_guid.length > 20 ||
        (r.item_guid.length === 20 && r.item_guid > "18446744073709551615")) return null;
  } else if (r.custody_observed !== false || r.in_inventory !== false || r.item_guid !== "0") return null;
  return { execution_lease_id: run.lease, activity_id: run.activity, activity_version: run.version, reason: r.reason,
    dungeon_loot_receipt: copy(r), available_adapters: [] };
}

async function collect(ctx: AdapterContext, run: LootRun): Promise<void> {
  const L = lootState(ctx);
  if (!run.terminal) {
    const r = (await readLoot(ctx, run.body, run.epoch, run.lease))?.receipt;
    const terminal = lootTerminal(run, r);
    if (!terminal) return;
    run.terminal = terminal;
  }
  const r = run.terminal.dungeon_loot_receipt as Row;
  const sent = enqueueLifeEvent(ctx, { guid: run.body, generation: run.epoch }, run.soul,
    r.phase === "completed" ? "dungeon.loot.completed" : "dungeon.loot.failed", `loot:${run.lease}:terminal`, copy(run.terminal),
    r.observed_at_ms);
  if (sent && L.active.get(run.body) === run) L.active.delete(run.body);
}

async function poll(ctx: AdapterContext): Promise<void> {
  const L = lootState(ctx);
  const boot = hubBoot(ctx);
  if (L.pollPending || !lootEnabled() || !boot || !uuid(boot)) return;
  L.pollPending = true;
  let res: { status: number; json: any };
  try {
    res = await post(`/dungeon-loot/candidates?boot_id=${boot}`, null, 8000);
  } finally {
    L.pollPending = false;
  }
  const result = res.json;
  if (res.status !== 200 || !isObject(result) || result.boot_id !== boot || !lootEnabled() || !Array.isArray(result.candidates) ||
      result.candidates.length > 10) return;
  let issued = 0;
  for (const candidate of result.candidates) {
    if (issued >= 2) break;
    if (claimLoot(ctx, candidate)) issued += 1;
  }
}

/** L.drive(): one RegisterServerEvent(13) second. */
export async function driveLoot(ctx: AdapterContext): Promise<void> {
  const L = lootState(ctx);
  const now = osTime(ctx);
  let observed = 0;
  const bodies = [...L.tracked.keys()].sort((a, b) => a - b);
  const start = L.readCursor;
  for (let offset = 1; offset <= bodies.length; offset++) {
    const index = ((start + offset - 1) % bodies.length) + 1;
    const body = bodies[index - 1]!;
    const run = L.tracked.get(body)!;
    if (!lootEnabled() || run.defeat + 30000 <= now * 1000 || !(await resolve(ctx, run))) L.tracked.delete(body);
    else if (now >= run.nextRead && observed < 5) {
      run.nextRead = now + 2;
      observed += 1;
      L.readCursor = index;
      await observeTracked(ctx, run);
    }
    if (observed >= 5) break;
  }
  for (const [body, run] of [...L.active]) {
    const p = await resolve(ctx, run);
    if (!p) {
      L.active.delete(body);
      clearPending(ctx, run);
    } else {
      if ((!lootEnabled() || now * 1000 >= run.expires!) && run.submitted && !run.cancelled) {
        run.cancelled = true;
        run.handle?.cancel("stop");
      }
      await collect(ctx, run);
      if (L.active.get(body) === run && now * 1000 >= run.expires! + 30000) {
        L.active.delete(body);
        clearPending(ctx, run);
      }
    }
  }
  if (now >= L.nextPoll) {
    L.nextPoll = now + 2;
    await poll(ctx);
  }
}

export const dungeonLootController: Controller<"world.snapshot"> = {
  name: "dungeon-loot",
  feature: "dungeon_loot",
  kinds: ["world.snapshot"],
  handle(ctx) {
    const L = lootState(ctx);
    if (!lootEnabled() || !hubBoot(ctx) || !lootDriver.loop || L.looping) return;
    L.looping = true;
    ctx.background("dungeon-loot-drive", async (bg) => {
      try {
        while (lootDriver.loop && lootEnabled() && hubBoot(bg)) {
          if (!L.driving) {
            L.driving = true;
            try {
              await driveLoot(bg);
            } finally {
              L.driving = false;
            }
          }
          await bg.sleep(1000);
        }
      } finally {
        L.looping = false;
      }
    });
  },
};
