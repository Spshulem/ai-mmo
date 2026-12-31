// Unified Soul Adapter protocol (v1 + v2). Both game cores (AzerothCore 3.3.5 via
// Lua, WoW Forever via the C++ AiSoulBridge) speak this shape. See
// docs/UNIFIED_SOUL_ADAPTER.md (v1) and docs/ADAPTER_PROTOCOL_V2.md (v2).

import { z } from "zod";
import { CORE_DIALECTS } from "../core-dialect.ts";
import { PlayerbotGroupContextSchema } from "../playerbot-group.ts";

export const ADAPTER_PROTOCOL_VERSION = 2;

export const CoreSchema = z.enum(CORE_DIALECTS);
export type Core = z.infer<typeof CoreSchema>;

const guid = z.number().int().positive();
const coord = z.number().finite();
const text = z.string().max(500);

export const PlayerRefSchema = z.object({
  guid,
  name: z.string().min(1).max(32),
  level: z.number().int().min(0).max(255).default(1),
  race: z.number().int().min(0).max(255).default(0),
  class: z.number().int().min(0).max(255).default(0),
  map: z.number().int().min(0).default(0),
  zone: z.number().int().min(0).default(0),
  x: coord.default(0),
  y: coord.default(0),
  z: coord.default(0),
  o: coord.default(0),
  is_bot: z.boolean().default(false),
  // v2: per-character login epoch in this boot, and 0 Alliance / 1 Horde.
  generation: z.number().int().min(0).optional(),
  team: z.number().int().min(0).max(1).optional(),
  // Chat families: the rest of the chat scope (team:map:instance:phase:zone).
  instance: z.number().int().min(0).optional(),
  phase: z.number().int().min(0).optional(),
});
export type PlayerRef = z.infer<typeof PlayerRefSchema>;

export const BotStateSchema = PlayerRefSchema.extend({
  hp_pct: z.number().min(0).max(100).default(100),
  mana_pct: z.number().min(0).max(100).default(100),
  in_combat: z.boolean().default(false),
  in_group: z.boolean().default(false),
  in_lfg: z.boolean().default(false),
  in_instance: z.boolean().default(false),
  moving: z.boolean().default(false),
  role: z.enum(["tank", "healer", "damage", "unknown"]).default("unknown"),
  // Social callouts (09_continuous_social_callout.lua idle_cohort_bot): IsAlive()
  // and InBattleground(). Absent: alive = hp_pct > 0, not in a battleground.
  alive: z.boolean().optional(),
  in_battleground: z.boolean().optional(),
  // v2 (Forever): current xp, battleground and queue state, and a dungeon (not battleground) instance.
  xp: z.number().int().min(0).optional(),
  in_bg_queue: z.boolean().optional(),
  in_dungeon: z.boolean().optional(),
  // v2: native activity facts (06_native_activity_audit on Forever).
  bg_queued: z.boolean().optional(),
  bg_instance: z.number().int().min(0).optional(),
  bg_type: z.number().int().min(0).optional(),
  // zone_assist (Forever): Unit::GetCombatReach, which WorldObject::GetDistance subtracts.
  combat_reach: z.number().min(0).max(100).optional(),
});
export type BotState = z.infer<typeof BotStateSchema>;

export const CreatureRefSchema = z.object({
  guid,
  entry: z.number().int().min(0).default(0),
  name: z.string().max(64).default(""),
  subname: z.string().max(64).default(""),
  level: z.number().int().min(0).max(255).default(0),
  map: z.number().int().min(0).default(0),
  x: coord.default(0),
  y: coord.default(0),
  z: coord.default(0),
  home_x: coord.optional(),
  home_y: coord.optional(),
  home_z: coord.optional(),
});
export type CreatureRef = z.infer<typeof CreatureRefSchema>;

export const UnitTargetSchema = z.object({
  type: z.enum(["player", "creature"]),
  guid,
});
export type UnitTarget = z.infer<typeof UnitTargetSchema>;

