// Chat-initiated duels (port of lua/scripts/05_soul_duel.lua). Explicit
// requests bypass fictional persona actions; native duel.event receipts are the
// only evidence of request, start and end. No forced acceptance or teleporting.
// One active job per bot; receipts go to /playerbot/duel/receipt strictly in
// order, and stop (rather than reorder) after a failed one.

import { featureRoutes } from "./feature-routes.ts";
import { attend, capture, releaseAttention, resolve, type ActorRef } from "./chat-runtime.ts";
import { readAuthority, type ChatAuthority } from "./chat-observe.ts";
import type { EventOf, PlayerRef } from "./protocol.ts";
import { callRoute, type AdapterContext, type Controller } from "./runtime.ts";
import { authorityEnabled, handleAuthority } from "./soul-authority.ts";

export const DUEL_SPELL = 7266;
export const DUEL_REQUEST_WAIT_MS = 5_000;
export const DUEL_JOB_LIMIT_MS = 600_000;

/** Duel whispers (05_soul_duel.lua, verbatim). */
export const DUEL_LINES = {
  guidance: "if you want to challenge me here, use /duel or say 'duel me here'; no new challenge sent",
  disabled: "can't start a duel from chat yet - challenge me directly",
  busy: "still handling a duel request - give me a moment",
  ineligible: "need to be nearby, alive and out of combat to duel",
  unclaimed: "can't confirm a new challenge right now - try challenging me directly",
  no_request: "couldn't start a duel here - try challenging me directly",
  requested: "duel request sent - accept when ready",
  started: "gl hf",
  completed: "gg",
  interrupted: "looks like that duel got cancelled",
} as const;

function normalize(text: string): string {
  return text.toLowerCase().replace(/[?!.]/g, "").trim().replace(/\s+/g, " ");
}

/** D.is_request: an explicit, unambiguous challenge. */
export function isDuelRequest(text: string): boolean {
  const s = normalize(text);
  return s === "duel" || s === "duel me" || s === "duel me here" || s === "duel me now" ||
    s === "can we duel" || s === "can you duel me" || s === "lets duel" || s === "let's duel";
}

/** D.is_related: the word duel (duels, dueling, ...) appears at all. */
export function isDuelRelated(text: string): boolean {
  return /(^|[^a-z])duel[a-z]*([^a-z]|$)/.test(text.toLowerCase());
}

type JobState = "claiming" | "claimed" | "requested" | "started";
type Receipt = "requested" | "started" | "completed" | "interrupted" | "indeterminate";

interface DuelJob {
  id: string;
  player: ActorRef;
  bot: ActorRef;
  state: JobState;
  receipts: Receipt[];
  sending: boolean;
  receiptFailed: boolean;
}

function active(ctx: AdapterContext): Map<number, DuelJob> {
  return ctx.state("soul-duel-active", () => new Map<number, DuelJob>());
}

/** Test/diagnostic view of a bot's active duel job. */
export function activeDuel(ctx: AdapterContext, bot: number): Readonly<DuelJob> | undefined {
  return active(ctx).get(bot);
}

function whisper(ctx: AdapterContext, bot: number, player: number, text: string): void {
  ctx.emit({ kind: "bot.whisper", bot, to: player, text });
}

function actors(ctx: AdapterContext, job: DuelJob): { player: PlayerRef; bot: PlayerRef } | null {
  const player = resolve(ctx, job.player);
  const bot = resolve(ctx, job.bot);
  return player && bot ? { player, bot } : null;
}

function release(ctx: AdapterContext, bot: number): void {
  releaseAttention(ctx, bot);
  attend(ctx, bot, 30);
}

function eligible(auth: ChatAuthority | null): boolean {
  return !!auth && auth.near15 && auth.peer_alive && auth.bot_alive && !auth.peer_in_combat && !auth.bot_in_combat;
}

function receipt(ctx: AdapterContext, job: DuelJob, state: Receipt): void {
  job.receipts.push(state);
  if (job.sending || job.receiptFailed) return;
  job.sending = true;
  ctx.background("soul-duel-receipt", async (bg) => {
    for (;;) {
      const next = job.receipts[0];
      if (!next) {
        job.sending = false;
        return;
      }
      let status = 0;
      try {
        status = (await callRoute(featureRoutes.playerbot, "/duel/receipt", {
          intent_id: job.id, character_guid: job.bot.guid, player_guid: job.player.guid, state: next,
        })).status;
      } catch {
        status = 0;
      }
      if (status < 200 || status >= 300) {
        // Stop rather than reorder later evidence after a missing receipt.
        job.sending = false;
        job.receipts = [];
        job.receiptFailed = true;
        console.warn("[adapter] duel receipt persistence failed");
        return;
      }
      job.receipts.shift();
    }
  });
}

/**
 * D.handle: true when the text was about a duel (it is then answered here),
 * false when it was not. `approved` marks a soul authority decision that
 * accepted the duel capability.
 */
