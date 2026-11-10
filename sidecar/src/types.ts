import { z } from "zod";

// ---------- /npc/say ---------------------------------------------------------

export const NpcSayRequestSchema = z.object({
  npc_id: z.number().int().positive(),
  npc_name: z.string().min(1).max(64),
  npc_persona: z.string().max(500).default(""),
  player_name: z.string().min(1).max(32),
  player_message: z.string().min(1).max(500),
  context: z
    .object({
      zone: z.string().optional(),
      time_of_day: z.string().optional(),
      recent_events: z.array(z.string()).optional(),
    })
    .partial()
    .optional(),
});
export type NpcSayRequest = z.infer<typeof NpcSayRequestSchema>;

export interface NpcSayResponse {
  say: string;
  model: string;
  cached?: boolean;
  tokens_in?: number;
  tokens_out?: number;
}

// ---------- /npc/talk (DB-backed soul lookup + memory) ----------------------

export const NpcTalkRequestSchema = z
  .object({
    soul_id: z.number().int().positive().optional(),
    creature_guid: z.number().int().positive().optional(),
    player_guid: z.number().int().positive(),
    player_name: z.string().min(1).max(32),
    player_message: z.string().min(1).max(500),
  })
  .refine((v) => v.soul_id != null || v.creature_guid != null, {
    message: "must supply soul_id or creature_guid",
  });
export type NpcTalkRequest = z.infer<typeof NpcTalkRequestSchema>;

// Actions a soul can be persuaded to perform via /npc/talk. Eluna executes
// them after receiving the response. 'none' is the default (just a chat
// reply).
export const SoulActionSchema = z.enum([
  "none",
  "follow",   // start following the speaker
  "stop",     // stop moving / return to idle
  "wait",     // stand still here
  "go_home",  // return to original spawn point
  "sit",      // sit down where you are
  "kneel",    // kneel — used for prayer, submission, deference
  "dance",    // celebratory animation
  "bow",      // formal greeting/farewell
  "point",    // point at the player or a referenced thing
  "salute",   // formal acknowledgement
]);

// LLM-side structured response. We ask for a one-line in-character reply +
// an optional action. The model is told to set action to 'none' unless the
// player is clearly making a request the soul agrees to perform.
export const NpcTalkLLMSchema = z.object({
  say: z.string().describe("In-character reply, 1-2 sentences."),
  action: SoulActionSchema.describe(
    "If the player is asking the soul to do something in-game and the soul agrees in character, set this to the matching action. Otherwise 'none'.",
  ),
});

export interface NpcTalkResponse {
  say: string;
  action: z.infer<typeof SoulActionSchema>;
  soul_id: number;
  soul_name: string;
  model: string;
  tokens_in?: number;
  tokens_out?: number;
}

// Say-only structured reply, used when the speaker is a Playerbot character
// rather than a creature. Playerbots are driven by mod-playerbots, so the
// creature action set (follow/sit/kneel/…) doesn't apply — we only want the
// in-character line. The shared conversation pipeline picks this schema when
// actionMode is 'none'.
export const SayOnlyLLMSchema = z.object({
  say: z.string().describe("In-character reply, 1-2 sentences."),
});

// ---------- /soul/interaction (two souls exchange a line in earshot of player)

export const SoulInteractionRequestSchema = z
  .object({
    soul_a_creature_guid: z.number().int().positive().optional(),
    soul_b_creature_guid: z.number().int().positive().optional(),
    soul_a_id: z.number().int().positive().optional(),
    soul_b_id: z.number().int().positive().optional(),
  })
  .refine(
    (v) =>
      (v.soul_a_id != null || v.soul_a_creature_guid != null) &&
      (v.soul_b_id != null || v.soul_b_creature_guid != null),
    { message: "must supply soul_a + soul_b (id or creature_guid each)" },
  );
export type SoulInteractionRequest = z.infer<typeof SoulInteractionRequestSchema>;