// Union of mod-playerbots ("lfg 5") and PlayerbotV2 (lfg_fill, accept, setrole)
// commands; each core's planner only ever produces its own.
export const GROUP_COMMANDS = [
  "invite", "lfg 5", "follow", "leave", "accept", "lfg_fill",
  "setrole tank", "setrole healer", "setrole dps", "setrole clear",
] as const;

// v2: who could see an event when it happened. Bots within 40 yd in the same
// instance and phase, and soul creatures (DB spawn ids), each capped at 20.
export const WitnessesSchema = z.object({
  captured_at_ms: z.number().int().min(0),
  instance: z.number().int().min(0).default(0),
  phase: z.number().int().min(0).default(0),
  character_guids: z.array(guid).max(20).default([]),
  creature_guids: z.array(guid).max(20).default([]),
});
export type Witnesses = z.infer<typeof WitnessesSchema>;

const uuid = z.string().uuid();
const jsonObject = z.record(z.string(), z.unknown());
const epochMs = z.number().int().min(0);

export const LEASE_TERMINAL_PHASES = ["completed", "failed", "cancelled", "expired", "revoked", "denied"] as const;
export type LeaseTerminalPhase = (typeof LEASE_TERMINAL_PHASES)[number];

/** v2 fence a lease start must match on the engine. */
export const LeaseFenceSchema = z.object({
  boot_id: uuid,
  guid,
  generation: z.number().int().min(0),
  native_generation: z.number().int().min(0).optional(),
  snapshot: z.string().max(2000).optional(),
  expires_at_ms: epochMs,
});
export type LeaseFence = z.infer<typeof LeaseFenceSchema>;

const leaseName = z.string().min(1).max(40);

export const PLAYER_CHAT_CHANNELS = ["say", "whisper", "party", "raid", "battleground", "general", "trade", "lfg"] as const;

const questFields = {
  // v2: the player's level and current xp when the quest changed state.
  level: z.number().int().min(0).max(255).optional(),
  xp: z.number().int().min(0).optional(),
  lease_id: uuid.optional(),
  // F6: the owned quest lease's native completion observation at the reward (with lease_id).
  objective_complete_at_ms: z.number().int().min(0).optional(),
  witnesses: WitnessesSchema.optional(),
};

// interrupts (soul_interrupts.lua): the body's GetHealthPct / GetPowerPct(POWER_MANA) when the event fired.
const vitalFields = {
  hp_pct: z.number().min(0).max(100).optional(),
  mana_pct: z.number().min(0).max(100).optional(),
};

// ---------- events (engine -> sidecar) ---------------------------------------

