// F14 reagent travel on protocol v2: the one-trip walk 23_purchase_trial.lua
// started with the self-whisper `go reagent <spell> <item>`
// (mod-playerbots-reagent-self-command / -travel / -vendor-source / -expiry /
// -activity / -priority / -approach). On Forever it is the `reagent_travel`
// lease: the engine selects the nearest non-hostile vendor on the body's map that
// sells the recipe input, holds the body (soul lease classes lease+motor) and
// walks it to interaction range, for at most five minutes or until the input is
// owned. Purchase stays the purchase flow's (buy_reagent), as on 3.3.5.

import type { AdapterContext } from "../runtime.ts";
import { fenceFor, lease, type LeaseHandle } from "../v2.ts";
import type { Body } from "./common.ts";

/** AiMmoReagentTravel: 300 s trip, plus the engine's expiry grace. */
export const REAGENT_TRIP_MS = 300_000;

export interface ReagentTrip {
  handle: LeaseHandle;
  spell: number;
  item: number;
}

/**
 * Start the trip (the dispatch only: like the whisper, starting is not arrival or a purchase). Null when the body has
 * no fenceable session.
 */
export function startReagentTravel(ctx: AdapterContext, body: Body, spell: number, item: number): ReagentTrip | null {
  const fence = fenceFor(ctx, body.guid, { ttl_ms: REAGENT_TRIP_MS + 10_000 });
  if (!fence || fence.boot_id !== body.boot || fence.generation !== body.generation) return null;
  const handle = lease(ctx, { adapter: "reagent_travel", fence, params: { spell_id: spell, item_id: item } });
  return { handle, spell, item };
}