// Multi-turn exchange: an ordered list of 4-6 alternating lines starting
// with soul A. Lua plays them out on a 5-8s schedule, so the conversation
// unfolds in front of the player rather than firing two lines at once.
export const SoulInteractionLLMSchema = z.object({
  lines: z
    .array(
      z.object({
        speaker: z.enum(["a", "b"]),
        text: z.string().describe("One sentence, in character. No quotes."),
      }),
    )
    .min(2)
    .max(8)
    .describe(
      "4-6 alternating lines (a, b, a, b, ...). Soul A speaks first. Each line should advance the conversation; mundane content beats epic.",
    ),
});
export type SoulInteractionLLM = z.infer<typeof SoulInteractionLLMSchema>;

export interface SoulInteractionResponse {
  // Backwards-compat fields (first two lines).
  soul_a: { id: number; name: string; line: string };
  soul_b: { id: number; name: string; line: string };
  line_a: string;
  line_b: string;
  // Full multi-turn script.
  lines: Array<{ soul_id: number; name: string; text: string }>;
  model: string;
  tokens_in?: number;
  tokens_out?: number;
}

// ---------- /world/event (server-wide notable events) ----------------------

export const WorldEventRequestSchema = z.object({
  kind: z.string().min(1).max(64),    // e.g. "elite_kill", "quest_complete", "raid_first_kill"
  description: z.string().min(1).max(400),
  actor_player_guid: z.number().int().positive().optional(),
  actor_player_name: z.string().optional(),
});
export type WorldEventRequest = z.infer<typeof WorldEventRequestSchema>;

export interface WorldEventResponse {
  id: number;
  ts: string;
}

// ---------- /npc/trade (Phase 3 negotiation) --------------------------------

export const TradeDirection = z.enum(["buy_from_soul", "sell_to_soul"]);

export const NpcTradeRequestSchema = z.object({
  creature_guid: z.number().int().positive(),
  player_guid: z.number().int().positive(),
  player_name: z.string().min(1).max(32),
  // Free-text item description. The LLM matches against soul_inventory + a
  // small fair-price table, so "a dozen eggs" / "a fresh egg" / "an egg" all
  // route to "fresh egg".
  item_description: z.string().min(1).max(120),
  gold_offered_copper: z.number().int().nonnegative(),
  direction: TradeDirection,
});
export type NpcTradeRequest = z.infer<typeof NpcTradeRequestSchema>;

export const TradeDecisionSchema = z.enum(["accept", "counter", "refuse"]);

export const NpcTradeLLMSchema = z.object({
  decision: TradeDecisionSchema,
  matched_item: z
    .string()
    .describe("Best-matching item from inventory or 'none' if soul has nothing matching."),
  fair_price_copper: z
    .number()
    .int()
    .nonnegative()
    .describe("Your honest fair price (in copper) for one unit of the matched item."),
  counter_gold_copper: z
    .number()
    .int()
    .nonnegative()
    .describe("If decision is 'counter', the gold you'd accept (copper). Otherwise 0."),
  say: z.string().describe("In-character reply, 1-2 sentences."),
  mood_delta: z
    .number()
    .int()
    .min(-2)
    .max(2)
    .describe("How this exchange affects your trust in the player. -2..+2."),
});
export type NpcTradeLLM = z.infer<typeof NpcTradeLLMSchema>;

export interface NpcTradeResponse {
  decision: z.infer<typeof TradeDecisionSchema>;
  say: string;
  matched_item: string;
  fair_price_copper: number;
  counter_gold_copper: number;
  mood_delta: number;
  applied: boolean; // true if gold/inventory actually transferred
  soul_id: number;
  soul_name: string;
  model: string;
  tokens_in?: number;
  tokens_out?: number;
}

// ---------- /soul/emotes (per-soul LLM-generated emote pool) ----------------

export const SoulEmotesRequestSchema = z.object({
  creature_guid: z.number().int().positive(),
});
export type SoulEmotesRequest = z.infer<typeof SoulEmotesRequestSchema>;

export interface SoulEmotesResponse {
  emotes: string[];
  soul_id: number;
  soul_name: string;
}

// ---------- /soul/decide (per-soul autonomous decision tick) -----------------
//
// Eluna calls this periodically (~30-60s) for souls near an active player.
// The LLM picks what the soul does next given persona, recent decisions,
// nearby souls. Result drives in-game movement / conversation.

