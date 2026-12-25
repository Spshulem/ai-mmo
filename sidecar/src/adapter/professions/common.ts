// Shared glue of the F13/F14 controllers: the 3.3.5 Lua natives these scripts used
// (AI_MMO.native_sessions, chat_runtime.capture/resolve, cached_playerbot_soul,
// sidecar_post_async with its 4 s acknowledgement deadline, os.execute mkdir
// markers) expressed on protocol v2 and the in-process feature routes.

import { randomUUID } from "node:crypto";
import { knownSoulForBot } from "../bot-souls.ts";
import { nativeSessionConfirmed, nativeSessionStatus, nativeSessionsReady, sessionCohort } from "../controllers/native-sessions.ts";
import { featureRoutes } from "../feature-routes.ts";
import { jsonEqual, onceMarkers } from "../material-trade.ts";
import { callRoute, type AdapterContext } from "../runtime.ts";
import { AdapterActionError, currentBoot, observe, sessionOf } from "../v2.ts";
import { worldView } from "../world-state.ts";

/** chat_runtime.MAX_PLAYERS and SCAN_WINDOW (01_chat_runtime.lua). */
export const MAX_PLAYERS = 3200;
export const SCAN_WINDOW = 1200;
/** sidecar_post_async acknowledgement deadline the profession callers used. */
export const ACK_MS = 4000;

export const integer = (v: unknown, min: number, max: number): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
export const UUID = /^[0-9a-f-]{36}$/;
export const validId = (v: unknown): v is string => typeof v === "string" && UUID.test(v);
export const uuid = (): string => randomUUID();
export type Json = Record<string, any>;

/** An env integer in [min, max] (the trials' integer(key, min, max)); undefined otherwise. */
export function envInt(env: Record<string, string | undefined>, key: string, min: number, max: number): number | undefined {
  const raw = env[key];
  if (raw === undefined || raw.trim() === "") return undefined;
  const n = Number(raw);
  return Number.isInteger(n) && n >= min && n <= max ? n : undefined;
}

/** A captured body (chat_runtime.capture + the identity every caller re-checks). */
export interface Body {
  guid: number;
  generation: number;
  soul: number;
  boot: string;
}

/** AI_MMO.native_sessions: ready (boot registered), enrolled(soul), confirmed(body). */
export const sessions = {
  boot: (ctx: AdapterContext): string | null => {
    const boot = nativeSessionsReady(ctx);
    return boot && boot === currentBoot(ctx) ? boot : null;
  },
  enrolled: (soul: number): boolean => sessionCohort.souls().includes(soul),
  confirmed: (ctx: AdapterContext, guid: number): boolean => nativeSessionConfirmed(ctx, guid),
  status: (ctx: AdapterContext) => nativeSessionStatus(ctx),
};

/** AI_MMO.cached_playerbot_soul: the resolver's cached answer for an online bot body. */
export function soulOf(ctx: AdapterContext, guid: number): number | null {
  const s = sessionOf(ctx, guid);
  if (!s || !s.online || !s.player.is_bot) return null;
  return knownSoulForBot(ctx, guid);
}

/** Capture a confirmed, enrolled soul body (the precondition of every 3.3.5 profession caller). */
export function capture(ctx: AdapterContext, guid: number): Body | null {
  const boot = sessions.boot(ctx);
  const s = sessionOf(ctx, guid);
  const soul = soulOf(ctx, guid);
  if (!boot || !s || !soul || !sessions.enrolled(soul) || !sessions.confirmed(ctx, guid)) return null;
  return { guid, generation: s.generation, soul, boot };
}

/** current(): the same boot, login generation, confirmed bot session and soul as when captured. */
export function current(ctx: AdapterContext, body: Body): boolean {
  const s = sessionOf(ctx, body.guid);
  return sessions.boot(ctx) === body.boot && !!s && s.online && s.player.is_bot && s.generation === body.generation &&
    sessions.confirmed(ctx, body.guid) && soulOf(ctx, body.guid) === body.soul;
}

/** GetPlayersInWorld(): the bot bodies of the latest world.snapshot, in its order, at most MAX_PLAYERS. */
export function botsInWorld(ctx: AdapterContext): number[] {
  return worldView(ctx).current.bots.slice(0, MAX_PLAYERS).map((b) => b.guid);
}

/** soul.observe that answers null instead of throwing. */
export async function read(ctx: AdapterContext, body: { guid: number; generation: number }, kind: string,
  params?: Record<string, unknown>): Promise<Json | null> {
  try {
    const data = await observe(ctx, body.guid, body.generation, [kind], params);
    return (data[kind] as Json | undefined) ?? null;
  } catch (err) {
    if (!(err instanceof AdapterActionError)) console.error(`[adapter] professions observe ${kind} failed:`, err);
    return null;
  }
}

/** Run `work` with a real-time deadline; `null` when it did not answer in time (a lost acknowledgement). */
export async function within<T>(ms: number, work: Promise<T>): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), ms); });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** sidecar_post_async to /living-world/<path> in process: {status, json}; status 0 for a transport failure or timeout. */
export async function post(path: string, body: unknown, ms = ACK_MS): Promise<{ status: number; json: Json | null }> {
  try {
    const res = await within(ms, callRoute<Json>(featureRoutes.livingWorld, path, body));
    return res ?? { status: 0, json: null };
  } catch {
    return { status: 0, json: null };
  }
}

/** sidecar_request_async('GET', /living-world/<path>). */
export async function get(path: string, ms = ACK_MS): Promise<{ status: number; json: Json | null }> {
  return post(path, null, ms);
}

/**
 * The trials' one-shot private markers (`mkdir -m 700 .../ai-mmo-<kind>-<trial>.once`), claimed before dispatch so a
 * restart or an uncertain result never rearms the attempt: the material-trade family's onceMarkers
 * (AI_MMO_SIDECAR_ONCE_DIR, the sidecar's persistent volume).
 */
export const markers = onceMarkers;

/** The dispatch acknowledgement echoes every intent field (20/22_*.lua compare each number and string). */
export function echoes(response: Json | null, intent: Json): boolean {
  if (!response || response.command_authorized !== true || response.duplicate !== false) return false;
  const echoed = (response.intent && typeof response.intent === "object" ? response.intent : response) as Json;
  for (const [k, v] of Object.entries(intent)) {
    if ((typeof v === "number" || typeof v === "string") && echoed[k] !== v) return false;
  }
  return true;
}

/** AI_MMO.production_equal (shared with material trade). */
export const equal = jsonEqual;
