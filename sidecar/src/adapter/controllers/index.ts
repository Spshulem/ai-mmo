// The controller set, in dispatch order. snapshot must stay first so controllers
// reacting to the same world.snapshot read the fresh view.

import { AdapterRuntime, type RuntimeOptions } from "../runtime.ts";
import { activityAuditController } from "./activity-audit.ts";
import { botChatController } from "./bot-chat.ts";
import { chatterController } from "./chatter.ts";
import { configController } from "./config.ts";
import { coordinationController } from "./coordination.ts";
import { decideController } from "./decide.ts";
import { economyController } from "./economy.ts";
import { groupOutcomeController } from "./group-outcome.ts";
import { jobsController } from "./jobs.ts";
import { nativeTimeController } from "./native-time.ts";
import { npcChatController } from "./npc-chat.ts";
import { observeController } from "./observe.ts";
import { populationController } from "./population.ts";
import { presenceController } from "./presence.ts";
import { programController } from "./program.ts";
import { publicChatController } from "./public-chat.ts";
import { snapshotController } from "./snapshot.ts";
import { socialController } from "./social.ts";
import { socialCalloutController } from "./social-callout.ts";
import { soulDuelController } from "./soul-duel.ts";
import { worldEventsController } from "./world-events.ts";
import { v2Controller } from "../v2.ts";
import { chatRuntimeController } from "../chat-runtime.ts";
import { nativeSessionsController } from "./native-sessions.ts";
import { soulProgressController } from "../soul-progress.ts";
import { continuousLifeController } from "../continuous-life.ts";
// The life hub's families register their adapters on import.
import "../recovery.ts";
import "../party-departure.ts";
import "../gathering.ts";
import "../quest-execution.ts";
import { setSnapshotRuntime } from "../native-snapshots.ts";
import { materialTradeController } from "../material-trade.ts";
import { interruptsController } from "./interrupts.ts";
import { zoneAssistController } from "./zone-assist.ts";
import { questTrialsController } from "../quest-trials.ts";
import { continuousDuelController } from "../continuous-duel.ts";
import { professionsController } from "./professions.ts";
import { meetingsController } from "../meetings/index.ts";
import { warsongController } from "./warsong.ts";
import { ownedAuctionController } from "../owned-auction.ts";
import { dungeonPreparationController } from "../dungeon-preparation.ts";
import { dungeonEncounterController } from "../dungeon-encounter.ts";
import { dungeonLootController } from "../dungeon-loot.ts";
import { livingWorldV3Controller } from "./living-world-v3.ts";
import { livingWorldChatController } from "./living-world-chat.ts";

export function createAdapterRuntime(options: RuntimeOptions = {}): AdapterRuntime {
  const runtime = new AdapterRuntime(options);
  setSnapshotRuntime(runtime);
  return runtime
    .register(snapshotController)
    .register(v2Controller)
    .register(chatRuntimeController)
    .register(configController)
    .register(nativeSessionsController)
    .register(presenceController)
    .register(worldEventsController)
    .register(observeController)
    .register(npcChatController)
    .register(chatterController)
    .register(decideController)
    .register(jobsController)
    .register(botChatController)
    .register(soulDuelController)
    .register(groupOutcomeController)
    .register(socialController)
    .register(publicChatController)
    .register(socialCalloutController)
    .register(populationController)
    .register(soulProgressController)
    .register(programController)
    .register(continuousLifeController)
    .register(economyController)
    .register(coordinationController)
    .register(nativeTimeController)
    .register(activityAuditController)
    .register(materialTradeController)
    .register(interruptsController)
    .register(zoneAssistController)
    .register(questTrialsController)
    .register(continuousDuelController)
    .register(professionsController)
    .register(meetingsController)
    .register(warsongController)
    .register(ownedAuctionController)
    .register(dungeonPreparationController)
    .register(dungeonEncounterController)
    .register(dungeonLootController)
    .register(livingWorldV3Controller)
    .register(livingWorldChatController);
}
