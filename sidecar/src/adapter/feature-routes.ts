// The feature routes controllers call in-process. Tests swap entries for stubs
// so controller behavior can be checked without the database or a model.

import type { Hono } from "hono";
import { economyRoute } from "../routes/economy.ts";
import { npcTalkRoute } from "../routes/npc-talk.ts";
import { npcTradeRoute } from "../routes/npc-trade.ts";
import { playerbotRoute } from "../routes/playerbot.ts";
import { populationRoute } from "../routes/population.ts";
import { soulDecideRoute } from "../routes/soul-decide.ts";
import { soulEmotesRoute } from "../routes/soul-emotes.ts";
import { soulInteractionRoute } from "../routes/soul-interaction.ts";
import { soulObserveRoute } from "../routes/soul-observe.ts";
import { soulProgramRoute } from "../routes/soul-program.ts";
import { worldEventRoute } from "../routes/world-event.ts";
import { createAuthorityRoute } from "../soul-runtime/authority-route.ts";

export const featureRoutes: Record<
  | "economy"
  | "npcTalk"
  | "npcTrade"
  | "playerbot"
  | "population"
  | "soulDecide"
  | "soulEmotes"
  | "soulInteraction"
  | "soulObserve"
  | "soulAuthority"
  | "soulProgram"
  | "worldEvent",
  Hono
> = {
  economy: economyRoute,
  npcTalk: npcTalkRoute,
  npcTrade: npcTradeRoute,
  playerbot: playerbotRoute,
  population: populationRoute,
  soulDecide: soulDecideRoute,
  soulEmotes: soulEmotesRoute,
  soulInteraction: soulInteractionRoute,
  soulObserve: soulObserveRoute,
  soulAuthority: createAuthorityRoute(),
  soulProgram: soulProgramRoute,
  worldEvent: worldEventRoute,
};