export const SoulDecideRequestSchema = z.object({
  creature_guid: z.number().int().positive(),
  nearby: z
    .array(
      z.object({
        creature_guid: z.number().int().positive(),
        soul_id: z.number().int().nonnegative().default(0), // 0 = sidecar resolves
        name: z.string(),
        distance: z.number().nonnegative(),
      }),
    )
    .max(20)
    .default([]),
  // Players in earshot — souls may decide to approach one of them.
  players: z
    .array(
      z.object({
        player_guid: z.number().int().positive(),
        name: z.string(),
        distance: z.number().nonnegative(),
      }),
    )
    .max(8)
    .default([]),
  // Soul's current world position so the sidecar can short-circuit to
  // schedule-movement when they're far from where they should be.
  current_x: z.number().optional(),
  current_y: z.number().optional(),
  time_of_day: z.enum(["morning", "afternoon", "evening", "night"]).default("afternoon"),
});
export type SoulDecideRequest = z.infer<typeof SoulDecideRequestSchema>;

export const SoulIntentSchema = z.enum([
  "idle",                // do nothing meaningful, just stand or perform a job emote
  "walk_to_soul",        // path toward a specific other soul
  "start_conversation",  // begin a chat with target soul (Lua then fires /soul/interaction)
  "approach_player",     // walk toward a specific player to engage
  "errand",              // purposeful walk ~15-20y in a direction, then back
  "go_home",             // walk to my home_x/y/z (a.k.a. spawn point)
  "go_to_work",          // walk to my work_x/y/z (small offset from home)
  "go_to_social",        // walk to the zone's social venue (inn / plaza)
  "wander",              // shuffle a few yards
  "rest",                // sit/kneel where I am
]);

export const SoulDecideLLMSchema = z.object({
  intent: SoulIntentSchema,
  target_soul_id: z
    .number()
    .nullable()
    .describe("If intent is walk_to_soul or start_conversation, the target's soul_id from `nearby`. Otherwise null."),
  target_player_guid: z
    .number()
    .nullable()
    .describe("If intent is approach_player, the player_guid from `players`. Otherwise null."),
  reasoning: z
    .string()
    .max(200)
    .describe("One short clause on why — for debug / logs only."),
});
export type SoulDecideLLM = z.infer<typeof SoulDecideLLMSchema>;

export interface SoulDecideResponse {
  intent: z.infer<typeof SoulIntentSchema>;
  target_soul_id: number | null;
  target_creature_guid: number | null;
  target_player_guid: number | null;
  // For go_home / go_to_work / go_to_social, the resolved coords. Null otherwise.
  target_map: number | null;
  target_x: number | null;
  target_y: number | null;
  target_z: number | null;
  reasoning: string;
  soul_id: number;
  soul_name: string;
  model: string;
  tokens_in?: number;
  tokens_out?: number;
}

// ---------- /soul/checkin (interrupt-driven goal/intent reassessment) -------
//
// Called on every interrupt (attacked, whispered, group invited, bag full,
// quest done, low HP, arrived). The LLM, given the current goal + interrupt
// context + current intent, returns the next intent. Soul resumes autopilot.

export const InterruptKind = z.enum([
  "attacked",       // someone hit me
  "whispered",      // a player whispered me
  "group_invite",   // got a group invite
  "bag_full",       // inventory full
  "quest_done",     // quest objective complete
  "quest_chain",    // turn-in available
  "died",           // i died
  "low_hp",         // HP dropped below threshold
  "low_mana",       // mana dropped below threshold
  "arrived",        // reached current intent destination
  "loot_drop",      // notable loot dropped
  "level_up",       // gained a level
  "player_command", // player /w'd me with a command
  "schedule_due",   // server-day passed; daily plan reroll
]);

export const SoulCheckinRequestSchema = z.object({
  soul_id: z.number().int().positive().optional(),
  creature_guid: z.number().int().positive().optional(),
  character_guid: z.number().int().positive().optional(),
  // Snapshot of soul state at interrupt time
  level: z.number().int().min(1).max(80).optional(),
  hp_pct: z.number().min(0).max(100).optional(),
  mana_pct: z.number().min(0).max(100).optional(),
  zone: z.string().optional(),
  // What just happened
  interrupt: InterruptKind,
  interrupt_context: z.string().max(500).default(""),
});
export type SoulCheckinRequest = z.infer<typeof SoulCheckinRequestSchema>;

