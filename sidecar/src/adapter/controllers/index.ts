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
import { worldEventsController } from "./world-events.ts";
import { v2Controller } from "../v2.ts";
import { setSnapshotRuntime } from "../native-snapshots.ts";

export function createAdapterRuntime(options: RuntimeOptions = {}): AdapterRuntime {
  const runtime = new AdapterRuntime(options);
  setSnapshotRuntime(runtime);
  return runtime
    .register(snapshotController)
    .register(v2Controller)
    .register(configController)
    .register(presenceController)
    .register(worldEventsController)
    .register(observeController)
    .register(npcChatController)
    .register(chatterController)
    .register(decideController)
    .register(jobsController)
    .register(botChatController)
    .register(groupOutcomeController)
    .register(socialController)
    .register(publicChatController)
    .register(populationController)
    .register(programController)
    .register(economyController)
    .register(coordinationController)
    .register(nativeTimeController)
    .register(activityAuditController);
}