export const AdapterEventSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("adapter.hello"),
    adapter_version: z.number().int().min(1),
    features: z.array(z.string().max(40)).max(64).default([]),
    // v2: minted once per world-server process (per Lua state on 3.3.5).
    boot_id: uuid.optional(),
    protocol: z.number().int().min(1).optional(),
  }),
  // v2: login, logout, and every 5 s for adapter.config.cohort_guids.
  z.object({
    kind: z.literal("actor.session"),
    player: PlayerRefSchema,
    soul_id: z.union([z.string().max(64), z.number().int()]).optional(),
    online: z.boolean(),
    generation: z.number().int().min(0),
    // The bot engine's own body epoch; 0 when no bot AI drives the body.
    native_generation: z.number().int().min(0).default(0),
    observed_ms: epochMs,
  }),
  z.object({ kind: z.literal("player.login"), player: PlayerRefSchema }),
  z.object({ kind: z.literal("player.logout"), player: PlayerRefSchema }),
  z.object({
    kind: z.literal("player.level"),
    player: PlayerRefSchema,
    old_level: z.number().int().min(0).max(255),
    witnesses: WitnessesSchema.optional(),
    ...vitalFields,
  }),
  z.object({
    kind: z.literal("player.kill_creature"),
    player: PlayerRefSchema,
    creature: CreatureRefSchema,
    rank: z.number().int().min(0).max(10).default(0),
    witnesses: WitnessesSchema.optional(),
  }),
  z.object({ kind: z.literal("player.first_login"), player: PlayerRefSchema }),
  z.object({
    kind: z.literal("player.enter_combat"),
    player: PlayerRefSchema,
    enemy: CreatureRefSchema.optional(),
  }),
  z.object({
    kind: z.literal("player.group_invite"),
    player: PlayerRefSchema,
    member_name: z.string().max(32).default(""),
  }),
  z.object({
    kind: z.literal("player.killed_by_creature"),
    player: PlayerRefSchema,
    creature: CreatureRefSchema.optional(),
    witnesses: WitnessesSchema.optional(),
    ...vitalFields,
  }),
  z.object({
    kind: z.literal("player.killed_by_player"),
    player: PlayerRefSchema,
    killer: PlayerRefSchema,
    witnesses: WitnessesSchema.optional(),
  }),
  z.object({
    kind: z.literal("player.quest_complete"),
    player: PlayerRefSchema,
    quest_id: z.number().int().min(0),
    ...questFields,
  }),
  z.object({
    kind: z.literal("player.quest_accept"),
    player: PlayerRefSchema,
    quest_id: z.number().int().min(0),
    ...questFields,
  }),
  z.object({
    kind: z.literal("player.chat"),
    player: PlayerRefSchema,
    channel: z.enum(PLAYER_CHAT_CHANNELS),
    text: text.min(1),
    // Whisper receiver.
    target: PlayerRefSchema.optional(),
    // Whisper to a bot: the engine's observed party state for sender + bot.
    group_context: PlayerbotGroupContextSchema.optional(),
    // Party chat: the other members' low guids.
    members: z.array(guid).max(40).optional(),
    // v2: the speaker's selected unit (player low guid), group leadership,
    // the engine's audience predicate, and family-defined observation fields.
    selected_guid: guid.optional(),
    speaker_is_leader: z.boolean().optional(),
    audience: z.array(guid).max(400).optional(),
    scope: z.string().max(80).optional(),
    chat_observation: jsonObject.optional(),
  }),
  // A player's ".shop ..." / ".econ ..." command, already swallowed by the engine.
  z.object({ kind: z.literal("player.command"), player: PlayerRefSchema, text: text }),
  z.object({
    kind: z.literal("bot.chat_out"),
    bot: PlayerRefSchema,
    channel: z.literal("say"),
    text: text.min(1),
  }),
  z.object({
    kind: z.literal("group.outcome"),
    bot: PlayerRefSchema,
    correlation_id: z.string().uuid(),
    outcome: z.enum(["completed", "timeout", "rejected"]),
    completion: z.string().max(40),
    command: z.enum(GROUP_COMMANDS).nullable().default(null),
    member_count: z.number().int().min(0).max(40).default(0),
    in_lfg: z.boolean().default(false),
    in_dungeon: z.boolean().default(false),
    // The soul authority decision that permitted the command, when there was one.
    decision_id: z.string().uuid().optional(),
  }),
  z.object({
    kind: z.literal("world.snapshot"),
    humans: z.array(PlayerRefSchema.extend({
      in_group: z.boolean().optional(),
      // interrupts / zone_assist (Forever).
      ...vitalFields,
      combat_reach: z.number().min(0).max(100).optional(),
    })).max(200),
    bots: z.array(BotStateSchema).max(2000),
    creatures: z.array(CreatureRefSchema).max(500),
  }),
  z.object({
    kind: z.literal("action.result"),
    action_id: z.string().uuid(),
    ok: z.boolean(),
    error: z.string().max(200).optional(),
    data: z.record(z.string(), z.unknown()).optional(),
  }),
  // v2: a native lease changed phase. Exactly one per lease has terminal: true.
  z.object({
    kind: z.literal("lease.update"),
    lease_id: uuid,
    adapter: leaseName,
    guid,
    generation: z.number().int().min(0),
    phase: z.string().min(1).max(40),
    terminal: z.boolean(),
    reason: z.string().max(200).optional(),
    observed_at_ms: epochMs,
    receipt: jsonObject.default({}),
  }),
  // v2 events below are schema only until their families land.
  z.object({
    kind: z.literal("duel.event"),
    phase: z.enum(["requested", "started", "ended"]),
    challenger: PlayerRefSchema,
    target: PlayerRefSchema,
    // ended: won | fled | interrupted (DuelCompleteType).
    end_type: z.string().max(40).optional(),
  }),
  z.object({
    kind: z.literal("player.loot_item"),
    player: PlayerRefSchema,
    item_guid: z.number().int().min(0),
    entry: z.number().int().min(0),
    count: z.number().int().min(0),
    stack_count: z.number().int().min(0),
    bag: z.number().int().min(0).max(255),
    slot: z.number().int().min(0).max(255),
  }),
  z.object({
    kind: z.literal("coordination.outcome"),
    bot: PlayerRefSchema,
    speaker: PlayerRefSchema,
    correlation_id: z.string().max(64),
    intent: z.string().max(40),
    command: z.string().max(40),
    outcome: z.string().max(40),
    moved: z.boolean(),
    in_combat: z.boolean(),
    target_guid: z.number().int().min(0).optional(),
    map: z.number().int().min(0),
    instance: z.number().int().min(0),
  }),
  z.object({
    kind: z.literal("coordination.witness"),
    decision_id: z.string().max(64),
    bot: PlayerRefSchema,
    peer: PlayerRefSchema,
    // The contract's `kind` field; renamed because `kind` is the event tag.
    witness_kind: z.enum(["attack", "follow"]),
    native_witness: jsonObject,
  }),
  z.object({
    kind: z.literal("native.time"),
    player: PlayerRefSchema,
    rows: z.array(jsonObject).max(200),
  }),
  z.object({
    kind: z.literal("chat.delivery"),
    delivery_id: z.string().max(64).optional(),
    decision_id: z.string().max(64).optional(),
    outcome: z.string().max(40),
    native_witness: jsonObject.optional(),
  }),
  z.object({
    kind: z.literal("soul.observation"),
    player: PlayerRefSchema,
    // The reader kind (the contract's `kind`, renamed: `kind` is the event tag).
    observation_kind: z.string().min(1).max(40),
    observed_at_ms: epochMs,
    data: jsonObject,
  }),
  // interrupts: ALE PLAYER_EVENT_ON_GIVE_XP (12); Forever emits it only after interrupts.config {give_xp: true}.
  z.object({
    kind: z.literal("player.give_xp"),
    player: PlayerRefSchema,
    amount: z.number().int().min(0),
    ...vitalFields,
  }),
]);
export type AdapterEvent = z.infer<typeof AdapterEventSchema>;
export type AdapterEventKind = AdapterEvent["kind"];
export type EventOf<K extends AdapterEventKind> = Extract<AdapterEvent, { kind: K }>;

