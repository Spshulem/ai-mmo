// Typed access to the chat family readers (docs/ADAPTER_PROTOCOL_V2.md "Chat
// families") and a small helper for acked actions. Every caller runs from
// background work: an observe or acked action waits for an action.result that
// only a later engine request can carry.

import type { PlayerbotGroupContext } from "../playerbot-group.ts";
import { context, heardSpeakers } from "./chat-runtime.ts";
import type { ActionBody, PlayerRef } from "./protocol.ts";
import type { ActionResult } from "./queue.ts";
import type { AdapterContext } from "./runtime.ts";
import { observe, sessionOf, V2_ACTION_TTL_MS, V2_RESULT_GRACE_MS } from "./v2.ts";

/** `chat_authority` reader data (body = the bot, peer = the speaker). */
export interface ChatAuthority {
  observed_at_ms: number;
  enrolled: boolean;
  /** null when the body is not enrolled natively: soul control is unavailable. */
  ledger: string | null;
  snapshot: string;
  peer_is_bot: boolean;
  peer_alive: boolean;
  bot_alive: boolean;
  peer_in_combat: boolean;
  bot_in_combat: boolean;
  near15: boolean;
  near25: boolean;
  /** The peer's selected player (low guid), 0 when none. */
  peer_selected_guid: number;
  group: PlayerbotGroupContext;
}

/** `chat_context` reader data; only `ready` contexts carry the delivery fields. */
export type ChatContext = { ready: false; observed_at_ms: number } | ({ ready: true } & ChatObservationFields);

export interface ChatObservationFields {
  format: "native-directed-chat-context-v1";
  boot_id: string;
  channel: "say" | "whisper";
  snapshot: string;
  character_guid: number;
  native_generation: number;
  recipient_guid: number;
  recipient_native_generation: number;
  map_id: number;
  instance_id: number;
  phase_mask: number;
  recipient_map_id: number;
  recipient_instance_id: number;
  recipient_phase_mask: number;
  observed_at_ms: number;
}

/** What /soul/authority/decide accepts as chat_observation (ChatObservationSchema, strict). */
export type ChatObservation = ChatObservationFields & { actor_generation: number };

const OBSERVATION_KEYS = [
  "format", "boot_id", "channel", "snapshot", "character_guid", "native_generation", "recipient_guid",
  "recipient_native_generation", "map_id", "instance_id", "phase_mask", "recipient_map_id",
  "recipient_instance_id", "recipient_phase_mask", "observed_at_ms",
] as const;

/** A ready chat_context as the sidecar sends it: `ready` dropped, `actor_generation` added. */
export function chatObservation(data: ChatContext | undefined, actorGeneration: number): ChatObservation | undefined {
  if (!data || data.ready !== true || typeof data.snapshot !== "string") return undefined;
  const out: Record<string, unknown> = {};
  for (const key of OBSERVATION_KEYS) out[key] = (data as unknown as Record<string, unknown>)[key];
  out.actor_generation = actorGeneration;
  return out as unknown as ChatObservation;
}

/** Login generation of a body: its reference, else its latest session. */
export function generationOf(ctx: AdapterContext, p: PlayerRef): number {
  return p.generation ?? sessionOf(ctx, p.guid)?.generation ?? 0;
}

export interface ChatReads {
  authority: ChatAuthority;
  context?: ChatContext;
}

/**
 * Read chat_authority (and chat_context for `channel`) on `bot` with `peer` as the
 * other party. Rejects with AdapterActionError when the body is gone or stale.
 */
export async function readChat(
  ctx: AdapterContext,
  bot: PlayerRef,
  peer: PlayerRef,
  channel?: "say" | "whisper",
): Promise<ChatReads> {
  const kinds = channel ? ["chat_authority", "chat_context"] : ["chat_authority"];
  const data = await observe(ctx, bot.guid, generationOf(ctx, bot), kinds, {
    peer: peer.guid,
    ...(channel ? { channel } : {}),
  });
  return {
    authority: data.chat_authority as unknown as ChatAuthority,
    ...(channel ? { context: data.chat_context as unknown as ChatContext } : {}),
  };
}

/** chat_authority only; null when the body cannot be read. */
export async function readAuthority(ctx: AdapterContext, bot: PlayerRef, peer: PlayerRef): Promise<ChatAuthority | null> {
  try {
    return (await readChat(ctx, bot, peer)).authority ?? null;
  } catch {
    return null;
  }
}

/**
 * 3.3.5 Chat.context(viewer): the public lines the viewer heard, filtered by the
 * engine's live shares() predicate (chat_audience on the viewer).
 */
export async function heardContext(ctx: AdapterContext, viewer: PlayerRef): Promise<Array<{ speaker: string; text: string }>> {
  const speakers = heardSpeakers(ctx, viewer).slice(0, 64);
  if (speakers.length === 0) return [];
  let shares: Set<number>;
  let canSay = false;
  try {
    const data = await observe(ctx, viewer.guid, generationOf(ctx, viewer), ["chat_audience"], { peers: speakers });
    const audience = data.chat_audience ?? {};
    shares = new Set(Array.isArray(audience.shares) ? (audience.shares as number[]) : []);
    canSay = audience.can_say === true;
  } catch {
    return [];
  }
  return context(ctx, viewer, (a, b) => a === viewer.guid && (b === viewer.guid ? canSay : shares.has(b)));
}

/** Emit an acked action and wait for its result; null when none arrived in time. */
export function acked(ctx: AdapterContext, action: ActionBody): Promise<ActionResult | null> {
  return new Promise((resolve) => {
    ctx.emit(action, {
      ttl_ms: V2_ACTION_TTL_MS,
      ack_ttl_ms: V2_RESULT_GRACE_MS,
      onResult(result) {
        resolve(result);
      },
      onExpire() {
        resolve(null);
      },
    });
  });
}