// LLM-shaped output: text intent + optional structured args + optional new goal
export const SoulCheckinLLMSchema = z.object({
  new_intent: z
    .string()
    .max(200)
    .describe("Plain-text description of what the soul does next (1 short sentence)."),
  intent_kind: z
    .enum([
      "stay",
      "continue",
      "walk_to",
      "kill_target",
      "find_quest_giver",
      "return_to_inn",
      "use_flight_master",
      "head_home",
      "ask_for_help",
      "drink_eat",
      "fight_back",
      "loot",
      "use_mailbox",
      "auction_house",
      "join_group",
      "decline_group",
    ])
    .describe("Structured kind of action the soul performs next."),
  intent_args: z.string().max(200).describe("Free-text args for the intent (e.g. target name, coords). Empty string if none."),
  goal_change: z
    .string()
    .max(300)
    .describe("If the goal itself should change (rare), the new top-level goal. Empty string to keep the existing goal."),
  reasoning: z.string().max(200),
});
export type SoulCheckinLLM = z.infer<typeof SoulCheckinLLMSchema>;

export interface SoulCheckinResponse {
  soul_id: number;
  prior_goal: string;
  new_goal: string | null;     // populated only if goal_change came back
  new_intent: string;
  intent_kind: string;
  intent_args: string;
  reasoning: string;
  model: string;
  tokens_in?: number;
  tokens_out?: number;
}

// ---------- /soul/observe (Eluna pushes player events) ----------------------

export const SoulObserveRequestSchema = z.object({
  actor_kind: z.enum(['human', 'playerbot', 'unknown']).default('unknown'),
  player_guid: z.number().int().positive(),
  player_name: z.string().min(1).max(32),
  map: z.number().int(),
  x: z.number(),
  y: z.number(),
  event_kind: z.enum([
    "combat", "group", "level", "death", "quest", "first_login",
  ]),
  observation: z.string().min(1).max(200),
  witnesses: z.object({
    captured_at_ms: z.number().int().nonnegative().safe(),
    instance: z.number().int().nonnegative(),
    phase: z.number().int().min(1).max(0xffffffff),
    character_guids: z.array(z.number().int().positive().safe()).max(20),
    creature_guids: z.array(z.number().int().positive().safe()).max(20),
  }).strict().optional(),
});
export type SoulObserveRequest = z.infer<typeof SoulObserveRequestSchema>;

export interface SoulObserveResponse {
  observers_notified: number;
}

// ---------- /reflect (cron-style insight builder) ----------------------------

export const ReflectRequestSchema = z
  .object({
    player_guid: z.number().int().positive().optional(),
    soul_id: z.number().int().positive().optional(),
    max_pairs: z.number().int().min(1).max(500).default(50),
  })
  .strict();
export type ReflectRequest = z.infer<typeof ReflectRequestSchema>;

export const ReflectionLLMSchema = z.object({
  insight_text: z
    .string()
    .describe(
      "1-3 sentences. What this soul knows about and feels about this player. Written from the soul's perspective. Specific details over generic statements.",
    ),
  trust_level: z
    .number()
    .int()
    .min(1)
    .max(10)
    .describe(
      "Soul's trust level for this player. 1=strong distrust, 5=neutral, 10=family-level loyalty.",
    ),
});

export interface ReflectResponse {
  pairs_updated: number;
  pairs_skipped: number;
  total_tokens_in: number;
  total_tokens_out: number;
  duration_ms: number;
}

// ---------- /soul/program (Phase 3: LLM-as-compiler) ------------------------
//
// The behavior-program DSL. The LLM is a COMPILER, not a runtime interpreter:
// given persona + goal + state it emits this validated program ONCE (per day
// or on a recompile trigger); a deterministic translator applies it via
// mod-playerbots strategies; the engine executes it for free at runtime. The
// LLM emits DATA from an allowlisted vocabulary — never code. See the
// integration spec §1 (Control model) and §7 (Phase 3).
//
// Loose leash: the program records the objective and sets the verified
// strategy/combat policy; mod-playerbots improvises the HOW. Destination and
// arbitrary reaction execution stay outside this schema until their pinned
// control surfaces are proven.

