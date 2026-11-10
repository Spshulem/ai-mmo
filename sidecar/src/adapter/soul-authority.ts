// Soul-owned semantic decisions for directed conversation (port of
// lua/scripts/02_soul_authority.lua). Candidate discovery never grants
// execution: every hop re-reads the engine (chat_authority snapshot,
// chat_context snapshot, login generation, /say selection), the native permit
// path (bot.group soul_decision_id + snapshot) fences dispatch, and an
// acceptance is spoken only after the engine reported the command dispatched.
// Transport problems are told to the human as explicit status lines, never as
// invented soul dialogue.

import { featureRoutes } from "./feature-routes.ts";
import { attend, capture, resolve, type ActorRef } from "./chat-runtime.ts";
import {
  acked,
  chatObservation,
  generationOf,
  heardContext,
  readChat,
  type ChatAuthority,
  type ChatObservation,
  type ChatReads,
} from "./chat-observe.ts";
import { dispatchGroup, planGroup, type GroupPlan } from "./group-dispatch.ts";
import type { Core, PlayerRef } from "./protocol.ts";
import { callRoute, type AdapterContext } from "./runtime.ts";
import { sessionOf } from "./v2.ts";
import { activityDescriber } from "./soul-activity.ts";
import { handleDuel } from "./soul-duel.ts";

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

/** Explicit transport status lines (02_soul_authority.lua, verbatim). */
export const AUTHORITY_LINES = {
  unavailable: "Soul control is unavailable; this request cannot approve a native action.",
  busy: "That player is processing an earlier message. Please try again shortly.",
  changed: "The situation changed while the soul was thinking; no new action was dispatched. Please try again.",
  no_response: "Soul response unavailable; no new action was approved.",
  empty: "The soul returned no usable response; no new action was dispatched.",
  gone: "That action is no longer available; nothing was dispatched.",
  claim: "The action approval expired or could not be claimed; nothing was dispatched.",
  dispatch: "Native dispatch failed or is uncertain; the action was not confirmed and will not be retried automatically.",
  timeout: "The soul request timed out; no action is confirmed. It will not be retried automatically.",
} as const;

export const AUTHORITY_TIMEOUT_MS = 60_000;
const DELIVERY_ATTEMPTS = 5;
const DELIVERY_ATTEMPT_TIMEOUT_MS = 12_000;
const CONTEXT_LIMIT = 4000;
const GROUP_CANDIDATES = ["invite", "accept", "follow", "leave"] as const;
export const DUEL_OPTION = "Attempt a native duel challenge to this player here now; they must consent.";

type CandidateAction = (typeof GROUP_CANDIDATES)[number] | "duel";

export interface Candidates {
  options: Array<{ action: CandidateAction; description: string }>;
  actions: Partial<Record<CandidateAction, GroupPlan | true>>;
}

/**
 * The feasible capabilities offered to the soul (A.candidates): single-bot
 * group commands for a human speaker, and a chat duel when enabled and eligible.
 */
export function candidates(core: Core, auth: ChatAuthority, env: Record<string, string | undefined> = process.env): Candidates {
  const out: Candidates = { options: [], actions: {} };
  if (!auth.peer_is_bot) {
    const s = auth.group;
    for (const kind of GROUP_CANDIDATES) {
      const allowed = ((kind === "invite" || kind === "accept") && !s.grouped && !s.bot_in_other_group) ||
        (kind === "follow" && s.grouped && s.sender_is_leader && s.allow_all_proven) ||
        (kind === "leave" && s.grouped);
      if (!allowed) continue;
      const plan = planGroup(core, { kind }, s);
      if (plan.chat_command && !plan.follow_after_group && plan.fanout_limit === 1) {
        out.options.push({ action: kind, description: plan.acknowledgement });
        out.actions[kind] = plan;
      }
    }
  }
  if (env.AI_MMO_SOUL_DUEL_ENABLED === "1" && auth.near15 && auth.peer_alive && auth.bot_alive &&
      !auth.peer_in_combat && !auth.bot_in_combat) {
    out.options.push({ action: "duel", description: DUEL_OPTION });
    out.actions.duel = true;
  }
  return out;
}

