// Grounded party, raid and battleground coordination for mapped souls (F4).
//
// The Forever-side home of lua/scripts/06_playerbot_coordination.lua, ported
// decision for decision. Chat is perception, not proof: known tactical phrases
// compile to the closed command set in coordination-classify.ts; every
// addressed mapped soul is considered, a bounded cohort acts and one soul
// answers. With AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED=1 each soul consents
// independently through the soul authority (decide -> claim -> receipt) before
// anything is dispatched. The engine owns the reflexes: native eligibility and
// bindings (coordination_context reader), dispatch (bot.coordinate),
// completion polling (12 x 500 ms -> coordination.outcome), and native witness
// polling (94 x 500 ms -> coordination.witness); this side persists receipts
// and forwards witnesses to the same authority routes 3.3.5 posts to.
//
// 3.3.5 keeps its Lua orchestration: its adapter never hands "coordination" to
// the sidecar, so this controller stays idle there.

import { randomUUID } from "node:crypto";
import { soulForBot } from "../bot-souls.ts";
import {
  ACTIONS,
  AB_OBJECTIVES,
  REPLIES,
  classify,
  commandFor,
  conversational,
  isRelativeKind,
  normalize,
  questReply,
  type CoordinationChannel,
  type Intent,
  type IntentKind,
} from "../coordination-classify.ts";
import { featureRoutes } from "../feature-routes.ts";
import { groupContext, observeGroup, type GroupScope } from "../group-chat.ts";
import type { EventOf, PlayerRef } from "../protocol.ts";
import { callRoute, type AdapterContext, type Controller } from "../runtime.ts";
import { AdapterActionError, observe, sessionOf } from "../v2.ts";

export const MAX_READERS = 40;
export const MAX_ACTORS = 8;
const CONSENT_MS = 45_000;
const REPLY_COOLDOWN_MS = 15_000;
const SCOPE_COOLDOWN_MS = 8_000;
const CONSENSUS_MS = 30_000;
const ACK_TTL_MS = 10_000;

const CHANNELS = new Set<string>(["party", "raid", "battleground"]);

// ---------- engine observation ----------------------------------------------

export interface MemberFacts {
  guid: number;
  name: string;
  online: boolean;
  map: number;
  instance: number;
  in_combat: boolean;
  is_bot: boolean;
  tank: boolean;
}

/** The coordination_context reader (AiSoulCoordination.cpp; Lua adapter for tests). */
export interface CoordinationContext {
  observed_at_ms: number;
  /** The body is in the engine's soul cohort (3.3.5: the fixed100 selection). */
  scoped: boolean;
  /** Native relative-action binding for params.command, when it can be captured. */
  binding?: { snapshot: string; observed_at_ms: number } | null;
  bot: {
    guid: number; name: string; race: number; class: number; level: number;
    map: number; instance: number; team: number; alive: boolean; in_combat: boolean; moving: boolean;
    x: number; y: number; z: number; selection: number | null;
    role: "tank" | "healer" | "damage"; tank: boolean; in_battleground: boolean;
    quest_status?: number;
  };
  speaker: {
    guid: number; online: boolean; map: number; instance: number; in_combat: boolean;
    selection: number | null; distance: number | null; is_leader: boolean; same_group: boolean;
  };
  group: {
    leader: number; member_count: number; raid: boolean; battleground: boolean;
    speaker_in_dungeon: boolean; members: MemberFacts[];
  } | null;
}

interface ChatObservation {
  bots?: { guid: number; name?: string; generation: number; battleground: boolean }[];
  leader_chat?: boolean;
  team?: number;
  leader?: number;
}

function generationOf(ctx: AdapterContext, guid: number, known?: Map<number, number>): number | null {
  return known?.get(guid) ?? sessionOf(ctx, guid)?.generation ?? null;
}

async function readContext(
  ctx: AdapterContext,
  bot: number,
  generation: number | null,
  speaker: number,
  extra: { command?: string | null; quest_id?: number } = {},
): Promise<CoordinationContext | null> {
  if (generation === null) return null;
  try {
    const data = await observe(ctx, bot, generation, ["coordination_context"], {
      speaker,
      ...(extra.command ? { command: extra.command } : {}),
      ...(extra.quest_id ? { quest_id: extra.quest_id } : {}),
    });
    return (data.coordination_context as unknown as CoordinationContext) ?? null;
  } catch (err) {
    if (!(err instanceof AdapterActionError)) throw err;
    return null;
  }
}

// ---------- per-core state ---------------------------------------------------

interface ConsentJob {
  phase: "deciding" | "decided" | "claiming" | "consumed";
  expires: number;
}

interface OutcomeContext {
  channel: CoordinationChannel;
  intent: IntentKind;
  objective: string | null;
  readers: number;
  actors: number;
  speakerIsBot: boolean;
  at: number;
}