// Allowlisted vocabularies. Anything outside these is rejected at validation,
// exactly like /npc/dm's allowed_adds — the LLM can't drive the bot off-script.
export const ProgramObjectiveKind = z.enum([
  "level_up",
  "farm_gold",
  "acquire_item",
  "seek_person",
  "explore",
  "socialize",
  "patrol_guard",
  "pvp",
  "craft_profession",
  "rest_recover",
]);

// mod-playerbots non-combat strategy names the compiler may toggle. These are
// verified against the vendored Playerbot fork. Class roles (tank/dps/heal)
// deliberately stay under AiFactory's control; master-oriented strategies
// (follow/stay/guard) are not valid policy for autonomous souls.
export const PB_STRATEGY_ALLOWLIST = [
  "grind", "quest", "new rpg", "travel", "explore",
  "loot", "gather", "pvp",
] as const;
export const PbStrategy = z.enum(PB_STRATEGY_ALLOWLIST);
export const PB_STRATEGY_PREFERENCES = [
  "grind", "quest", "travel", "explore", "loot", "gather", "pvp",
] as const;
export const PbStrategyPreference = z.enum(PB_STRATEGY_PREFERENCES);

export const ReactionRule = z.union([
  z.object({ trigger: z.literal("on_attacked"), action: z.enum(["flee", "fight_back"]) }),
  z.object({ trigger: z.literal("on_low_hp"), action: z.literal("flee_if_low_hp") }),
]);

export const RecompileTrigger = z.enum(["died_3x", "leveled_5", "daily", "progress_stalled"]);

export const SoulBehaviorProgramSchema = z.object({
  objective: z.object({
    kind: ProgramObjectiveKind,
    target_text: z.string().max(120).describe("Concrete target, e.g. 'reach level 30', 'save 500g for a mount', 'find Hester'."),
    target_amount: z.number().int().nonnegative().describe("Numeric target if applicable (gold in copper, level, item count). 0 if N/A."),
    deadline_days: z.number().int().min(0).max(60).describe("Soft deadline in server-days. 0 = no deadline."),
  }),
  pb_strategies: z.object({
    enable: z.array(PbStrategy).max(8).describe("mod-playerbots strategies to turn ON for this program."),
    disable: z.array(PbStrategy).max(8).describe("strategies to turn OFF."),
  }),
  dispositions: z.object({
    aggression: z.number().min(0).max(1),
    bravery: z.number().min(0).max(1),
  }).describe("Persona-derived weights mapped to aggressive and flee strategies."),
  reactions: z.array(ReactionRule).max(3).describe(
    "Supported deterministic combat policy: flee/fight when attacked or flee at low health.",
  ),
}).superRefine((program, ctx) => {
  const enabled = new Set(program.pb_strategies.enable);
  for (const strategy of program.pb_strategies.disable) {
    if (enabled.has(strategy)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["pb_strategies", "disable"],
        message: `strategy cannot be both enabled and disabled: ${strategy}`,
      });
    }
  }
});
export type SoulBehaviorProgram = z.infer<typeof SoulBehaviorProgramSchema>;

// Stored programs retain the broad schema so old rows remain readable. New
// model output may express preferences only. The executor alone activates
// `new rpg` for a bounded soul-owned lease, so it is unavailable to the model.
export const SoulBehaviorProgramLLMSchema = z.object({
  objective: z.object({
    kind: ProgramObjectiveKind,
    target_text: z.string().max(120),
    target_amount: z.number().int().nonnegative(),
    deadline_days: z.number().int().min(0).max(60),
  }),
  pb_strategies: z.object({
    enable: z.array(PbStrategyPreference).max(7).describe(
      "Optional mod-playerbots preferences to turn ON. The lease-owned new rpg scheduler is intentionally unavailable.",
    ),
    disable: z.array(PbStrategyPreference).max(7).describe(
      "Optional mod-playerbots preferences to turn OFF. The lease-owned new rpg scheduler is intentionally unavailable.",
    ),
  }),
  dispositions: z.object({
    aggression: z.number().min(0).max(1),
    bravery: z.number().min(0).max(1),
  }),
  reactions: z.array(ReactionRule).max(3),
}).superRefine((program, ctx) => {
  const enabled = new Set(program.pb_strategies.enable);
  for (const strategy of program.pb_strategies.disable) {
    if (enabled.has(strategy)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["pb_strategies", "disable"],
        message: `strategy cannot be both enabled and disabled: ${strategy}`,
      });
    }
  }
});