interface Job {
  stage: "observing" | "deciding" | "decided" | "claiming" | "claimed";
  snapshot?: string;
  native?: ChatObservation;
}

function pending(ctx: AdapterContext): Map<number, Job> {
  return ctx.state("soul-authority-pending", () => new Map<number, Job>());
}

function tell(ctx: AdapterContext, player: number, text: string): void {
  ctx.emit({ kind: "player.message", player, text });
}

/**
 * Start a soul authority decision. Resolves true when the request was taken
 * (including when it was answered with an explicit transport status), false
 * when it could not start (no session/boot for the bot).
 */
export async function handleAuthority(ctx: AdapterContext, req: AuthorityRequest): Promise<boolean> {
  if (req.bot.generation === undefined && !sessionOf(ctx, req.bot.guid)) return false;
  const key = req.bot.guid;
  const table = pending(ctx);
  if (table.has(key)) {
    // Explicit transport status, not invented soul dialogue or acceptance.
    tell(ctx, req.player.guid, AUTHORITY_LINES.busy);
    return true;
  }
  const job: Job = { stage: "observing" };
  table.set(key, job);
  const refs = { player: capture(req.player), bot: capture(req.bot) };
  if (req.player.generation === undefined) refs.player.generation = generationOf(ctx, req.player);
  if (req.bot.generation === undefined) refs.bot.generation = generationOf(ctx, req.bot);
  ctx.background("soul-authority", (bg) => run(bg, req, job, refs));
  ctx.background("soul-authority-timeout", async (bg) => {
    await bg.sleep(AUTHORITY_TIMEOUT_MS);
    // 3.3.5's timer can only race the decide and claim callbacks; once a
    // callback is running, speech and dispatch complete without interruption.
    if (job.stage === "observing" || job.stage === "deciding" || job.stage === "claiming") {
      unavailable(bg, req, job, refs.player, AUTHORITY_LINES.timeout);
    }
  });
  return true;
}

function finish(ctx: AdapterContext, key: number, job: Job): void {
  const table = pending(ctx);
  if (table.get(key) === job) table.delete(key);
}

function unavailable(ctx: AdapterContext, req: AuthorityRequest, job: Job, playerRef: ActorRef, reason: string): void {
  if (pending(ctx).get(req.bot.guid) !== job) return;
  const player = resolve(ctx, playerRef);
  if (player) tell(ctx, player.guid, reason);
  finish(ctx, req.bot.guid, job);
}

