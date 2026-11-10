// Souls near a human remember what that human did, and visibly react. Zero model
// calls: one memory write per nearby soul plus an emote per nearby soul creature.
// Only humans are observed; the bot population would flood soul memory.

import { featureRoutes } from "../feature-routes.ts";
import type { AdapterEvent, CreatureRef } from "../protocol.ts";
import { callRoute, type AdapterContext, type Controller } from "../runtime.ts";
import { within, worldView } from "../world-state.ts";

export const OBSERVE_COOLDOWN_MS = 10_000;
const REACT_RANGE = 40;

export const EMOTE = {
  laugh: 11,
  point: 25,
  flee: 13,
} as const;

type ObserveKind = "combat" | "group" | "level" | "death" | "quest" | "first_login";

interface Observation {
  kind: ObserveKind;
  text: string;
  emote?: number;
}

function describeCreature(c: CreatureRef | undefined): string {
  if (!c) return "an unseen foe";
  const name = c.name || "a foe";
  return c.level > 0 ? `${name} (level ${c.level})` : name;
}

export function observationFor(event: AdapterEvent): Observation | null {
  switch (event.kind) {
    case "player.kill_creature":
      return { kind: "combat", text: `killed ${describeCreature(event.creature)} in combat nearby`, emote: EMOTE.laugh };
    case "player.enter_combat":
      return { kind: "combat", text: `entered combat with ${describeCreature(event.enemy)}`, emote: EMOTE.point };
    case "player.level":
      return { kind: "level", text: `rose to level ${event.player.level}`, emote: EMOTE.point };
    case "player.killed_by_creature":
      return { kind: "death", text: `fell in battle to ${describeCreature(event.creature)}`, emote: EMOTE.flee };
    case "player.killed_by_player":
      return { kind: "death", text: `fell in battle to ${event.killer.name || "another player"}`, emote: EMOTE.flee };
    case "player.first_login":
      return { kind: "first_login", text: "is new to these lands; their first day in the world", emote: EMOTE.point };
    case "player.quest_complete":
      return { kind: "quest", text: `finished quest #${event.quest_id}`, emote: EMOTE.laugh };
    case "player.quest_accept":
      return { kind: "quest", text: `accepted quest #${event.quest_id}`, emote: EMOTE.point };
    case "player.group_invite":
      return { kind: "group", text: `invited ${event.member_name || "someone"} to a group`, emote: EMOTE.point };
    case "player.chat":
      return event.channel === "party" ? { kind: "group", text: "spoke while adventuring with a group" } : null;
    default:
      return null;
  }
}

function throttled(ctx: AdapterContext, key: string): boolean {
  const next = ctx.state("observe-cooldown", () => new Map<string, number>());
  const now = ctx.now();
  if ((next.get(key) ?? 0) > now) return true;
  next.set(key, now + OBSERVE_COOLDOWN_MS);
  return false;
}

const OBSERVED_KINDS = [
  "player.kill_creature",
  "player.enter_combat",
  "player.level",
  "player.killed_by_creature",
  "player.killed_by_player",
  "player.first_login",
  "player.quest_complete",
  "player.quest_accept",
  "player.group_invite",
  "player.chat",
] as const;

export const observeController: Controller<(typeof OBSERVED_KINDS)[number]> = {
  name: "observe",
  feature: "observe",
  kinds: OBSERVED_KINDS,
  async handle(ctx, event) {
    const player = event.player;
    if (player.is_bot) return;
    const obs = observationFor(event);
    if (!obs || throttled(ctx, `${player.guid}:${obs.kind}`)) return;

    if (obs.emote != null) {
      for (const soul of within(player, worldView(ctx).current.creatures, REACT_RANGE)) {
        ctx.emit({ kind: "unit.emote", unit: { type: "creature", guid: soul.guid }, emote_id: obs.emote });
      }
    }
    await callRoute(featureRoutes.soulObserve, "/", {
      player_guid: player.guid,
      player_name: player.name,
      map: player.map,
      x: player.x,
      y: player.y,
      event_kind: obs.kind,
      observation: obs.text.slice(0, 200),
    });
  },
};
