// Unified Soul Adapter protocol v1. Both game cores (AzerothCore 3.3.5 via Lua,
// WoW Forever via the C++ AiSoulBridge) speak this shape. See
// docs/UNIFIED_SOUL_ADAPTER.md.

import { z } from "zod";
import { CORE_DIALECTS } from "../core-dialect.ts";
import { PlayerbotGroupContextSchema } from "../playerbot-group.ts";

export const ADAPTER_PROTOCOL_VERSION = 1;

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

// ---------- events (engine -> sidecar) ---------------------------------------

export const AdapterEventSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("adapter.hello"),
    adapter_version: z.number().int().min(1),
    features: z.array(z.string().max(40)).max(64).default([]),
  }),
  z.object({ kind: z.literal("player.login"), player: PlayerRefSchema }),
  z.object({ kind: z.literal("player.logout"), player: PlayerRefSchema }),
  z.object({
    kind: z.literal("player.level"),
    player: PlayerRefSchema,
    old_level: z.number().int().min(0).max(255),
  }),
  z.object({
    kind: z.literal("player.kill_creature"),
    player: PlayerRefSchema,
    creature: CreatureRefSchema,
    rank: z.number().int().min(0).max(10).default(0),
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
  }),
  z.object({
    kind: z.literal("player.killed_by_player"),
    player: PlayerRefSchema,
    killer: PlayerRefSchema,
  }),
  z.object({
    kind: z.literal("player.quest_complete"),
    player: PlayerRefSchema,
    quest_id: z.number().int().min(0),
  }),
  z.object({
    kind: z.literal("player.quest_accept"),
    player: PlayerRefSchema,
    quest_id: z.number().int().min(0),
  }),
  z.object({
    kind: z.literal("player.chat"),
    player: PlayerRefSchema,
    channel: z.enum(["say", "whisper", "party"]),
    text: text.min(1),
    // Whisper receiver.
    target: PlayerRefSchema.optional(),
    // Whisper to a bot: the engine's observed party state for sender + bot.
    group_context: PlayerbotGroupContextSchema.optional(),
    // Party chat: the other members' low guids.
    members: z.array(guid).max(40).optional(),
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
  }),
  z.object({
    kind: z.literal("world.snapshot"),
    humans: z.array(PlayerRefSchema).max(200),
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
  z.object({ kind: z.literal("bot.say"), bot: guid, text: text.min(1) }),
  z.object({ kind: z.literal("bot.whisper"), bot: guid, to: guid, text: text.min(1) }),
  z.object({ kind: z.literal("bot.party"), bot: guid, text: text.min(1) }),
  z.object({
    kind: z.literal("bot.channel"),
    bot: guid,
    channel: z.enum(["general", "lfg"]),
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