interface CoordState {
  lastScope: Map<string, number>;
  lastReply: Map<string, number>;
  consensus: Map<string, { at: number; seen: Set<number> }>;
  cursor: Map<string, number>;
  consent: Map<number, ConsentJob>;
  outcomes: Map<string, OutcomeContext>;
}

function state(ctx: AdapterContext): CoordState {
  return ctx.state<CoordState>("coordination", () => ({
    lastScope: new Map(), lastReply: new Map(), consensus: new Map(), cursor: new Map(),
    consent: new Map(), outcomes: new Map(),
  }));
}

export function soulControlled(): boolean {
  return process.env.AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED === "1";
}

/** AI_MMO.soul_progress.describe: wired by the family that ports 07_soul_progress. */
export type ActivityDescriber = (ctx: AdapterContext, characterGuid: number) => Promise<string | null> | string | null;
let describer: ActivityDescriber | null = null;
export function setActivityDescriber(fn: ActivityDescriber | null): void {
  describer = fn;
}
async function describe(ctx: AdapterContext, guid: number): Promise<string> {
  if (!describer) return "";
  try {
    const text = await describer(ctx, guid);
    return typeof text === "string" ? text : "";
  } catch {
    return "";
  }
}

// ---------- helpers ----------------------------------------------------------

/** Lua tostring() for snapshot fields. */
function str(v: unknown): string {
  return v === null || v === undefined ? "nil" : String(v);
}

function groupScopeKey(channel: string, speakerMap: number, speakerInstance: number, leader: number): string {
  return [channel, speakerMap, speakerInstance, leader].join(":");
}

function scopeOf(c: CoordinationContext): GroupScope | null {
  if (!c.group) return null;
  return { team: c.bot.team, map: c.bot.map, instance: c.bot.instance, leader: c.group.leader };
}

function presentIn(c: CoordinationContext) {
  return (speaker: number) => {
    if (!c.group) return false;
    if (speaker === c.bot.guid) return true;
    const m = c.group.members.find((x) => x.guid === speaker);
    return !!m && m.online && m.map === c.bot.map && m.instance === c.bot.instance;
  };
}

function colocatedAudience(c: CoordinationContext): number[] {
  return (c.group?.members ?? []).filter((m) => m.online && m.map === c.bot.map && m.instance === c.bot.instance).map((m) => m.guid);
}

interface Position {
  map: number; instance: number; combat: boolean; target: number | null;
  x: number; y: number; z: number;
}

function positionOf(c: CoordinationContext): Position {
  return { map: c.bot.map, instance: c.bot.instance, combat: c.bot.in_combat, target: c.bot.selection,
    x: c.bot.x, y: c.bot.y, z: c.bot.z };
}

function moved(a: Position, b: Position): boolean {
  if (a.map !== b.map || a.instance !== b.instance) return true;
  const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
  return dx * dx + dy * dy + dz * dz >= 4;
}

function sendGroupLine(
  ctx: AdapterContext,
  bot: { guid: number; name: string },
  channel: CoordinationChannel,
  text: string,
  members: readonly number[] | null,
  scope: GroupScope | null,
  audience: readonly number[],
): void {
  ctx.emit({ kind: "bot.group_chat", bot: bot.guid, channel, text: text.slice(0, 500), ...(members ? { members: [...members] } : {}) });
  if (scope) observeGroup(ctx, bot, text, channel, scope, audience, true);
}

interface PersistArgs {
  bot: number;
  speaker: number;
  channel: CoordinationChannel;
  intent: IntentKind;
  command: string | null;
  outcome: "issued" | "completed" | "rejected" | "timeout";
  id: string;
  before: Position;
  after: Position | null;
  readers: number;
  actors: number;
  speakerIsBot: boolean;
  objective?: string | null;
  target?: number | null;
}

/** persist(): one receipt per native observation, never an action authorization. */
async function persist(p: PersistArgs): Promise<void> {
  const state = p.after ?? p.before;
  try {
    await callRoute(featureRoutes.playerbot, "/coordination-event", {
      character_guid: p.bot, speaker_guid: p.speaker, correlation_id: p.id, channel: p.channel,
      intent: p.intent, objective: p.objective ?? null, command: p.command, outcome: p.outcome,
      reader_count: Math.max(1, Math.min(MAX_READERS, p.readers)), actor_count: Math.max(1, Math.min(MAX_ACTORS, p.actors)),
      speaker_is_playerbot: p.speakerIsBot,
      map_id: state.map, instance_id: state.instance,
      moved: p.after ? moved(p.before, p.after) : false,
      in_combat: state.combat,
      target_guid: p.target ?? (p.after ? p.after.target : p.before.target),
    });
  } catch (err) {
    console.error("[coordination] receipt persist failed:", err);
  }
}

async function authority<T = Record<string, unknown>>(path: string, body: unknown): Promise<{ status: number; json: T | null }> {
  try {
    return await callRoute<T>(featureRoutes.soulAuthority, path, body);
  } catch (err) {
    console.error(`[coordination] authority ${path} failed:`, err);
    return { status: 0, json: null };
  }
}

