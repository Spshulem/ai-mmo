// Which bot characters carry a soul. Mirrors the engines' old lookup caches:
// mapped bots are remembered for 15 min, unmapped for 2 min, and concurrent
// lookups for one bot share a single query.

import { featureRoutes } from "./feature-routes.ts";
import { callRoute, type AdapterContext } from "./runtime.ts";

const MAPPED_TTL_MS = 15 * 60_000;
const UNMAPPED_TTL_MS = 2 * 60_000;

interface Entry {
  soulId: number | null;
  expires: number;
  pending?: Promise<number | null>;
}

function cache(ctx: AdapterContext): Map<number, Entry> {
  return ctx.state("bot-souls", () => new Map<number, Entry>());
}

/** Soul id for a bot character, or null when it has no soul. */
export async function soulForBot(ctx: AdapterContext, characterGuid: number): Promise<number | null> {
  const entries = cache(ctx);
  const hit = entries.get(characterGuid);
  if (hit?.pending) return hit.pending;
  if (hit && hit.expires > ctx.now()) return hit.soulId;

  const pending = callRoute<{ soul_id?: number | null }>(featureRoutes.playerbot, "/lookup", {
    character_guid: characterGuid,
  }).then((res) => {
    const soulId = res.status === 200 && typeof res.json?.soul_id === "number" ? res.json.soul_id : null;
    entries.set(characterGuid, { soulId, expires: ctx.now() + (soulId ? MAPPED_TTL_MS : UNMAPPED_TTL_MS) });
    return soulId;
  }).catch((err) => {
    entries.delete(characterGuid);
    throw err;
  });
  entries.set(characterGuid, { soulId: null, expires: 0, pending });
  return pending;
}

/** Cached answer only; never queries. */
export function knownSoulForBot(ctx: AdapterContext, characterGuid: number): number | null {
  const hit = cache(ctx).get(characterGuid);
  return hit && !hit.pending && hit.expires > ctx.now() ? hit.soulId : null;
}
