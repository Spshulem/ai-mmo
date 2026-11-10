// Party commands are dispatched and watched by the engine (it needs live group
// state); the observed outcome lands here and is recorded against the soul.

import { featureRoutes } from "../feature-routes.ts";
import { callRoute, type Controller } from "../runtime.ts";

export const groupOutcomeController: Controller<"group.outcome"> = {
  name: "group-outcome",
  feature: "group",
  kinds: ["group.outcome"],
  async handle(_ctx, event) {
    await callRoute(featureRoutes.playerbot, "/group-event", {
      character_guid: event.bot.guid,
      outcome: event.outcome,
      completion: event.completion,
      command: event.command,
      member_count: event.member_count,
      in_lfg: event.in_lfg,
      in_dungeon: event.in_dungeon,
      correlation_id: event.correlation_id,
    });
  },
};
