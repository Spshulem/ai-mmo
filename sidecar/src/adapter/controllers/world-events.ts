// Notable world events souls can gossip about: elite-or-better kills and every
// tenth level. Bots count: the living population is meant to read as players.

import { featureRoutes } from "../feature-routes.ts";
import { callRoute, type Controller } from "../runtime.ts";

export function milestoneLevel(level: number): boolean {
  return level > 0 && level % 10 === 0;
}

export const worldEventsController: Controller<"player.kill_creature" | "player.level"> = {
  name: "world-events",
  feature: "world_events",
  kinds: ["player.kill_creature", "player.level"],
  async handle(_ctx, event) {
    let body: Record<string, unknown> | null = null;
    if (event.kind === "player.kill_creature" && event.rank > 0) {
      body = {
        kind: "elite_kill",
        description: `slew ${event.creature.name || "a foe"} (level ${event.player.level})`,
        actor_player_guid: event.player.guid,
        actor_player_name: event.player.name,
      };
    } else if (event.kind === "player.level" && milestoneLevel(event.player.level)) {
      body = {
        kind: "milestone",
        description: `reached level ${event.player.level}`,
        actor_player_guid: event.player.guid,
        actor_player_name: event.player.name,
      };
    }
    if (body) await callRoute(featureRoutes.worldEvent, "/", body);
  },
};
