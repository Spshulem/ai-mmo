// The controller set, in dispatch order. snapshot must stay first so controllers
// reacting to the same world.snapshot read the fresh view.

import { AdapterRuntime } from "../runtime.ts";
import { configController } from "./config.ts";
import { observeController } from "./observe.ts";
import { presenceController } from "./presence.ts";
import { snapshotController } from "./snapshot.ts";
import { worldEventsController } from "./world-events.ts";

export function createAdapterRuntime(clock?: () => number): AdapterRuntime {
  return new AdapterRuntime(clock)
    .register(snapshotController)
    .register(configController)
    .register(presenceController)
    .register(worldEventsController)
    .register(observeController);
}
