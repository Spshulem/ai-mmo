// Short-lived party/raid/battleground audience evidence, ported from
// observe_group / group_context in lua/scripts/01_chat_runtime.lua. Never a
// global transcript: a line is kept 180 s, at most 64 lines, and a soul only
// hears lines it was in the native audience of. Membership is revalidated on
// every read against a fresh engine observation, so a stale line never leaks
// after a leave, kick, instance transfer or group replacement.

import type { AdapterContext } from "./runtime.ts";

const MAX_HISTORY = 64;
const TTL_MS = 180_000;

export interface GroupLine {
  speaker: number;
  speakerName: string;
  text: string;
  /** channel:team:map:instance:leader at the time of the line. */
  key: string;
  channel: string;
  at: number;
  audience: Set<number>;
  synthetic: boolean;
}

/** A body's current group scope, as the engine observed it. */
export interface GroupScope {
  team: number;
  map: number;
  instance: number;
  leader: number;
}

export function groupKey(channel: string, scope: GroupScope): string {
  return [channel || "party", scope.team, scope.map, scope.instance, scope.leader].join(":");
}

function history(ctx: AdapterContext): GroupLine[] {
  return ctx.state("group-chat-history", () => [] as GroupLine[]);
}

/**
 * Record a line. `audience` is the members the engine saw in the speaker's
 * group scope (same team, map, instance, leader) when it was said.
 */
export function observeGroup(
  ctx: AdapterContext,
  speaker: { guid: number; name: string },
  text: string,
  channel: string,
  scope: GroupScope,
  audience: readonly number[],
  synthetic: boolean,
): GroupLine {
  const line: GroupLine = {
    speaker: speaker.guid,
    speakerName: speaker.name,
    text: text.slice(0, 500),
    key: groupKey(channel, scope),
    channel,
    at: ctx.now(),
    audience: new Set(audience),
    synthetic,
  };
  const lines = history(ctx);
  lines.push(line);
  while (lines.length > MAX_HISTORY) lines.shift();
  return line;
}

/**
 * The last eight lines a soul heard in its current group scope. `present` says
 * whether a past speaker is still online in that same scope right now.
 */
export function groupContext(
  ctx: AdapterContext,
  guid: number,
  channel: string,
  scope: GroupScope,
  present: (speaker: number) => boolean,
): { speaker: string; text: string }[] {
  const key = groupKey(channel, scope);
  const result: { speaker: string; text: string }[] = [];
  const lines = history(ctx);
  const now = ctx.now();
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!;
    if (now - line.at <= TTL_MS && line.key === key && line.channel === channel &&
        line.audience.has(guid) && present(line.speaker)) {
      result.unshift({ speaker: line.speakerName, text: line.text });
      if (result.length >= 8) break;
    }
  }
  return result;
}
