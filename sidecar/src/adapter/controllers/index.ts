// The controller set, in dispatch order. snapshot must stay first so controllers
// reacting to the same world.snapshot read the fresh view.

import { AdapterRuntime } from "../runtime.ts";
import { chatterController } from "./chatter.ts";
import { configController } from "./config.ts";
import { decideController } from "./decide.ts";
import { jobsController } from "./jobs.ts";
import { npcChatController } from "./npc-chat.ts";
import { observeController } from "./observe.ts";
import { presenceController } from "./presence.ts";
import { snapshotController } from "./snapshot.ts";
import { worldEventsController } from "./world-events.ts";

export function createAdapterRuntime(clock?: () => number, random?: () => number): AdapterRuntime {
  return new AdapterRuntime(clock, random)
    .register(snapshotController)
    .register(configController)
    .register(presenceController)
    .register(worldEventsController)
    .register(observeController)
    .register(npcChatController)
    .register(chatterController)
    .register(decideController)
    .register(jobsController);
}
