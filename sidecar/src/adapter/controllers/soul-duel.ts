// Native duel receipts for chat-initiated duels (05_soul_duel.lua events 9-11).
// Part of bot chat: only a core that hands `bot_chat` to the sidecar starts
// these duels, so only such a core's duel.event can advance one.

import type { Controller } from "../runtime.ts";
import { onDuelEvent } from "../soul-duel.ts";

export const soulDuelController: Controller<"duel.event"> = {
  name: "soul-duel",
  feature: "bot_chat",
  kinds: ["duel.event"],
  handle(ctx, event) {
    onDuelEvent(ctx, event);
  },
};
