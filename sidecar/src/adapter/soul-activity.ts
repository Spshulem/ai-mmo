// "What are you doing?" answers and the native activity line for chat prompts
// (playerbot_bridge.lua ActivityReply / BuildChatBody). On 3.3.5 both come from
// AI_MMO.soul_progress.describe when that module is loaded (F21); until F21's
// sidecar port registers a describer here, only observable present state is
// reported, from the engine's `body` reader, exactly like 3.3.5's fallback.

import type { PlayerRef } from "./protocol.ts";
import type { AdapterContext } from "./runtime.ts";
import { generationOf } from "./chat-observe.ts";
import { observe } from "./v2.ts";
import { describeLifeV3 } from "../living-world-v3/drives.ts";

/** soul_progress.describe(bot): one line describing the bot's native activity. */
export type ActivityDescriber = (ctx: AdapterContext, bot: PlayerRef) => Promise<string>;

let describer: ActivityDescriber | null = null;
let describerFeature: string | null = null;

/**
 * Install (or clear) the F21 activity describer. With `feature`, it answers only for a
 * core that hands that feature to the sidecar (3.3.5: only when soul_progress is loaded).
 */
export function setActivityDescriber(fn: ActivityDescriber | null, feature: string | null = null): () => void {
  const prior = { describer, describerFeature };
  describer = fn;
  describerFeature = fn ? feature : null;
  return () => {
    describer = prior.describer;
    describerFeature = prior.describerFeature;
  };
}

export function activityDescriber(ctx: AdapterContext): ActivityDescriber | null {
  if (!describer) return null;
  if (describerFeature && !ctx.has(describerFeature)) return null;
  return describer;
}

function normalize(message: string): string {
  return message.toLowerCase().replace(/[?!.]/g, "").trim().replace(/\s+/g, " ");
}

/** The exact activity questions ActivityReply answers. */
export function asksActivity(message: string): boolean {
  const text = normalize(message);
  return text === "what are you doing" || text === "what are you doing right now" ||
    text === "what're you doing" || text === "what're you doing right now" ||
    text === "what are you up to" || text.includes("what is your exact current objective") ||
    text.includes("what's your exact current objective") ||
    text === "what is your current objective" || text === "what's your current objective";
}

/** ActivityReply: null when the message is not an activity question. */
export async function activityReply(ctx: AdapterContext, bot: PlayerRef, message: string): Promise<string | null> {
  if (!asksActivity(message)) return null;
  const describe = activityDescriber(ctx);
  if (describe) {
    const base = await describe(ctx, bot);
    const v3 = process.env.AI_MMO_LIVING_WORLD_V3 === "1" ? describeLifeV3(bot.guid) : null;
    return v3 ? `${base} ${v3}` : base;
  }
  if (process.env.AI_MMO_LIVING_WORLD_V3 === "1") {
    const v3 = describeLifeV3(bot.guid);
    if (v3) return v3;
  }
  try {
    const body = (await observe(ctx, bot.guid, generationOf(ctx, bot), ["body"])).body ?? {};
    if (body.alive !== true) return "I'm dead right now.";
    if (body.in_combat === true) return "I'm in a fight right now.";
    if (body.moving === true) return "I'm moving around. I can't confirm a specific job right now.";
    return "I'm not fighting right now. I can't confirm a specific job.";
  } catch {
    return "I can't reliably tell you my current task yet.";
  }
}