async function run(ctx: AdapterContext, req: AuthorityRequest, job: Job, refs: { player: ActorRef; bot: ActorRef }): Promise<void> {
  const key = req.bot.guid;
  let reads: ChatReads;
  try {
    reads = await readChat(ctx, req.bot, req.player, req.channel);
  } catch {
    reads = { authority: undefined as unknown as ChatAuthority };
  }
  if (pending(ctx).get(key) !== job) return;
  if (!reads.authority || reads.authority.ledger === null || reads.authority.ledger === undefined) {
    tell(ctx, req.player.guid, AUTHORITY_LINES.unavailable);
    finish(ctx, key, job);
    return;
  }
  const snapshot = reads.authority.snapshot;
  const native = chatObservation(reads.context, refs.bot.generation);
  job.snapshot = snapshot;
  job.native = native;
  const requestSnapshot = native ? `${snapshot}|${native.snapshot}` : snapshot;
  const { options } = candidates(ctx.core, reads.authority);
  const lines = (await heardContext(ctx, req.bot)).map((l) => `${l.speaker}: ${l.text}`);
  const describe = activityDescriber(ctx);
  if (describe) lines.push(await describe(ctx, req.bot));
  if (pending(ctx).get(key) !== job) return;
  job.stage = "deciding";
  attend(ctx, key, 120);

  const decide = await post(featureRoutes.soulAuthority, "/decide", {
    decision_id: req.decision_id, character_guid: key, player_guid: req.player.guid, channel: req.channel,
    message: req.message, snapshot: requestSnapshot, ...(native ? { chat_observation: native } : {}),
    context: lines.join("\n").slice(0, CONTEXT_LIMIT), options,
  });
  if (pending(ctx).get(key) !== job || job.stage !== "deciding") return;
  job.stage = "decided";
  const live = await actors(ctx, req, job, refs);
  if (!live) return unavailable(ctx, req, job, refs.player, AUTHORITY_LINES.changed);
  if (decide.status !== 200 || !decide.json) {
    tell(ctx, live.player.guid, AUTHORITY_LINES.no_response);
    return finish(ctx, key, job);
  }
  const choice = str(decide.json.choice);
  const action = str(decide.json.action) as CandidateAction | undefined;
  const line = str(decide.json.say);
  if (!line) return unavailable(ctx, req, job, refs.player, AUTHORITY_LINES.empty);
  if (choice !== "accept") {
    await deliver(ctx, req, job, live.bot, live.player, line);
    return finish(ctx, key, job);
  }
  const fresh = candidates(ctx.core, live.authority).actions;
  if (!action || !fresh[action]) return unavailable(ctx, req, job, refs.player, AUTHORITY_LINES.gone);

  job.stage = "claiming";
  const claim = await post(featureRoutes.soulAuthority, "/claim", {
    decision_id: req.decision_id, character_guid: key, player_guid: refs.player.guid, snapshot: requestSnapshot,
  });
  if (pending(ctx).get(key) !== job || job.stage !== "claiming") return;
  job.stage = "claimed";
  const current = await actors(ctx, req, job, refs);
  if (!current || claim.status !== 200 || !claim.json || str(claim.json.action) !== action) {
    return unavailable(ctx, req, job, refs.player, AUTHORITY_LINES.claim);
  }
  const plan = candidates(ctx.core, current.authority).actions[action];
  if (!plan) return unavailable(ctx, req, job, refs.player, AUTHORITY_LINES.gone);

  // The claim is one-shot; nothing below is retried.
  let outcome: "issued" | "rejected" | "unknown" = "rejected";
  let ok = true;
  try {
    if (action === "duel") {
      await handleDuel(ctx, current.player, current.bot, "duel me here", req.decision_id, true);
      // The duel flow has its own claim and native event receipts; starting it is not dispatch acceptance.
      outcome = "unknown";
    } else {
      const result = await dispatchGroup(ctx, {
        bot: key, sender: current.player.guid, plan: plan as GroupPlan, correlation_id: req.decision_id,
        soul_decision_id: req.decision_id, snapshot: current.authority.snapshot,
      });
      if (result === null) ok = false;
      else outcome = result.status === "dispatched" ? "issued" : "rejected";
      // Never speak an acceptance before the native permit path accepted the command.
      if (outcome === "issued") await deliver(ctx, req, job, current.bot, current.player, line);
    }
  } catch (err) {
    console.error("[adapter] soul authority dispatch failed:", err);
    ok = false;
  }
  void post(featureRoutes.soulAuthority, "/receipt", {
    decision_id: req.decision_id, character_guid: key, player_guid: refs.player.guid, outcome: ok ? outcome : "unknown",
  });
  if (!ok || outcome === "rejected") unavailable(ctx, req, job, refs.player, AUTHORITY_LINES.dispatch);
  finish(ctx, key, job);
}

/**
 * actors(): the live player and bot, only when nothing the decision was made
 * against has changed (authority snapshot, chat context and generation, /say
 * selection within 25 yd). Returns the fresh authority read.
 */
async function actors(
  ctx: AdapterContext,
  req: AuthorityRequest,
  job: Job,
  refs: { player: ActorRef; bot: ActorRef },
): Promise<{ player: PlayerRef; bot: PlayerRef; authority: ChatAuthority } | null> {
  const player = resolve(ctx, refs.player);
  const bot = resolve(ctx, refs.bot);
  if (pending(ctx).get(req.bot.guid) !== job || !player || !bot) return null;
  let reads: ChatReads;
  try {
    reads = await readChat(ctx, bot, player, job.native ? req.channel : undefined);
  } catch {
    return null;
  }
  if (pending(ctx).get(req.bot.guid) !== job) return null;
  if (!reads.authority || reads.authority.snapshot !== job.snapshot) return null;
  if (job.native) {
    const c = reads.context;
    if (!c || c.ready !== true || c.snapshot !== job.native.snapshot || generationOf(ctx, bot) !== job.native.actor_generation) return null;
  }
  if (req.channel === "say" && (reads.authority.peer_selected_guid !== bot.guid || !reads.authority.near25)) return null;
  return { player, bot, authority: reads.authority };
}