export const SoulProgramRequestSchema = z
  .object({
    soul_id: z.number().int().positive().optional(),
    creature_guid: z.number().int().positive().optional(),
    character_guid: z.number().int().positive().optional(),
    level: z.number().int().min(1).max(80).optional(),
    gold_copper: z.number().int().nonnegative().optional(),
    zone: z.string().max(64).optional(),
    recent_events: z.array(z.string().max(200)).max(8).default([]),
    trigger: RecompileTrigger.optional(), // what prompted this recompile
  })
  .refine((v) => v.soul_id != null || v.creature_guid != null || v.character_guid != null, {
    message: "must supply soul_id, creature_guid, or character_guid",
  });
export type SoulProgramRequest = z.infer<typeof SoulProgramRequestSchema>;

export interface SoulProgramResponse {
  soul_id: number;
  soul_name: string;
  program: SoulBehaviorProgram;
  objective_kind: z.infer<typeof ProgramObjectiveKind>;
  // Flat strings are intentional: Eluna's tiny JSON helper can extract these
  // and feed them into mod-playerbots through a bot self-whisper.
  strategy_plan: {
    non_combat_command: string;
    combat_command: string;
    applied: Array<{
      scope: "nc" | "co";
      strategy: string;
      enabled: boolean;
      source: "baseline" | "preference" | "disposition" | "reaction";
    }>;
    ignored: Array<{
      scope: "nc" | "co";
      strategy: string;
      enabled: boolean;
      reason: string;
    }>;
  };
  v2_plan?: {
    personality: {
      skill_tier: 0 | 1 | 2 | 3;
      verbosity: 0 | 1 | 2 | 3 | 4;
      aggression: 0 | 1 | 2 | 3;
      risk_tolerance: 0 | 1 | 2 | 3;
      politeness: 0 | 1 | 2;
      loyalty: 0 | 1 | 2;
      activity_pref: number;
      response_delay_ms: number;
      response_jitter_ms: number;
      mistake_rate: number;
    };
    stance_order: "passive" | "flee" | null;
    expected_non_combat_state: string;
    expected_combat_state: string;
  };
  model: string;
  tokens_in?: number;
  tokens_out?: number;
}

// ---------- /npc/dm (structured) --------------------------------------------

export const DmRequestSchema = z.object({
  encounter_id: z.string().min(1).max(64),
  boss_name: z.string().min(1).max(64),
  boss_persona: z.string().max(500).default(""),
  phase: z.number().int().min(1).default(1),
  hp_pct: z.number().min(0).max(100).default(100),
  recent_events: z.array(z.string()).max(10).default([]),
  allowed_adds: z.array(z.string()).default([]),
  max_phases: z.number().int().min(1).max(10).default(3),
});
export type DmRequest = z.infer<typeof DmRequestSchema>;

// What the LLM is allowed to return. Validated via structured outputs.
export const DmResponseSchema = z.object({
  say: z.string().describe("In-character line for the boss to speak."),
  emote: z
    .enum(["none", "roar", "laugh", "taunt", "point", "kneel"])
    .describe("Optional emote to play with the line."),
  spawn_adds: z
    .array(z.string())
    .describe(
      "Names of adds to spawn — must be a subset of allowed_adds passed in the request.",
    ),
  phase_transition: z
    .number()
    .nullable()
    .describe(
      "If present, transition to this phase number. null = stay in current phase.",
    ),
});
export type DmResponse = z.infer<typeof DmResponseSchema>;
