// Party control for soul bots (port of lua/scripts/playerbot_group.lua, sidecar
// side). The sidecar classifies the request and plans it against the engine's
// observed group state (chat_authority.group); the engine dispatches the closed
// command, polls completion, whispers the [Party] follow-up and reports
// group.outcome (docs/ADAPTER_PROTOCOL_V2.md, bot.group completion contract).

import {
  buildForeverPlayerbotGroupAction,
  buildPlayerbotGroupAction,
  type PlayerbotGroupContext,
  type PlayerbotGroupIntent,
} from "../playerbot-group.ts";
import { acked } from "./chat-observe.ts";
import type { Core } from "./protocol.ts";
import type { AdapterContext } from "./runtime.ts";

function normalize(message: string): string {
  return message.toLowerCase().trim().replace(/\s+/g, " ");
}

/** lua/scripts/playerbot_group.lua group.classify, verbatim (plain substring finds). */
export function classifyGroupRequest(message: string): PlayerbotGroupIntent | null {
  const text = normalize(message);
  if (text === "" || text.length > 500) return null;
  const has = (s: string) => text.includes(s);
  if (has("party status") || has("group status") || has("lfg status") || has("dungeon status") ||
      has("who is in the party") || has("who's in the party")) return { kind: "status" };
  if (has("leave the party") || has("leave our party") || has("leave the group") || has("quit the group") ||
      has("disband")) return { kind: "leave" };
  if (has("queue") || has("dungeon finder") || text === "lfg" || has(" lfg") || has("fill the party") ||
      has("run a dungeon") || has("run the dungeon") || has("do a dungeon") || has("dungeon together")) {
    return { kind: "queue" };
  }
  if (has("tank") || has("healer") || has(" dps") || has("damage role") || has("what role")) {
    const role = has("tank") ? "tank" : has("heal") ? "healer" : has("dps") || has("damage") ? "damage" : "auto";
    return { kind: "role", role };
  }
  if (has("follow") || has("come with") || has("stick with") || has("stay with")) return { kind: "follow" };
  if (has("invite me") || has("send me an invite") || has("send me the invite")) return { kind: "invite" };
  if (has("join my group") || has("join our group") || has("join my party") || has("accept my invite") ||
      has("group up")) return { kind: "accept" };
  return null;
}

export type GroupPlan = ReturnType<typeof buildForeverPlayerbotGroupAction> | ReturnType<typeof buildPlayerbotGroupAction>;

/** group.plan for the core that will run it: PlayerbotV2 commands on Forever, mod-playerbots on 3.3.5. */
export function planGroup(core: Core, intent: PlayerbotGroupIntent, context: PlayerbotGroupContext): GroupPlan {
  return core === "forever"
    ? buildForeverPlayerbotGroupAction(intent, context)
    : buildPlayerbotGroupAction(intent, context);
}

export type GroupStatus = "dispatched" | "guidance" | "busy" | "rejected" | "failed";

export interface GroupDispatch {
  bot: number;
  sender: number;
  plan: GroupPlan;
  correlation_id: string;
  /** Soul authority permit; the engine runs an enrolled bot's command only with one. */
  soul_decision_id?: string;
  /** chat_authority snapshot the permit was approved against. */
  snapshot?: string;
}

/**
 * group.dispatch: hand the plan to the engine and wait for its admission status.
 * null means no answer arrived (uncertain); an engine error is `rejected`.
 */
export async function dispatchGroup(
  ctx: AdapterContext,
  d: GroupDispatch,
): Promise<{ status: GroupStatus | string; reason?: string } | null> {
  const result = await acked(ctx, {
    kind: "bot.group",
    bot: d.bot,
    sender: d.sender,
    chat_command: d.plan.chat_command,
    completion: d.plan.completion,
    acknowledgement: d.plan.acknowledgement,
    correlation_id: d.correlation_id,
    timeout_ms: d.plan.timeout_ms,
    fanout_limit: d.plan.fanout_limit,
    follow_after_group: d.plan.follow_after_group,
    ...(d.soul_decision_id ? { soul_decision_id: d.soul_decision_id } : {}),
    ...(d.snapshot ? { snapshot: d.snapshot } : {}),
  });
  if (!result) return null;
  if (!result.ok) return { status: "rejected", reason: result.error ?? "engine_error" };
  const status = typeof result.data?.status === "string" ? result.data.status : "rejected";
  const reason = typeof result.data?.reason === "string" ? result.data.reason : undefined;
  console.log(`[adapter] playerbot group dispatch bot=${d.bot} status=${status}`);
  return { status, ...(reason ? { reason } : {}) };
}