// ---------- the callout ------------------------------------------------------

interface Callout {
  speaker: PlayerRef;
  speakerIsBot: boolean;
  channel: CoordinationChannel;
  text: string;
  members: number[];
  audience: number[];
  generations: Map<number, number>;
  names: Map<number, string>;
  scope: GroupScope | null;
  scopeKey: string;
}

function ref(call: Callout, guid: number): { guid: number; name: string } {
  return { guid, name: call.names.get(guid) ?? String(guid) };
}

/** issue(): dispatch one closed command; the engine reports issued/rejected, then completed/timeout. */
function issue(
  ctx: AdapterContext,
  call: Callout,
  bot: number,
  intent: Intent,
  readers: number,
  actors: number,
  reply: string | null,
  decisionId?: string,
  nativeBinding?: { snapshot: string; observed_at_ms: number } | null,
  bindingRequired = false,
  expiresAt?: number | null,
): Promise<boolean> {
  const command = intent.kind === "battleground_tactics" && intent.objective
    ? AB_OBJECTIVES[intent.objective] : ACTIONS[intent.kind] ?? null;
  const id = decisionId ?? randomUUID();
  const s = state(ctx);
  s.outcomes.set(id, { channel: call.channel, intent: intent.kind, objective: intent.objective ?? null,
    readers, actors, speakerIsBot: call.speakerIsBot, at: ctx.now() });
  return new Promise<boolean>((resolve) => {
    ctx.emit({
      kind: "bot.coordinate",
      bot,
      speaker: call.speaker.guid,
      command: command ?? "none",
      intent: intent.kind,
      ...(intent.objective ? { objective: intent.objective } : {}),
      correlation_id: id,
      ...(decisionId ? { decision_id: decisionId } : {}),
      ...(bindingRequired ? { binding_required: true } : {}),
      ...(nativeBinding ? { binding: { snapshot: nativeBinding.snapshot, observed_at_ms: nativeBinding.observed_at_ms } } : {}),
      ...(typeof expiresAt === "number" ? { expires_at_ms: expiresAt } : {}),
    }, {
      ttl_ms: ACK_TTL_MS,
      onResult(result, rctx) {
        const invoked = result.ok === true;
        if (invoked && reply) {
          sendGroupLine(rctx, ref(call, bot), call.channel, reply, call.members, call.scope, call.audience);
        }
        resolve(invoked);
      },
      onExpire() {
        resolve(false);
      },
    });
  });
}

/** consent_snapshot(): the exact native facts a soul approves; recomputed before claim and dispatch. */
async function consentSnapshot(
  ctx: AdapterContext,
  call: Callout,
  bot: number,
  intent: Intent | null,
): Promise<{ snapshot: string; facts: CoordinationContext; binding: { snapshot: string; observed_at_ms: number } | null; required: boolean } | null> {
  const relative = !!intent && (intent.kind === "attack_leader_target" || intent.kind === "follow_leader");
  // The binding command is fixed by the intent (both relative commands ignore the map).
  const relativeCommand = relative ? ACTIONS[intent!.kind]! : null;
  const facts = await readContext(ctx, bot, generationOf(ctx, bot, call.generations), call.speaker.guid, {
    command: relativeCommand, quest_id: intent?.quest_id,
  });
  if (!facts || !facts.group || !facts.speaker.online || !facts.speaker.same_group || !facts.bot.alive) return null;
  if (!(await eligibleReader(ctx, facts, call.channel))) return null;
  const ids = facts.group.members.filter((m) => m.online).map((m) => m.guid).sort((a, b) => a - b);
  if (ids.length > MAX_READERS) return null;
  let binding: { snapshot: string; observed_at_ms: number } | null = null;
  let required = false;
  if (relative) {
    // Native code, not an inferred mapping, identifies outside-cohort actors:
    // they keep their existing path and never widen the cohort adapter.
    if (facts.scoped === false) required = false;
    else {
      required = true;
      const b = facts.binding;
      if (b && typeof b.snapshot === "string" && b.snapshot !== "" && typeof b.observed_at_ms === "number") binding = b;
    }
  }
  const command = intent ? commandFor(intent, facts.bot.map) : null;
  const snapshot = [
    groupScopeKey(call.channel, facts.speaker.map, facts.speaker.instance, facts.group.leader),
    bot, call.speaker.guid, facts.bot.map, facts.bot.instance, str(facts.speaker.is_leader),
    str(intent && intent.kind === "follow_leader" ? call.speaker.guid : facts.speaker.selection), "0",
    facts.bot.role, str(intent?.kind), str(intent?.objective), str(intent?.quest_id), str(command),
    intent?.quest_id ? str(facts.bot.quest_status ?? 0) : "",
    ids.join(","),
    required ? (binding ? binding.snapshot : "native_relative_action_unavailable") : "",
  ].join("|");
  return { snapshot, facts, binding, required };
}

