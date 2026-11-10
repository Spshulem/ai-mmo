// A human's /say near a soul creature: "buy|sell <item> for <N>[c|s|g]" opens a
// trade with the nearest soul within 20 yd; anything else is conversation with
// the nearest soul within 30 yd, which may also move or emote in response.

import { featureRoutes } from "../feature-routes.ts";
import type { ActionBody, CreatureRef, PlayerRef } from "../protocol.ts";
import { callRoute, type AdapterContext, type Controller } from "../runtime.ts";
import { creatureUnit, nearestSoul, playerUnit } from "../soul-creatures.ts";

const TALK_RANGE = 30;
const TRADE_RANGE = 20;
const TALK_COOLDOWN_MS = 5_000;

// 3.3.5 and Classic share these one-shot emote ids.
const ANIM: Record<string, number> = { bow: 4, point: 25, salute: 66, kneel: 68, dance: 10 };

export interface TradeRequest {
  direction: "buy_from_soul" | "sell_to_soul";
  item: string;
  copper: number;
}

export function parseTradeMessage(message: string): TradeRequest | null {
  const m = message.toLowerCase().match(/^\s*(buy|sell)\s+(.+?)\s+for\s+(\d+)([csg]?)\s*$/);
  if (!m) return null;
  const amount = Number(m[3]);
  const copper = m[4] === "g" ? amount * 10_000 : m[4] === "s" ? amount * 100 : amount;
  return {
    direction: m[1] === "buy" ? "buy_from_soul" : "sell_to_soul",
    item: m[2]!.slice(0, 120),
    copper,
  };
}

/** Engine actions for a soul action chosen by /npc/talk. */
export function soulActionToEngine(soul: number, action: string, player: number): ActionBody[] {
  const unit = creatureUnit(soul);
  switch (action) {
    case "follow":
      return [{ kind: "unit.move", unit, mode: "follow", target: playerUnit(player), dist: 3, angle: 0 }];
    case "stop":
    case "wait":
      return [{ kind: "unit.move", unit, mode: "idle" }];
    case "go_home":
      return [{ kind: "unit.move", unit, mode: "home" }];
    case "sit":
      return [{ kind: "unit.stand", unit, state: "sit" }, { kind: "unit.move", unit, mode: "idle" }];
    default:
      return ANIM[action] != null ? [{ kind: "unit.emote", unit, emote_id: ANIM[action]! }] : [];
  }
}

function onCooldown(ctx: AdapterContext, player: number, soul: number): boolean {
  const next = ctx.state("npc-chat-cooldown", () => new Map<string, number>());
  const key = `${player}:${soul}`;
  const now = ctx.now();
  if ((next.get(key) ?? 0) > now) return true;
  next.set(key, now + TALK_COOLDOWN_MS);
  return false;
}

function talk(ctx: AdapterContext, player: PlayerRef, soul: CreatureRef, message: string): void {
  if (onCooldown(ctx, player.guid, soul.guid)) return;
  ctx.background("npc-talk", async (bg) => {
    const res = await callRoute<{ say?: string; action?: string }>(featureRoutes.npcTalk, "/", {
      creature_guid: soul.guid,
      player_guid: player.guid,
      player_name: player.name,
      player_message: message,
    });
    const say = res.status >= 200 && res.status < 300 && res.json?.say ? res.json.say : "...";
    bg.emit({ kind: "unit.say", unit: creatureUnit(soul.guid), text: say });
    const action = res.json?.action;
    if (action && action !== "none") {
      for (const a of soulActionToEngine(soul.guid, action, player.guid)) bg.emit(a);
    }
  });
}

function trade(ctx: AdapterContext, player: PlayerRef, trade: TradeRequest): void {
  const soul = nearestSoul(ctx, player, TRADE_RANGE);
  if (!soul) {
    ctx.emit({ kind: "player.message", player: player.guid, text: "No one nearby to trade with." });
    return;
  }
  ctx.background("npc-trade", async (bg) => {
    const res = await callRoute<{ say?: string; applied?: boolean }>(featureRoutes.npcTrade, "/", {
      creature_guid: soul.guid,
      player_guid: player.guid,
      player_name: player.name,
      item_description: trade.item,
      gold_offered_copper: trade.copper,
      direction: trade.direction,
    });
    const ok = res.status >= 200 && res.status < 300;
    bg.emit({ kind: "unit.say", unit: creatureUnit(soul.guid), text: (ok && res.json?.say) || "..." });
    if (ok && res.json?.applied) {
      bg.emit({ kind: "player.message", player: player.guid, text: `[trade closed with ${soul.name || "soul"}]` });
    }
  });
}

export const npcChatController: Controller<"player.chat"> = {
  name: "npc-chat",
  feature: "npc_chat",
  kinds: ["player.chat"],
  handle(ctx, event) {
    if (event.channel !== "say" || event.player.is_bot) return;
    const tradeRequest = ctx.has("trade") ? parseTradeMessage(event.text) : null;
    if (tradeRequest) {
      trade(ctx, event.player, tradeRequest);
      return;
    }
    const soul = nearestSoul(ctx, event.player, TALK_RANGE);
    if (soul) talk(ctx, event.player, soul, event.text);
  },
};
