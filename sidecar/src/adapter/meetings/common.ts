// Shared glue of the F16 meetings / rendezvous / dynamic delivery controllers: the 3.3.5 Lua natives these scripts
// used (AI_MMO.native_sessions, chat_runtime.capture/resolve, cached_playerbot_soul, sidecar_post_async with its 4 s
// CreateLuaEvent deadline, os.execute mkdir markers, io.open of the trial manifest) expressed on protocol v2 and the
// in-process /living-world routes.

import { randomUUID } from "node:crypto";
import { soulForBot } from "../bot-souls.ts";
import { nativeSessionConfirmed, nativeSessionsReady, sessionCohort } from "../controllers/native-sessions.ts";
import { featureRoutes } from "../feature-routes.ts";
import { jsonEqual, onceMarkers } from "../material-trade.ts";
import { callRoute, type AdapterContext } from "../runtime.ts";
import { AdapterActionError, currentBoot, observe, sessionOf } from "../v2.ts";
import { worldView } from "../world-state.ts";

export const MAX_U32 = 4294967295;
export const MAX_SAFE = 9007199254740991;
/** chat_runtime.MAX_PLAYERS (01_chat_runtime.lua). */
export const MAX_PLAYERS = 3200;
/** Every sidecar_post_async caller of this family armed a 4 s CreateLuaEvent deadline. */
export const ACK_MS = 4000;

export type Json = Record<string, any>;

/** The Lua `%x` uuid pattern (either case). */
const UUID_PATTERN = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
export const uuidLike = (v: unknown): v is string => typeof v === "string" && UUID_PATTERN.test(v);
/** `#v==36 and not v:find('[^0-9a-f%-]')`. */
export const lowerId = (v: unknown): v is string => typeof v === "string" && v.length === 36 && !/[^0-9a-f-]/.test(v);
export const int = (v: unknown, lo: number, hi: number): v is number => typeof v === "number" && Number.isInteger(v) && v >= lo && v <= hi;
export const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
export const record = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
export const uuid = (): string => randomUUID();
export const equal = jsonEqual;
export const markers = onceMarkers;

/** os.time(): whole seconds. */
export const seconds = (ctx: AdapterContext): number => Math.floor(ctx.now() / 1000);
/** os.time()*1000: the whole-second millisecond clock the Lua freshness checks used. */
export const osMs = (ctx: AdapterContext): number => seconds(ctx) * 1000;

/**
 * The family's bounded copy of a decoded response (`copy(v, depth)`): only strings, numbers, booleans, objects and
 * arrays, at most 40 entries per table, depth < 8, no cycles. Throws on anything else.
 */
export function copy<T = any>(v: unknown, depth = 0, seen: Set<object> = new Set()): T {
  if (typeof v !== "object" || v === null) {
    if (typeof v !== "string" && typeof v !== "number" && typeof v !== "boolean") throw new Error("copy");
    return v as T;
  }
  if (depth >= 8 || seen.has(v)) throw new Error("copy");
  seen.add(v);
  const entries = Array.isArray(v) ? v.map((x, i) => [i, x] as const) : Object.entries(v);
  if (entries.length > 40) throw new Error("copy");
  const out: any = Array.isArray(v) ? [] : {};
  for (const [k, value] of entries) out[k] = copy(value, depth + 1, seen);
  seen.delete(v);
  return out as T;
}

// ---------- seams --------------------------------------------------------------------------

/** Real-time deadlines (CreateLuaEvent one-shots). Tests replace `after`. */
export const meetingTimers: { after(ms: number, fn: () => void): () => void } = {
  after(ms, fn) {
    const t = setTimeout(fn, ms);
    (t as { unref?: () => void }).unref?.();
    return () => clearTimeout(t);
  },
};

/**
 * sidecar_post_async / sidecar_request_async to /living-world in process: {status, json}; status 0 for a transport
 * failure or a missing answer within ACK_MS. `body === null` is a GET.
 */
export const transport: { call(path: string, body: unknown): Promise<{ status: number; json: Json | null }> } = {
  async call(path, body) {
    let cancel = () => {};
    const late = new Promise<{ status: number; json: null }>((resolve) => {
      cancel = meetingTimers.after(ACK_MS, () => resolve({ status: 0, json: null }));
    });
    try {
      return await Promise.race([
        callRoute<Json>(featureRoutes.livingWorld, path, body).then((r) => ({ status: r.status, json: record(r.json) ? r.json : null }),
          () => ({ status: 0, json: null })),
        late,
      ]);
    } finally {
      cancel();
    }
  },
};

export const post = (path: string, body: unknown) => transport.call(path, body);
export const get = (path: string) => transport.call(path, null);

// ---------- AI_MMO.native_sessions / chat_runtime ---------------------------------------------

export const sessions = {
  /** N.ready and N.boot_id. */
  boot(ctx: AdapterContext): string | null {
    const boot = nativeSessionsReady(ctx);
    return boot && boot === currentBoot(ctx) ? boot : null;
  },
  enrolled: (soul: unknown): boolean => typeof soul === "number" && sessionCohort.souls().includes(soul),
  confirmed: (ctx: AdapterContext, guid: number): boolean => nativeSessionConfirmed(ctx, guid),
  /** N.generation(p). */
  generation(ctx: AdapterContext, guid: number): number | null {
    const s = sessionOf(ctx, guid);
    return s && s.online ? s.generation : null;
  },
};