async function eligibleReader(ctx: AdapterContext, facts: CoordinationContext, channel: string): Promise<boolean> {
  if (!(await soulForBot(ctx, facts.bot.guid))) return false;
  if (channel === "battleground") {
    return facts.bot.in_battleground && facts.bot.map === facts.speaker.map && facts.bot.instance === facts.speaker.instance;
  }
  return true;
}

/** seek_consent(): one soul independently decides; neither a leader nor peers grant consent. */
async function seekConsent(
  ctx: AdapterContext,
  call: Callout,
  bot: number,
  offer: (facts: CoordinationContext) => Intent | null,
  readers: number,
  actors: number,
  reply: boolean,
  observedIntent: Intent,
  message: string,
): Promise<void> {
  const s = state(ctx);
  const key = bot;
  const existing = s.consent.get(key);
  if (existing && existing.expires > ctx.now()) return;
  const job: ConsentJob = { phase: "deciding", expires: ctx.now() + CONSENT_MS };
  s.consent.set(key, job);
  const finish = () => { if (s.consent.get(key) === job) s.consent.delete(key); };
  const timer = setTimeout(finish, CONSENT_MS);
  timer.unref?.();
  try {
    // Offered intent depends on native facts (quest log, tank role) read once.
    const probe = await readContext(ctx, bot, generationOf(ctx, bot, call.generations), call.speaker.guid,
      { quest_id: observedIntent.quest_id });
    if (!probe) { finish(); return; }
    const intent = offer(probe);
    const evidenceIntent = intent ?? observedIntent;
    const first = await consentSnapshot(ctx, call, bot, evidenceIntent);
    if (!first || s.consent.get(key) !== job) { finish(); return; }
    const { snapshot, facts, binding: nativeBinding, required: bindingRequired } = first;
    const id = randomUUID();
    const current = async () => {
      if (s.consent.get(key) !== job || ctx.now() >= job.expires) return null;
      const fresh = await consentSnapshot(ctx, call, bot, evidenceIntent);
      if (!fresh || fresh.snapshot !== snapshot) return null;
      return fresh.facts;
    };
    const speak = (f: CoordinationContext, line: string) => {
      if (!reply) return;
      sendGroupLine(ctx, f.bot, call.channel, line, onlineMembers(f), scopeOf(f), colocatedAudience(f));
      void authority("/delivery", { decision_id: id, character_guid: key, player_guid: call.speaker.guid, outcome: "unknown" });
    };
    const command = intent ? commandFor(intent, facts.bot.map) : null;
    const executable = !!intent && (!bindingRequired || nativeBinding !== null) &&
      (command !== null || (intent.kind === "tank_lead" && facts.bot.tank));
    const description = executable
      ? `Attempt one ${intent!.kind} proposal${intent!.objective ? " at " + intent!.objective : ""}. Exact native command: ${
          command ?? "transfer leadership to this verified tank"}. Native eligibility will be rechecked.`
      : null;
    const questFact = observedIntent.quest_id
      ? `. Native quest ${observedIntent.quest_id} log status: ${str(probe.bot.quest_status ?? 0)} (0 absent, 1 ready for reward, 3 incomplete, 5 failed, 6 rewarded).`
      : "";
    const context = (`Observed group proposal. Your role: ${facts.bot.role}. Speaker is a ${call.speaker.is_bot ? "playerbot" : "human"}` +
      `${questFact}. This is not an instruction to accept. ${await describe(ctx, bot)}`).slice(0, 4000);
    const decided = await authority<{ choice?: string; action?: string; say?: string }>("/decide", {
      decision_id: id, character_guid: key, player_guid: call.speaker.guid, channel: call.channel, message,
      snapshot, context, options: description ? [{ action: "coordinate", description }] : [],
    });
    if (s.consent.get(key) !== job || job.phase !== "deciding") return;
    job.phase = "decided";
    const b = await current();
    if (!b || decided.status !== 200 || !decided.json) { finish(); return; }
    const choice = decided.json.choice, action = decided.json.action, line = decided.json.say;
    if (!line) { finish(); return; }
    if (choice !== "accept") { speak(b, line); finish(); return; }
    if (!executable || action !== "coordinate") { finish(); return; }
    job.phase = "claiming";
    const claimed = await authority<{ action?: string; expires_at_ms?: number }>("/claim", {
      decision_id: id, character_guid: key, player_guid: call.speaker.guid, snapshot,
    });
    if (s.consent.get(key) !== job || job.phase !== "claiming") return;
    job.phase = "consumed";
    const live = await current();
    if (!live || claimed.status !== 200 || !claimed.json || claimed.json.action !== "coordinate") { finish(); return; }
    let issued = false;
    try {
      if (intent!.kind === "tank_lead") {
        issued = await transferTankLead(ctx, call, live, readers, bot) === true;
      } else {
        const expiresAt = typeof claimed.json.expires_at_ms === "number" ? claimed.json.expires_at_ms : null;
        issued = await issue(ctx, call, bot, intent!, readers, actors, null, id, nativeBinding, bindingRequired, expiresAt);
      }
    } catch (err) {
      console.error("[coordination] dispatch failed:", err);
      issued = false;
    }
    await authority("/receipt", { decision_id: id, character_guid: key, player_guid: call.speaker.guid,
      outcome: issued ? "issued" : "rejected" });
    if (issued) speak(live, line);
    finish();
  } catch (err) {
    finish();
    throw err;
  }
}

