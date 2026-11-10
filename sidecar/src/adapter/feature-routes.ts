// The feature routes controllers call in-process. Tests swap entries for stubs
// so controller behavior can be checked without the database or a model.

import type { Hono } from "hono";
import { economyRoute } from "../routes/economy.ts";
import { npcTalkRoute } from "../routes/npc-talk.ts";
import { npcTradeRoute } from "../routes/npc-trade.ts";
import { playerbotRoute } from "../routes/playerbot.ts";
import { createAuthorityRoute } from "../soul-runtime/authority-route.ts";
import { populationRoute } from "../routes/population.ts";
import { soulDecideRoute } from "../routes/soul-decide.ts";
import { soulEmotesRoute } from "../routes/soul-emotes.ts";
import { soulInteractionRoute } from "../routes/soul-interaction.ts";
import { soulObserveRoute } from "../routes/soul-observe.ts";
import { soulProgramRoute } from "../routes/soul-program.ts";
import { worldEventRoute } from "../routes/world-event.ts";

export const featureRoutes: Record<
  | "economy"
  | "npcTalk"
  | "npcTrade"
  | "playerbot"
  | "population"
  | "soulAuthority"
  | "soulDecide"
  | "soulEmotes"
  | "soulInteraction"
  | "soulObserve"
  | "soulProgram"
  | "worldEvent",
  Hono
> = {
  economy: economyRoute,
  npcTalk: npcTalkRoute,
  npcTrade: npcTradeRoute,
  playerbot: playerbotRoute,
  population: populationRoute,
  // /decide, /claim, /receipt, /delivery (same routes 3.3.5 posts to /soul/authority).
  soulAuthority: createAuthorityRoute(),
  soulDecide: soulDecideRoute,
  soulEmotes: soulEmotesRoute,
  soulInteraction: soulInteractionRoute,
  soulObserve: soulObserveRoute,
  soulProgram: soulProgramRoute,
  worldEvent: worldEventRoute,
};