export const EventsRequestSchema = z.object({
  core: CoreSchema,
  // Features this engine hands to the sidecar. Controllers for other features
  // stay idle, so a core can move over one feature at a time. Omitted = all.
  features: z.array(z.string().max(40)).max(64).optional(),
  events: z.array(z.unknown()).min(1).max(32),
});

export const PollRequestSchema = z.object({
  core: CoreSchema,
  max: z.number().int().min(1).max(64).default(32),
});

// ---------- actions (sidecar -> engine) --------------------------------------


export const ActionBodySchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("adapter.config"),
    soul_creature_guids: z.array(guid),
    poll_ms: z.number().int().min(100),
    snapshot_ms: z.number().int().min(1000),
    // v2: bodies the engine reports actor.session for every 5 s.
    cohort_guids: z.array(guid).max(5000).default([]),
    // v2 soul lease: the standing fence on unleased soul-mapped bots (PlayerbotV2 SoulLease classes).
    soul_fence: z.object({
      enabled: z.boolean(),
      classes: z.array(z.string().max(20)).max(16),
    }).optional(),
    // v2 native execution switches and body selections derived from the soul-mapped cohort.
    soul_execution: z.object({
      enabled: z.boolean(),
      party_departure: z.boolean(),
      party_departure_guids: z.array(guid).max(100),
    }).optional(),
    // F11 gathering: the native gathering switch and load gate (AI_MMO_CONTINUOUS_SOUL_EXECUTION_MAX_TICK_MS).
    soul_gathering: z.object({
      enabled: z.boolean(),
      max_tick_ms: z.number().int().positive().max(500).optional(),
    }).optional(),
    // v2 F17: AI_MMO_SOUL_AUTONOMOUS_DUEL_ENABLED and the exact fixed duel cohort's soul-mapped bodies.
    soul_duel: z.object({ enabled: z.boolean(), guids: z.array(guid).max(100) }).optional(),
  }),
  z.object({ kind: z.literal("unit.say"), unit: UnitTargetSchema, text: text.min(1) }),
  z.object({
    kind: z.literal("unit.emote"),
    unit: UnitTargetSchema,
    emote_id: z.number().int().min(0).max(1000),
  }),
  z.object({
    kind: z.literal("unit.stand"),
    unit: UnitTargetSchema,
    state: z.enum(["stand", "sit", "kneel"]),
  }),
  z.object({
    kind: z.literal("unit.move"),
    unit: UnitTargetSchema,
    mode: z.enum(["follow", "point", "home", "idle", "random"]),
    target: UnitTargetSchema.optional(),
    dist: z.number().min(0).max(50).optional(),
    angle: z.number().min(-7).max(7).optional(),
    x: coord.optional(),
    y: coord.optional(),
    z: coord.optional(),
    radius: z.number().min(0).max(50).optional(),
  }),
  z.object({
    kind: z.literal("unit.wander"),
    unit: UnitTargetSchema,
    radius: z.number().min(0).max(50),
  }),
  // selected_by: deliver only while that player still has the bot selected within 25 yd.
  z.object({ kind: z.literal("bot.say"), bot: guid, text: text.min(1), selected_by: guid.optional(), near_player: guid.optional() }),
  z.object({ kind: z.literal("bot.whisper"), bot: guid, to: guid, text: text.min(1) }),
  z.object({ kind: z.literal("bot.party"), bot: guid, text: text.min(1) }),
  z.object({
    kind: z.literal("bot.channel"),
    bot: guid,
    channel: z.enum(["general", "trade", "lfg"]),
    text: text.min(1),
    delivery_id: z.string().uuid().optional(),
  }),
  // A closed-allowlist party command the engine dispatches and then polls for
  // completion (a reflex: it needs live group state). null = report only.
  z.object({
    kind: z.literal("bot.group"),
    bot: guid,
    sender: guid,
    chat_command: z.enum(GROUP_COMMANDS).nullable(),
    completion: z.string().max(40),
    acknowledgement: z.string().max(240).default(""),
    correlation_id: z.string().uuid(),
    timeout_ms: z.number().int().min(500).max(5000),
    fanout_limit: z.number().int().min(1).max(4).default(1),
    follow_after_group: z.boolean().default(false),
    // Soul authority permit: an enrolled bot runs a command only with a fresh
    // decision id, fenced by the chat_authority snapshot it was approved against.
    soul_decision_id: z.string().uuid().optional(),
    snapshot: z.string().max(2000).optional(),
  }),
  z.object({
    kind: z.literal("bot.strategy"),
    bot: guid,
    acore_commands: z.array(z.string().max(200)).max(16).optional(),
    forever_personality: z.record(z.string(), z.number()).optional(),
    stance_order: z.string().max(40).optional(),
  }),
  z.object({ kind: z.literal("player.message"), player: guid, text: text.min(1) }),
  // Debits fail with error "insufficient_funds" and data.coinage when the
  // player cannot cover them; credits always apply.
  z.object({ kind: z.literal("player.money"), player: guid, delta_copper: z.number().int() }),
  z.object({
    kind: z.literal("player.mail"),
    player: guid,
    subject: z.string().max(120),
    body: z.string().max(4000),
    copper: z.number().int().min(0),
  }),
  z.object({
    kind: z.literal("player.teleport"),
    player: guid,
    map: z.number().int().min(0),
    x: coord, y: coord, z: coord,
    o: coord.default(0),
  }),
  // Spawns a temporary game object in the given player's map instance. The
  // engine answers with data.guid, the handle world.despawn_object takes.
  z.object({
    kind: z.literal("world.spawn_object"),
    near_player: guid,
    entry: z.number().int().positive(),
    map: z.number().int().min(0),
    x: coord, y: coord, z: coord, o: coord,
  }),
  z.object({ kind: z.literal("world.despawn_object"), near_player: guid, guid }),
  // ---------- v2 ----------
  // Read-only native readers; acked, data is {[kind]: object}.
  z.object({
    kind: z.literal("soul.observe"),
    guid,
    generation: z.number().int().min(0),
    kinds: z.array(z.string().min(1).max(40)).min(1).max(16),
    params: jsonObject.optional(),
  }),
  z.object({
    kind: z.literal("soul.lease.start"),
    lease_id: uuid,
    adapter: leaseName,
    fence: LeaseFenceSchema,
    params: jsonObject.default({}),
  }),
  z.object({
    kind: z.literal("soul.lease.step"),
    lease_id: uuid,
    step: z.string().min(1).max(40),
    params: jsonObject.default({}),
    expires_at_ms: epochMs,
  }),
  z.object({ kind: z.literal("soul.lease.cancel"), lease_id: uuid, reason: z.string().max(200) }),
  // v2 chat family actions (docs/ADAPTER_PROTOCOL_V2.md "Chat families").
  z.object({
    kind: z.literal("bot.directed_chat"),
    bot: guid,
    to: guid,
    channel: z.enum(["say", "whisper"]),
    text: text.min(1),
    decision_id: z.string().uuid(),
    fence: z.object({
      snapshot: z.string().min(1).max(500),
      observed_at_ms: epochMs,
      authority_snapshot: z.string().max(2000).optional(),
    }),
  }),
  z.object({ kind: z.literal("bot.select_peer"), bot: guid, peer: guid }),
  z.object({
    kind: z.literal("bot.group_chat"),
    bot: guid,
    channel: z.enum(["party", "raid", "battleground"]),
    text: text.min(1),
    // Recipients observed with the callout; the engine sends to those still live in the bot's group.
    members: z.array(guid).max(40).optional(),
  }),
  z.object({
    kind: z.literal("bot.coordinate"),
    bot: guid,
    speaker: guid,
    command: z.string().min(1).max(40),
    // The classified intent the engine checks completion against, and the AB node.
    intent: z.string().max(40).optional(),
    objective: z.string().max(20).optional(),
    // Correlates coordination.outcome; equals decision_id for consented callouts.
    correlation_id: z.string().max(64).optional(),
    decision_id: z.string().max(64).optional(),
    // A claimed leader-relative callout: fail closed without its binding and deadline.
    binding_required: z.boolean().optional(),
    binding: jsonObject.optional(),
    expires_at_ms: epochMs.optional(),
  }),
  z.object({ kind: z.literal("group.set_leader"), group_of: guid, leader: guid, require: jsonObject.default({}) }),
  z.object({ kind: z.literal("group.invite"), leader: guid, member: guid }),
  z.object({ kind: z.literal("group.remove"), player: guid }),
  z.object({ kind: z.literal("bot.duel_challenge"), bot: guid, target: guid, decision_id: z.string().uuid() }),
  // v2 F17: RevokeSoulDuel for one cancelled/suspended plan's duel lease (exact lease and native generation).
  z.object({ kind: z.literal("bot.duel_revoke"), bot: guid, lease_id: uuid, native_generation: z.number().int().positive() }),
  // interrupts: ask the engine for player.give_xp events (off by default).
  z.object({ kind: z.literal("interrupts.config"), give_xp: z.boolean() }),
  // zone_assist: teleport a bot to `near` (a human) + (dx, dy), z and map of the human; never a soul-lease-held body.
  z.object({
    kind: z.literal("bot.teleport"),
    bot: guid,
    near: guid,
    dx: z.number().min(-15).max(15),
    dy: z.number().min(-15).max(15),
  }),
  // Living World v3 universal motor verbs (zero hardcoded dungeon/BG/playstyle rails)
  z.object({
    kind: z.literal("v3.set_posture"),
    bot: guid,
    solo: z.number().min(0).max(10),
    group: z.number().min(0).max(10),
    pvp: z.number().min(0).max(10),
    profession: z.number().min(0).max(10),
    social: z.number().min(0).max(10),
    econ_profile: z.number().int().min(0).max(2),
    target_session_minutes: z.number().int().min(15).max(480).optional(),
    xp_lock: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal("v3.set_tactics"),
    bot: guid,
    risk_tolerance: z.number().int().min(0).max(3).optional(),
    opener_aggression: z.number().int().min(0).max(3).optional(),
    flee_hp_pct: z.number().int().min(0).max(55).optional(),
    health_pot_pct: z.number().int().min(0).max(60).optional(),
    mana_pot_pct: z.number().int().min(0).max(50).optional(),
    pull_recovery_pct: z.number().int().min(0).max(95).optional(),
    skill_pace_bonus_pct: z.number().int().min(-12).max(12).optional(),
    target_focus: z.number().int().min(0).max(3).optional(),
    defensive_hp_pct: z.number().int().min(0).max(65).optional(),
    pull_level_offset: z.number().int().min(-3).max(2).optional(),
    avoid_packs: z.number().int().min(0).max(1).optional(),
  }),
  z.object({
    kind: z.literal("v3.travel"),
    bot: guid,
    map: z.number().int().min(0).optional(),
    x: z.number().optional(),
    y: z.number().optional(),
    z: z.number().optional(),
    clear: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal("v3.pvp_queue"),
    bot: guid,
    bg_type: z.number().int().min(1).max(32),
  }),
  z.object({
    kind: z.literal("v3.instance_launch"),
    bot: guid,
    activity: z.number().int().min(0).optional(),
  }),
  z.object({
    kind: z.literal("v3.market_quote"),
    item_entry: z.number().int().min(0).optional(),
    house_id: z.number().int().min(1).max(7).optional(),
  }),
  z.object({
    kind: z.literal("v3.market_bias"),
    bot: guid,
    item_entry: z.number().int().min(0),
    bias_pct: z.number().int().min(-50).max(50),
  }),
]);
export type ActionBody = z.infer<typeof ActionBodySchema>;
export type ActionKind = ActionBody["kind"];

export interface QueuedAction {
  id: string;
  expires_at: number;
  delay_ms?: number;
  ack?: boolean;
  action: ActionBody;
}

/** Wire format: the action body is flattened next to its envelope fields. */
export type WireAction = ActionBody & {
  id: string;
  expires_at: number;
  delay_ms?: number;
  ack?: boolean;
};

export function toWire(q: QueuedAction): WireAction {
  return {
    ...q.action,
    id: q.id,
    expires_at: q.expires_at,
    ...(q.delay_ms ? { delay_ms: q.delay_ms } : {}),
    ...(q.ack ? { ack: true } : {}),
  };
}