function onlineMembers(f: CoordinationContext): number[] {
  return (f.group?.members ?? []).filter((m) => m.online).map((m) => m.guid);
}

/** transfer_tank_lead(): only a verified, colocated, out-of-combat dungeon party hands lead to its one tank. */
async function transferTankLead(
  ctx: AdapterContext,
  call: Callout,
  witness: CoordinationContext,
  readers: number,
  approvedTank: number | null,
): Promise<boolean | undefined> {
  const reject = async (text: string) => {
    if (approvedTank !== null) return;
    await persist({ bot: witness.bot.guid, speaker: call.speaker.guid, channel: call.channel, intent: "tank_lead",
      command: null, outcome: "rejected", id: randomUUID(), before: positionOf(witness), after: null, readers, actors: 1,
      speakerIsBot: call.speakerIsBot });
    sendGroupLine(ctx, witness.bot, call.channel, text, call.members, call.scope, call.audience);
  };
  const group = witness.group;
  if (call.channel !== "party") return void await reject("tank lead only works in dungeon party chat");
  if (call.speaker.is_bot) return void await reject("the human party leader has to hand off lead");
  if (!group || !witness.speaker.is_leader) return void await reject("only the current party leader can hand off lead");
  const online = group.members.filter((m) => m.online);
  const count = group.member_count;
  if (count < 2 || count > 5 || online.length !== count) return void await reject("the whole party needs to be online before i take lead");
  if (group.raid || group.battleground) return void await reject("tank lead is limited to dungeon parties");
  if (!group.speaker_in_dungeon) return void await reject("hand off lead after the full party enters the dungeon");
  const tanks: MemberFacts[] = [];
  for (const m of online) {
    const colocated = m.map === witness.speaker.map && m.instance === witness.speaker.instance;
    if (!colocated || m.in_combat) {
      return void await reject(m.in_combat ? "wait until the party is out of combat to hand off lead"
        : "the whole party needs to be together inside the dungeon");
    }
    if (m.is_bot && m.tank && await soulForBot(ctx, m.guid)) tanks.push(m);
  }
  if (tanks.length !== 1) {
    return void await reject(tanks.length === 0 ? "i can't verify a tank in this party" : "more than one tank is eligible - name who should lead");
  }
  const tank = tanks[0]!;
  if (approvedTank !== null && tank.guid !== approvedTank) return false;
  const id = randomUUID();
  const result = await new Promise<{ ok: boolean; data: Record<string, unknown> }>((resolve) => {
    ctx.emit({
      kind: "group.set_leader",
      group_of: call.speaker.guid,
      leader: tank.guid,
      require: {
        speaker_leader: call.speaker.guid, map: witness.speaker.map, instance: witness.speaker.instance,
        members: online.map((m) => m.guid).sort((a, b) => a - b), dungeon: true, max_members: 5,
      },
    }, {
      ttl_ms: ACK_TTL_MS,
      onResult(r) { resolve({ ok: r.ok, data: (r.data ?? {}) as Record<string, unknown> }); },
      onExpire() { resolve({ ok: false, data: {} }); },
    });
  });
  const toPos = (v: unknown): Position | null => {
    const o = v as Record<string, unknown> | undefined;
    if (!o || typeof o.map !== "number") return null;
    return { map: o.map as number, instance: Number(o.instance ?? 0), combat: o.in_combat === true,
      target: typeof o.selection === "number" ? o.selection : null,
      x: Number(o.x ?? 0), y: Number(o.y ?? 0), z: Number(o.z ?? 0) };
  };
  const before = toPos(result.data.before) ?? { map: tank.map, instance: tank.instance, combat: tank.in_combat, target: null, x: 0, y: 0, z: 0 };
  const after = toPos(result.data.after);
  const changed = result.data.changed === true;
  const observed = result.ok && result.data.observed === true;
  await persist({ bot: tank.guid, speaker: call.speaker.guid, channel: call.channel, intent: "tank_lead",
    command: "group.SetLeader", outcome: "issued", id, before, after: null, readers, actors: 1,
    speakerIsBot: call.speakerIsBot, target: tank.guid });
  await persist({ bot: tank.guid, speaker: call.speaker.guid, channel: call.channel, intent: "tank_lead",
    command: changed ? "group.SetLeader" : null, outcome: observed ? "completed" : "rejected", id, before,
    after: after ?? before, readers, actors: 1, speakerIsBot: call.speakerIsBot, target: tank.guid });
  if (approvedTank !== null) return observed;
  if (observed) {
    sendGroupLine(ctx, { guid: tank.guid, name: tank.name }, call.channel,
      `lead transferred to ${tank.name} - /follow ${tank.name}`, call.members, call.scope, call.audience);
  } else {
    sendGroupLine(ctx, witness.bot, call.channel, "lead didn't transfer - staying on the current leader",
      call.members, call.scope, call.audience);
  }
  return undefined;
}