export async function handleDuel(
  ctx: AdapterContext,
  player: PlayerRef,
  bot: PlayerRef,
  text: string,
  id: string,
  approved = false,
  env: Record<string, string | undefined> = process.env,
): Promise<boolean> {
  if (!isDuelRelated(text)) return false;
  if (authorityEnabled(bot.guid, env) && !approved) {
    return handleAuthority(ctx, { player, bot, message: text, channel: "whisper", decision_id: id });
  }
  attend(ctx, bot.guid, 120);
  if (!isDuelRequest(text)) {
    whisper(ctx, bot.guid, player.guid, DUEL_LINES.guidance);
    return true;
  }
  if (env.AI_MMO_SOUL_DUEL_ENABLED !== "1") {
    whisper(ctx, bot.guid, player.guid, DUEL_LINES.disabled);
    return true;
  }
  const jobs = active(ctx);
  if (jobs.has(bot.guid)) {
    whisper(ctx, bot.guid, player.guid, DUEL_LINES.busy);
    return true;
  }
  // The eligibility read is a native observation; nothing is reserved until it passed.
  const auth = await readAuthority(ctx, bot, player);
  if (jobs.has(bot.guid)) {
    whisper(ctx, bot.guid, player.guid, DUEL_LINES.busy);
    return true;
  }
  if (!eligible(auth)) {
    whisper(ctx, bot.guid, player.guid, DUEL_LINES.ineligible);
    return true;
  }
  const job: DuelJob = {
    id, player: capture(player), bot: capture(bot), state: "claiming", receipts: [], sending: false, receiptFailed: false,
  };
  jobs.set(bot.guid, job);
  ctx.background("soul-duel-limit", async (bg) => {
    await bg.sleep(DUEL_JOB_LIMIT_MS);
    if (jobs.get(job.bot.guid) !== job) return;
    jobs.delete(job.bot.guid);
    const live = actors(bg, job);
    if (live) release(bg, live.bot.guid);
    if (job.state !== "claiming") receipt(bg, job, "indeterminate");
  });
  ctx.background("soul-duel-claim", (bg) => claim(bg, job));
  return true;
}

async function claim(ctx: AdapterContext, job: DuelJob): Promise<void> {
  const jobs = active(ctx);
  let res: { status: number; json: Record<string, unknown> | null };
  try {
    res = await callRoute(featureRoutes.playerbot, "/duel/claim", {
      intent_id: job.id, character_guid: job.bot.guid, player_guid: job.player.guid,
    });
  } catch {
    res = { status: 0, json: null };
  }
  const live = actors(ctx, job);
  if (jobs.get(job.bot.guid) !== job || job.state !== "claiming") return;
  if (res.status < 200 || res.status >= 300 || res.json?.dispatch !== true) {
    jobs.delete(job.bot.guid);
    if (live) whisper(ctx, live.bot.guid, live.player.guid, DUEL_LINES.unclaimed);
    return;
  }
  job.state = "claimed";
  const auth = live ? await readAuthority(ctx, live.bot, live.player) : null;
  const current = actors(ctx, job);
  if (!current || !eligible(auth) || jobs.get(job.bot.guid) !== job) {
    receipt(ctx, job, "indeterminate");
    if (jobs.get(job.bot.guid) === job) jobs.delete(job.bot.guid);
    return;
  }
  attend(ctx, current.bot.guid, 600);
  // The engine casts Duel and the client asks the human to accept. The cast
  // attempt is not a request receipt; duel.event `requested` is.
  ctx.emit(
    { kind: "bot.duel_challenge", bot: current.bot.guid, target: current.player.guid, decision_id: job.id },
    { onResult() {} },
  );
  ctx.background("soul-duel-request-wait", async (bg) => {
    await bg.sleep(DUEL_REQUEST_WAIT_MS);
    if (jobs.get(job.bot.guid) !== job || job.state !== "claimed") return;
    receipt(bg, job, "indeterminate");
    jobs.delete(job.bot.guid);
    const p = actors(bg, job);
    if (p) {
      release(bg, p.bot.guid);
      whisper(bg, p.bot.guid, p.player.guid, DUEL_LINES.no_request);
    }
  });
}

function match(ctx: AdapterContext, a: PlayerRef, b: PlayerRef): { job: DuelJob; player: PlayerRef; bot: PlayerRef } | null {
  const jobs = active(ctx);
  const job = jobs.get(a.guid) ?? jobs.get(b.guid);
  if (!job) return null;
  const live = actors(ctx, job);
  if (!live) return null;
  const { player, bot } = live;
  if ((player.guid === a.guid && bot.guid === b.guid) || (player.guid === b.guid && bot.guid === a.guid)) {
    return { job, player, bot };
  }
  return null;
}

/** Native duel events (OnDuelRequest / OnDuelStart / OnDuelEnd) drive the job. */
export function onDuelEvent(ctx: AdapterContext, event: EventOf<"duel.event">): void {
  switch (event.phase) {
    case "requested": {
      const m = match(ctx, event.target, event.challenger);
      if (!m || event.challenger.guid !== m.bot.guid || m.job.state !== "claimed") return;
      m.job.state = "requested";
      receipt(ctx, m.job, "requested");
      whisper(ctx, m.bot.guid, m.player.guid, DUEL_LINES.requested);
      return;
    }
    case "started": {
      const m = match(ctx, event.challenger, event.target);
      if (!m || m.job.state !== "requested") return;
      m.job.state = "started";
      attend(ctx, m.bot.guid, 600);
      receipt(ctx, m.job, "started");
      whisper(ctx, m.bot.guid, m.player.guid, DUEL_LINES.started);
      return;
    }
    case "ended": {
      const m = match(ctx, event.challenger, event.target);
      if (!m) return;
      const done = m.job.state === "started" && (event.end_type === "won" || event.end_type === "fled");
      const state: Receipt = done ? "completed" : "interrupted";
      receipt(ctx, m.job, state);
      active(ctx).delete(m.job.bot.guid);
      release(ctx, m.bot.guid);
      whisper(ctx, m.bot.guid, m.player.guid, done ? DUEL_LINES.completed : DUEL_LINES.interrupted);
      return;
    }
  }
}