/** AI_MMO.cached_playerbot_soul(p) for an online bot body (null for a human or an unmapped body). */
export async function soulOf(ctx: AdapterContext, guid: number): Promise<number | null> {
  const s = sessionOf(ctx, guid);
  if (!s || !s.online || !s.player.is_bot) return null;
  try {
    return await soulForBot(ctx, guid);
  } catch {
    return null;
  }
}

/** C.actor_kind(p) == 'playerbot': an online bot session. */
export function playerbot(ctx: AdapterContext, guid: number): boolean {
  const s = sessionOf(ctx, guid);
  return !!s && s.online && s.player.is_bot;
}

export interface Actor {
  soul_id: number;
  character_guid: number;
  generation: number;
}

/** identity(p): a confirmed, enrolled playerbot soul body (30_rendezvous_offers.lua / 30_rendezvous_results.lua). */
export async function identity(ctx: AdapterContext, guid: number): Promise<Actor | null> {
  if (!sessions.confirmed(ctx, guid) || !playerbot(ctx, guid)) return null;
  const soul = await soulOf(ctx, guid);
  const generation = sessions.generation(ctx, guid);
  if (!int(soul, 1, MAX_U32) || !sessions.enrolled(soul) || !int(guid, 1, MAX_U32) || !int(generation, 0, MAX_SAFE)) return null;
  return { soul_id: soul, character_guid: guid, generation };
}

/** A captured body reference (chat_runtime.capture): its guid and login generation. */
export interface Ref {
  guid: number;
  generation: number;
}

export function capture(ctx: AdapterContext, guid: number): Ref | null {
  const s = sessionOf(ctx, guid);
  return s && s.online ? { guid, generation: s.generation } : null;
}

/** chat_runtime.resolve(ref): the same login still online, else null. */
export function resolve(ctx: AdapterContext, ref: Ref | null | undefined): number | null {
  if (!ref) return null;
  const s = sessionOf(ctx, ref.guid);
  return s && s.online && s.generation === ref.generation ? ref.guid : null;
}

/**
 * `N.confirmed(p) and C.actor_kind(p)=='playerbot' and N.enrolled(actor.soul_id) and p:GetGUIDLow()==actor.character_guid
 * and N.generation(p)==actor.generation and AI_MMO.cached_playerbot_soul(p)==actor.soul_id` (enrolled optional).
 */
export async function matches(ctx: AdapterContext, guid: number, actor: Actor, opts: { enrolled?: boolean; kind?: boolean } = {}): Promise<boolean> {
  if (!record(actor) || guid !== actor.character_guid || !sessions.confirmed(ctx, guid)) return false;
  if (opts.kind !== false && !playerbot(ctx, guid)) return false;
  if (opts.enrolled !== false && !sessions.enrolled(actor.soul_id)) return false;
  return sessions.generation(ctx, guid) === actor.generation && (await soulOf(ctx, guid)) === actor.soul_id;
}

/** GetPlayerByGUID, else a bounded GetPlayersInWorld scan: the online body of a guid. */
export function online(ctx: AdapterContext, guid: unknown): number | null {
  if (!int(guid, 1, MAX_SAFE)) return null;
  const s = sessionOf(ctx, guid);
  if (s && s.online) return guid;
  const bots = worldView(ctx).current.bots;
  for (let i = 0; i < Math.min(bots.length, MAX_PLAYERS); i++) if (bots[i]!.guid === guid) return guid;
  return null;
}

/** GetPlayersInWorld(): the bodies of the latest world.snapshot, in its order, at most MAX_PLAYERS. */
export function playersInWorld(ctx: AdapterContext): number[] {
  const v = worldView(ctx).current;
  return [...v.bots.map((b) => b.guid), ...v.humans.map((h) => h.guid)].slice(0, MAX_PLAYERS);
}

/** soul.observe of one reader on a body's current login; null when it fails (a missing native answer). */
export async function read(ctx: AdapterContext, guid: number, kind: string, params?: Json): Promise<Json | null> {
  const generation = sessions.generation(ctx, guid);
  if (generation === null) return null;
  try {
    const data = await observe(ctx, guid, generation, [kind], params);
    return record(data[kind]) ? (data[kind] as Json) : null;
  } catch (err) {
    if (!(err instanceof AdapterActionError)) console.error(`[adapter] meetings observe ${kind} failed:`, err);
    return null;
  }
}

/** The enabled gates every dynamic stage checks. */
export const env = {
  evidence: () => process.env.LIVING_WORLD_NATIVE_EVIDENCE_ENABLED === "1",
  dynamic: () => process.env.AI_MMO_DYNAMIC_MEETINGS_ENABLED === "1" && process.env.LIVING_WORLD_NATIVE_EVIDENCE_ENABLED === "1",
  dynamicFlag: () => process.env.AI_MMO_DYNAMIC_MEETINGS_ENABLED === "1",
  trial: () => process.env.AI_MMO_RENDEZVOUS_TRIAL_ID,
};

export function log(line: string): void {
  console.log(`[ai-mmo] ${line}`);
}