/** compose_group_reply(): one rotating soul answers a group question; prose never becomes a command. */
async function composeGroupReply(ctx: AdapterContext, call: Callout, readers: number[], trustedHint = ""): Promise<void> {
  const s = state(ctx);
  const groupKey = call.scope ? `${call.channel}:${call.scopeKey}` : `${call.channel}:${call.speaker.guid}`;
  if ((s.lastReply.get(groupKey) ?? 0) > ctx.now()) return;
  const candidates = readers.filter((g) => g !== call.speaker.guid).sort((a, b) => a - b);
  if (candidates.length === 0) return;
  const cursor = ((s.cursor.get(groupKey) ?? 0) % candidates.length) + 1;
  s.cursor.set(groupKey, cursor);
  const responder = candidates[cursor - 1];
  if (responder === undefined) return;
  s.lastReply.set(groupKey, ctx.now() + REPLY_COOLDOWN_MS);
  const generation = generationOf(ctx, responder, call.generations);
  ctx.background("coordination-reply", async (bg) => {
    const facts = await readContext(bg, responder, generation, call.speaker.guid);
    const soulId = await soulForBot(bg, responder);
    if (!facts || !soulId) return;
    const activity = (await describe(bg, responder)).slice(0, 800) || undefined;
    const scope = scopeOf(facts);
    const res = await callRoute<{ say?: string }>(featureRoutes.playerbot, "/chat", {
      soul_id: soulId, character_guid: responder, char_name: facts.bot.name, char_race: facts.bot.race,
      char_class: facts.bot.class, char_level: Math.max(1, facts.bot.level), channel: call.channel, original_msg: call.text,
      context_lines: scope ? groupContext(bg, responder, call.channel, scope, presentIn(facts)) : [],
      ...(activity ? { activity_context: activity } : {}),
      hint: (`Native group facts for this soul: role=${facts.bot.role} map=${facts.bot.map} instance=${facts.bot.instance} ` +
        `members=${call.members.length} in_combat=${String(facts.bot.in_combat)}. ${trustedHint} ` +
        "A suggested tactic is a proposal, not a completed action.").slice(0, 400),
    });
    if (res.status < 200 || res.status >= 300 || !res.json) return;
    // Re-resolve the responder after the model call; only its current group hears it.
    const now = await readContext(bg, responder, generation, call.speaker.guid);
    if (!now || !now.group || now.group.members.filter((m) => m.online).length === 0) return;
    const line = typeof res.json.say === "string" ? res.json.say : "";
    if (!line) return;
    // Model output is dialogue only. Never feed generated prose back into the
    // native command classifier: that would let an untrusted chat prompt borrow
    // the responder's group-leader authority.
    sendGroupLine(bg, now.bot, call.channel, line, null, scopeOf(now), colocatedAudience(now));
  });
}