/** Speak the soul's line, then publish the immutable delivery evidence. */
async function deliver(ctx: AdapterContext, req: AuthorityRequest, job: Job, bot: PlayerRef, player: PlayerRef, line: string): Promise<void> {
  let result: AuthorityDelivery = { delivered: false };
  try {
    result = await send(ctx, req, job, bot, player, line);
  } catch (err) {
    console.error("[adapter] soul authority delivery failed:", err);
  }
  const witness = result.witness ? { ...result.witness, actor_generation: generationOf(ctx, bot) } : undefined;
  try {
    req.on_delivery?.({ delivered: result.delivered, ...(witness ? { witness } : {}) });
  } catch (err) {
    console.error("[adapter] soul authority delivery callback failed:", err);
  }
  const receipt = {
    decision_id: req.decision_id, character_guid: req.bot.guid, player_guid: req.player.guid,
    outcome: result.delivered ? "native_accepted" : "unknown",
    ...(result.delivered && witness ? { native_witness: witness } : {}),
  };
  // Retry this immutable evidence only. Never repeat speech or gameplay.
  ctx.background("soul-authority-delivery", (bg) => publishDelivery(bg, receipt));
}

/**
 * The native send: witnessed bot.directed_chat when a chat_context exists, else
 * (unless witnessed_only) /say to the selected bot's human or a whisper.
 */
async function send(ctx: AdapterContext, req: AuthorityRequest, job: Job, bot: PlayerRef, player: PlayerRef, line: string): Promise<AuthorityDelivery> {
  if (job.native) {
    const result = await acked(ctx, {
      kind: "bot.directed_chat", bot: bot.guid, to: player.guid, channel: req.channel, text: line,
      decision_id: req.decision_id,
      fence: { snapshot: job.native.snapshot, observed_at_ms: job.native.observed_at_ms, ...(job.snapshot ? { authority_snapshot: job.snapshot } : {}) },
    });
    if (!result?.ok) return { delivered: false };
    return { delivered: true, ...(result.data ? { witness: result.data } : {}) };
  }
  if (req.witnessed_only) return { delivered: false };
  if (req.channel === "say") {
    // 3.3.5 ReemitSay reports no native acceptance; the delivery stays `unknown`.
    ctx.emit({ kind: "bot.say", bot: bot.guid, text: line, selected_by: player.guid });
    return { delivered: false };
  }
  const result = await acked(ctx, { kind: "bot.whisper", bot: bot.guid, to: player.guid, text: line });
  return { delivered: result?.ok === true };
}

async function publishDelivery(ctx: AdapterContext, receipt: Record<string, unknown>): Promise<void> {
  for (let tries = 1; ; tries++) {
    const status = await Promise.race([
      post(featureRoutes.soulAuthority, "/delivery", receipt).then((r) => r.status),
      ctx.sleep(DELIVERY_ATTEMPT_TIMEOUT_MS).then(() => 0),
    ]);
    const retry = status === 0 || status >= 500 || status === 408 || status === 429;
    if (!retry || tries >= DELIVERY_ATTEMPTS) return;
    await ctx.sleep(Math.min(2 ** tries, 30) * 1000);
  }
}

async function post(route: Parameters<typeof callRoute>[0], path: string, body: unknown): Promise<{ status: number; json: Record<string, unknown> | null }> {
  try {
    return await callRoute(route, path, body);
  } catch (err) {
    console.error(`[adapter] soul authority ${path} failed:`, err);
    return { status: 0, json: null };
  }
}

function str(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}
