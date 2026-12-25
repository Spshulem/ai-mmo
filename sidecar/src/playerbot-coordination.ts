import { z } from "zod";

export const PlayerbotCoordinationChannelSchema = z.enum(["party", "raid", "battleground"]);
export const PlayerbotCoordinationIntentSchema = z.enum([
  "attack_enemy_flag_carrier", "protect_flag_carrier", "battleground_tactics",
  "attack_leader_target", "pull_leader_target", "follow_leader", "hold_position",
  "retreat", "quest_help", "tank_lead",
]);
export const PlayerbotCoordinationCommandSchema = z.enum([
  "do attack enemy flag carrier", "do bg protect fc", "do bg tactics",
  "do attack my target", "do pull my target", "do follow", "do stay", "do flee",
  "group.SetLeader",
  "go 857.674;1146.16;11.529", "go 1144.9;850.049;-110.522",
  "go 978.269;1043.84;-44.4588", "go 1167.98;1202.9;-56.4743",
  "go 803.826;874.909;-55.2547",
]);
export const PlayerbotCoordinationOutcomeSchema = z.enum(["issued", "completed", "rejected", "timeout"]);
const COMMAND_FOR_INTENT = {
  attack_enemy_flag_carrier: "do attack enemy flag carrier",
  protect_flag_carrier: new Set(["do bg protect fc"]),
  battleground_tactics: new Set([
    "do bg tactics", "go 857.674;1146.16;11.529", "go 1144.9;850.049;-110.522",
    "go 978.269;1043.84;-44.4588", "go 1167.98;1202.9;-56.4743",
    "go 803.826;874.909;-55.2547",
  ]),
  attack_leader_target: "do attack my target",
  pull_leader_target: "do pull my target",
  follow_leader: "do follow",
  hold_position: "do stay",
  retreat: "do flee",
  quest_help: null,
  tank_lead: "group.SetLeader",
} as const;
const COMMAND_FOR_OBJECTIVE = {
  lumber_mill: "go 857.674;1146.16;11.529",
  gold_mine: "go 1144.9;850.049;-110.522",
  blacksmith: "go 978.269;1043.84;-44.4588",
  stables: "go 1167.98;1202.9;-56.4743",
  farm: "go 803.826;874.909;-55.2547",
} as const;

// This is a receipt projection, never an action authorization. The native Lua
// adapter chooses from its own identical closed allowlist and reports observed
// state after dispatch. No model-authored command reaches Playerbots.
export const PlayerbotCoordinationEventSchema = z.object({
  character_guid: z.number().int().positive(),
  speaker_guid: z.number().int().positive(),
  correlation_id: z.string().uuid(),
  channel: PlayerbotCoordinationChannelSchema,
  intent: PlayerbotCoordinationIntentSchema,
  objective: z.enum(["lumber_mill", "gold_mine", "blacksmith", "stables", "farm"]).nullable().optional(),
  command: PlayerbotCoordinationCommandSchema.nullable().optional().default(null),
  outcome: PlayerbotCoordinationOutcomeSchema,
  reader_count: z.number().int().min(1).max(40),
  actor_count: z.number().int().min(1).max(8),
  speaker_is_playerbot: z.boolean(),
  map_id: z.number().int().min(0).max(2 ** 32 - 1),
  instance_id: z.number().int().min(0).max(2 ** 32 - 1),
  moved: z.boolean(),
  in_combat: z.boolean(),
  target_guid: z.number().int().nonnegative().nullable().optional(),
}).superRefine((event, context) => {
  const expected = COMMAND_FOR_INTENT[event.intent];
  const matches = expected instanceof Set ? expected.has(event.command as never) : event.command === expected;
  if (!matches && !(event.outcome === "rejected" && event.command === null)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["command"], message: "command does not match intent" });
  }
  const objectiveCommand = event.objective ? COMMAND_FOR_OBJECTIVE[event.objective] : null;
  if (event.objective && (event.intent !== "battleground_tactics" ||
      (event.command !== objectiveCommand && !(event.outcome === "rejected" && event.command === null)))) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["objective"], message: "objective does not match native command" });
  }
  if (!event.objective && typeof event.command === "string" && event.command.startsWith("go ")) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["objective"], message: "native objective command requires an objective" });
  }
  if (event.outcome !== "rejected" && event.command === null) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["command"], message: "non-rejected receipt requires a command" });
  }
});

export type PlayerbotCoordinationEvent = z.infer<typeof PlayerbotCoordinationEventSchema>;