async function handleGroupChat(ctx: AdapterContext, event: EventOf<"player.chat">): Promise<void> {
  if (!CHANNELS.has(event.channel)) return;
  const channel = event.channel as CoordinationChannel;
  const message = event.text;
  if (typeof message !== "string" || message.length === 0 || message.length > 500) return;
  const members = event.members ?? [];
  if (members.length === 0) return;
  const obs = (event.chat_observation ?? {}) as ChatObservation;
  const scopeParts = (event.scope ?? "").split(":").map(Number);
  const scope: GroupScope | null = scopeParts.length === 3 && scopeParts.every(Number.isSafeInteger)
    ? { team: Number(obs.team ?? event.player.team ?? 0), map: scopeParts[0]!, instance: scopeParts[1]!, leader: scopeParts[2]! }
    : null;
  const generations = new Map<number, number>();
  const names = new Map<number, string>();
  for (const b of obs.bots ?? []) {
    generations.set(b.guid, b.generation);
    if (b.name) names.set(b.guid, b.name);
  }
  names.set(event.player.guid, event.player.name);
  const speakerIsBot = event.player.is_bot && !!(await soulForBot(ctx, event.player.guid));
  const call: Callout = {
    speaker: event.player, speakerIsBot, channel, text: message, members, audience: event.audience ?? members,
    generations, names, scope, scopeKey: event.scope ?? "",
  };
  if (scope) observeGroup(ctx, event.player, message, channel, scope, call.audience, false);
  const intent = classify(message, channel);

  // eligible_reader: a live mapped soul; in a battleground also in the speaker's match.
  const readers: number[] = [];
  for (const b of obs.bots ?? []) {
    if (readers.length >= MAX_READERS) break;
    if (channel === "battleground" && !b.battleground) continue;
    if (await soulForBot(ctx, b.guid)) readers.push(b.guid);
  }

  if (!intent) {
    if (conversational(message)) await composeGroupReply(ctx, call, readers);
    return;
  }
  if (readers.length === 0) return;

  const s = state(ctx);
  const leader = event.speaker_is_leader === true || obs.leader_chat === true;
  if (speakerIsBot && !leader) {
    const key = `${channel}:${call.scopeKey}:${intent.kind}:${intent.objective ?? ""}`;
    let bucket = s.consensus.get(key) ?? { at: ctx.now(), seen: new Set<number>() };
    if (ctx.now() - bucket.at > CONSENSUS_MS) bucket = { at: ctx.now(), seen: new Set<number>() };
    bucket.seen.add(event.player.guid);
    s.consensus.set(key, bucket);
    if (bucket.seen.size < 2) return;
  } else if (!leader && channel !== "battleground") {
    return;
  }
  const limit = leader ? MAX_ACTORS : Math.min(4, MAX_ACTORS);
  const bots: number[] = [];
  for (const b of readers) if (b !== event.player.guid && bots.length < limit) bots.push(b);
  if (bots.length === 0) return;
  bots.sort((a, b) => a - b);

  const kind = intent.kind;
  if (soulControlled()) {
    // Classification discovers candidates only. Each soul independently decides.
    if (isRelativeKind(kind) && !leader) return;
    const scopeKey = `${channel}:${kind}:${event.player.guid}`;
    if ((s.lastScope.get(scopeKey) ?? 0) > ctx.now()) return;
    s.lastScope.set(scopeKey, ctx.now() + SCOPE_COOLDOWN_MS);
    bots.forEach((bot, index) => {
      const offer = (facts: CoordinationContext): Intent | null => {
        if (kind === "quest_help") {
          const [allowed] = questReply(facts.bot.quest_status ?? 0);
          return allowed && leader ? { kind: allowed, quest_id: intent.quest_id } : null;
        }
        if (kind === "tank_lead" && !facts.bot.tank) return null;
        return intent;
      };
      ctx.background("coordination-consent", (bg) =>
        seekConsent(bg, call, bot, offer, readers.length, bots.length, index === 0, intent, message));
    });
    return;
  }

  const first = bots[0]!;
  if (kind === "tank_lead") {
    ctx.background("coordination-tank-lead", async (bg) => {
      const witness = await readContext(bg, first, generationOf(bg, first, generations), event.player.guid);
      if (witness) await transferTankLead(bg, call, witness, readers.length, null);
    });
    return;
  }
  if (kind === "quest_link_required") {
    sendGroupLine(ctx, ref(call, first), channel, "link the quest so i can check my log", members, scope, call.audience);
    return;
  }
  if (kind === "dungeon_ready") {
    await composeGroupReply(ctx, call, readers, leader
      ? "The speaker is the native party leader. Do not claim the party is queued or inside a dungeon unless the facts say so; if not queued, say the leader still needs to submit Dungeon Finder."
      : "The speaker is not the native party leader. Do not claim you can queue the party; say the leader must decide and submit it.");
    return;
  }
  if (kind === "quest_help") {
    ctx.background("coordination-quest-help", async (bg) => {
      let firstReply: string | null = null;
      let eligible = 0;
      for (const bot of bots) {
        const facts = await readContext(bg, bot, generationOf(bg, bot, generations), event.player.guid, { quest_id: intent.quest_id });
        if (!facts) continue;
        const [botKind, botReply] = questReply(facts.bot.quest_status ?? 0);
        if (firstReply === null) firstReply = botReply;
        if (botKind) {
          eligible++;
          void issue(bg, call, bot, { kind: botKind }, readers.length, bots.length, null);
        } else {
          await persist({ bot, speaker: event.player.guid, channel, intent: "quest_help", command: null, outcome: "rejected",
            id: randomUUID(), before: positionOf(facts), after: null, readers: readers.length, actors: bots.length, speakerIsBot });
        }
      }
      sendGroupLine(bg, ref(call, first), channel, firstReply ??
        (eligible > 0 ? "i have that quest too - trying to follow lead" : "i can't take that quest right now"), members, scope, call.audience);
    });
    return;
  }
  if (isRelativeKind(kind) && !leader) return;

  const scopeKey = `${channel}:${kind}:${event.player.guid}`;
  if ((s.lastScope.get(scopeKey) ?? 0) > ctx.now()) return;
  s.lastScope.set(scopeKey, ctx.now() + SCOPE_COOLDOWN_MS);
  const choices = REPLIES[kind] ?? ["on it"];
  const reply = choices[first % choices.length]!;
  const results = bots.map((bot) => issue(ctx, call, bot, intent, readers.length, bots.length, null));
  ctx.background("coordination-reply-line", async (bg) => {
    const issued = (await Promise.all(results)).filter(Boolean).length;
    if (issued > 0) sendGroupLine(bg, ref(call, first), channel, reply, members, scope, call.audience);
    else if (intent.objective) sendGroupLine(bg, ref(call, first), channel, "can't route that objective in this battleground", members, scope, call.audience);
  });
}

