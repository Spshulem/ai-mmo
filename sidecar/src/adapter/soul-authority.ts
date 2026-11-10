// Soul-owned semantic decisions for directed conversation (port of
// lua/scripts/02_soul_authority.lua). Candidate discovery never grants
// execution: the engine re-fences every step (chat_authority snapshot,
// chat_context snapshot, ledger permit) and the sidecar only speaks an
// acceptance after the native permit path accepted the command.
//
// PLACEHOLDER: the interface below is the contract other controllers build on;
// the implementation lands with the bot-chat port.

import type { PlayerRef } from "./protocol.ts";
import type { AdapterContext } from "./runtime.ts";

export interface AuthorityDelivery {
  delivered: boolean;
  /** The engine's native-directed-chat-delivery-v1 witness, when the witnessed path was used. */
  witness?: Record<string, unknown>;
}

export interface AuthorityRequest {
  /** The speaker (human, or the initiating cohort bot for social callouts). */
  player: PlayerRef;
  /** The enrolled soul bot that decides and answers. */
  bot: PlayerRef;
  message: string;
  channel: "say" | "whisper";
  decision_id: string;
  /** Only deliver through bot.directed_chat (social callouts); no plain say/whisper fallback. */
  witnessed_only?: boolean;
  /** Called once per delivery attempt with the native outcome. */
  on_delivery?: (outcome: AuthorityDelivery) => void;
}

/** 3.3.5 A.enabled: continuous execution on, or the bot is in AI_MMO_SOUL_AUTHORITY_CHAT_GUIDS. */
export function authorityEnabled(botGuid: number, env: Record<string, string | undefined> = process.env): boolean {
  if (env.AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED === "1") return true;
  const wanted = String(botGuid);
  return (env.AI_MMO_SOUL_AUTHORITY_CHAT_GUIDS ?? "").match(/\d+/g)?.includes(wanted) ?? false;
}

/**
 * Start a soul authority decision. Resolves true when the request was taken
 * (including when it was answered with an explicit transport status), false
 * when it could not start (no session/boot for the bot).
 */
export async function handleAuthority(_ctx: AdapterContext, _req: AuthorityRequest): Promise<boolean> {
  throw new Error("soul authority not implemented yet");
}
