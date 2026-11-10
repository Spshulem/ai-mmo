// The objective / activity / quest-cancellation snapshots through adapter
// readers (F21). 3.3.5 serves them on the mod-playerbots remote command port;
// Forever answers the same verbs as soul.observe readers whose `text` is the
// identical line, so native-objective-reader.ts parses both realms the same way.

import type { AdapterRuntime } from "./runtime.ts";
import { AdapterActionError, observe, sessionOf } from "./v2.ts";
import { worldView } from "./world-state.ts";

let runtime: AdapterRuntime | null = null;

/** The adapter runtime serving the engines (set by createAdapterRuntime). */
export function setSnapshotRuntime(r: AdapterRuntime | null): void {
  runtime = r;
}

export type SnapshotReader = "objective" | "activity" | "quest_cancellation";

/** The engine's snapshot line for a body, or the failure reason the TCP reader would report. */
export async function readAdapterSnapshot(guid: number, reader: SnapshotReader): Promise<{ text: string } | { reason: string }> {
  if (!runtime) return { reason: "unreachable" };
  const ctx = runtime.contextFor("forever");
  const generation = sessionOf(ctx, guid)?.generation ??
    worldView(ctx).current.bots.find((b) => b.guid === guid)?.generation ??
    worldView(ctx).current.humans.find((h) => h.guid === guid)?.generation;
  if (generation === undefined) return { reason: "unreachable" };
  try {
    const data = await observe(ctx, guid, generation, [reader]);
    const text = data[reader]?.text;
    return typeof text === "string" ? { text } : { reason: "invalid" };
  } catch (err) {
    if (err instanceof AdapterActionError) return { reason: err.code === "timeout" ? "timeout" : "unreachable" };
    throw err;
  }
}