/**
 * C.propose_to_bot(): another family offers one leader-relative callout to a
 * single soul (09_continuous_social_callout.lua). Returns whether a consent
 * request started.
 */
export async function proposeToBot(
  ctx: AdapterContext,
  bot: PlayerRef,
  speaker: PlayerRef,
  channel: CoordinationChannel,
  message: string,
): Promise<boolean> {
  if (!soulControlled() || bot.guid === speaker.guid || typeof message !== "string" || message.length === 0 || message.length > 500) return false;
  const intent = classify(message, channel);
  if (!intent || (intent.kind !== "follow_leader" && intent.kind !== "attack_leader_target")) return false;
  const s = state(ctx);
  const pending = s.consent.get(bot.guid);
  if (pending && pending.expires > ctx.now()) return false;
  const facts = await readContext(ctx, bot.guid, generationOf(ctx, bot.guid) ?? bot.generation ?? null, speaker.guid);
  if (!facts || !facts.group || !facts.speaker.same_group || !facts.speaker.is_leader || !(await eligibleReader(ctx, facts, channel))) return false;
  const members = facts.group.members.filter((m) => m.online).map((m) => m.guid);
  const call: Callout = {
    speaker, speakerIsBot: speaker.is_bot && !!(await soulForBot(ctx, speaker.guid)), channel, text: message, members,
    audience: colocatedAudience(facts), generations: new Map([[bot.guid, generationOf(ctx, bot.guid) ?? bot.generation ?? 0]]),
    names: new Map(facts.group.members.map((m) => [m.guid, m.name] as [number, string])),
    scope: scopeOf(facts), scopeKey: `${facts.bot.map}:${facts.bot.instance}:${facts.group.leader}`,
  };
  ctx.background("coordination-proposal", (bg) => seekConsent(bg, call, bot.guid, () => intent, 2, 1, true, intent, message));
  return true;
}

// ---------- engine reports ---------------------------------------------------

async function handleOutcome(ctx: AdapterContext, event: EventOf<"coordination.outcome">): Promise<void> {
  const s = state(ctx);
  const c = s.outcomes.get(event.correlation_id);
  if (!c) return;
  if (event.outcome === "completed" || event.outcome === "timeout" || event.outcome === "rejected") s.outcomes.delete(event.correlation_id);
  const position: Position = { map: event.map, instance: event.instance, combat: event.in_combat,
    target: event.target_guid ?? null, x: 0, y: 0, z: 0 };
  try {
    await callRoute(featureRoutes.playerbot, "/coordination-event", {
      character_guid: event.bot.guid, speaker_guid: event.speaker.guid, correlation_id: event.correlation_id,
      channel: c.channel, intent: c.intent, objective: c.objective, command: event.command || null,
      outcome: event.outcome, reader_count: Math.max(1, Math.min(MAX_READERS, c.readers)),
      actor_count: Math.max(1, Math.min(MAX_ACTORS, c.actors)), speaker_is_playerbot: c.speakerIsBot,
      map_id: position.map, instance_id: position.instance, moved: event.moved, in_combat: event.in_combat,
      target_guid: event.target_guid ?? null,
    });
  } catch (err) {
    console.error("[coordination] receipt persist failed:", err);
  }
  // Forget contexts whose engine never reported a terminal (body left the world).
  for (const [id, ctxOf] of s.outcomes) if (ctx.now() - ctxOf.at > 120_000) s.outcomes.delete(id);
}

/** The frozen native witness goes to the authority; transport failure retries the same receipt, never the action. */
async function handleWitness(ctx: AdapterContext, event: EventOf<"coordination.witness">): Promise<void> {
  const route = event.witness_kind === "attack" ? "/coordination-attack" : "/coordination-follow";
  const body = { decision_id: event.decision_id, character_guid: event.bot.guid, player_guid: event.peer.guid,
    native_witness: event.native_witness };
  for (let attempt = 1; attempt <= 4; attempt++) {
    const res = await authority(route, body);
    if (res.status === 200 || res.status === 409) return;
    if (attempt < 4) await ctx.sleep(500);
  }
}

export const coordinationController: Controller<"player.chat" | "coordination.outcome" | "coordination.witness"> = {
  name: "coordination",
  feature: "coordination",
  kinds: ["player.chat", "coordination.outcome", "coordination.witness"],
  async handle(ctx, event) {
    if (event.kind === "coordination.outcome") return handleOutcome(ctx, event);
    if (event.kind === "coordination.witness") {
      ctx.background("coordination-witness", (bg) => handleWitness(bg, event));
      return;
    }
    await handleGroupChat(ctx, event);
  },
};

export { normalize };
