// The feature routes controllers call in-process. Tests swap entries for stubs
// so controller behavior can be checked without the database or a model.

import type { Hono } from "hono";
import { npcTalkRoute } from "../routes/npc-talk.ts";
import { npcTradeRoute } from "../routes/npc-trade.ts";
import { soulDecideRoute } from "../routes/soul-decide.ts";
import { soulEmotesRoute } from "../routes/soul-emotes.ts";
import { soulInteractionRoute } from "../routes/soul-interaction.ts";
import { soulObserveRoute } from "../routes/soul-observe.ts";
import { worldEventRoute } from "../routes/world-event.ts";

export const featureRoutes: Record<
  "npcTalk" | "npcTrade" | "soulDecide" | "soulEmotes" | "soulInteraction" | "soulObserve" | "worldEvent",
  Hono
> = {
  npcTalk: npcTalkRoute,
  npcTrade: npcTradeRoute,
  soulDecide: soulDecideRoute,
  soulEmotes: soulEmotesRoute,
  soulInteraction: soulInteractionRoute,
  soulObserve: soulObserveRoute,
  worldEvent: worldEventRoute,
};
