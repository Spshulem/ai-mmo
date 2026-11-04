import { z } from "zod";

// This is deliberately separate from the general conversation schema. Group
// requests may produce only the small command set verified against the pinned
// mod-playerbots revision; model-authored command text is never executable.
export const PlayerbotGroupRoleSchema = z.enum(["auto", "tank", "healer", "damage"]);

export const PlayerbotGroupIntentSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("invite") }),
  z.object({ kind: z.literal("accept") }),
  z.object({ kind: z.literal("follow") }),
  z.object({ kind: z.literal("role"), role: PlayerbotGroupRoleSchema }),
  z.object({ kind: z.literal("queue") }),
  z.object({ kind: z.literal("leave") }),
  z.object({ kind: z.literal("status") }),
]);
export type PlayerbotGroupIntent = z.infer<typeof PlayerbotGroupIntentSchema>;

export const PlayerbotGroupCommandSchema = z.enum(["invite", "lfg 5", "follow", "leave"]);
export type PlayerbotGroupCommand = z.infer<typeof PlayerbotGroupCommandSchema>;

export const PlayerbotGroupCompletionSchema = z.enum([
  "grouped",
  "following",
  "party_filled",
  "follow_after_group",
  "ungrouped",
  "guidance",
  "status",
]);

export const PlayerbotGroupActionSchema = z.object({
  intent: PlayerbotGroupIntentSchema,
  chat_command: PlayerbotGroupCommandSchema.nullable(),
  completion: PlayerbotGroupCompletionSchema,
  acknowledgement: z.string().min(1).max(240),
  timeout_ms: z.number().int().min(500).max(5_000),
  fanout_limit: z.number().int().min(1).max(4),
  follow_after_group: z.boolean(),
});
export type PlayerbotGroupAction = z.infer<typeof PlayerbotGroupActionSchema>;

export const PlayerbotGroupActionResponseSchema = z.object({
  say: z.string().min(1).max(500),
  group_action: PlayerbotGroupActionSchema,
});
export type PlayerbotGroupActionResponse = z.infer<typeof PlayerbotGroupActionResponseSchema>;

export interface PlayerbotGroupContext {
  grouped: boolean;
  bot_in_other_group: boolean;
  sender_is_leader: boolean;
  allow_all_proven: boolean;
  in_lfg: boolean;
  in_dungeon: boolean;
  member_count: number;
}

export const PlayerbotGroupContextSchema = z.object({
  grouped: z.boolean(),
  bot_in_other_group: z.boolean(),
  sender_is_leader: z.boolean(),
  allow_all_proven: z.boolean(),
  in_lfg: z.boolean(),
  in_dungeon: z.boolean(),
  member_count: z.number().int().min(0).max(40),
});

function normalized(message: string): string {
  return message.trim().toLowerCase().replace(/\s+/g, " ");
}

export function classifyPlayerbotGroupIntent(message: string): PlayerbotGroupIntent | null {
  const text = normalized(message);
  if (!text || text.length > 500) return null;

  if (/\b(party|group|lfg|dungeon) status\b/.test(text) ||
      /\bwho(?:'s| is) (?:in|with) (?:the |our )?(?:party|group)\b/.test(text)) {
    return { kind: "status" };
  }
  if (/\b(leave|quit|drop|exit) (?:the |our )?(?:party|group)\b/.test(text) ||
      /\bdisband\b/.test(text)) {
    return { kind: "leave" };
  }
  if (/\b(queue|finder|lfg|dungeon finder)\b/.test(text) ||
      /\b(run|do|find|enter) (?:a |the )?dungeon\b/.test(text) ||
      /\bdungeon (?:run|together)\b/.test(text)) {
    return { kind: "queue" };
  }
  if (/\b(tank|healer|heal|dps|damage|role)\b/.test(text)) {
    const role = /\btank\b/.test(text)
      ? "tank"
      : /\b(healer|heal)\b/.test(text)
        ? "healer"
        : /\b(dps|damage)\b/.test(text)
          ? "damage"
          : "auto";
    return { kind: "role", role };
  }
  if (/\b(follow|come with|stick with|stay with)\b/.test(text)) {
    return { kind: "follow" };
  }
  if (/\b(invite me|send me (?:a |the )?invite|make (?:me|us) (?:a |the )?party)\b/.test(text)) {
    return { kind: "invite" };
  }
  if (/\b(join|accept) (?:my |the |our )?(?:invite|party|group)\b/.test(text) ||
      /\bgroup up\b/.test(text)) {
    return { kind: "accept" };
  }
  return null;
}

// The pinned `lfg [5]` chat action is a role-balanced party-fill action. It
// does not submit a human-led group to Dungeon Finder; the real group leader
// performs that UI action and Playerbots' packet handlers answer role checks,
// proposals, and teleports. Keep that boundary truthful in every response.
export function buildPlayerbotGroupAction(
  intentInput: PlayerbotGroupIntent,
  context: PlayerbotGroupContext,
): PlayerbotGroupAction {
  const intent = PlayerbotGroupIntentSchema.parse(intentInput);
  context = PlayerbotGroupContextSchema.parse(context);
  let action: PlayerbotGroupAction;

  switch (intent.kind) {
    case "invite":
      action = {
        intent,
        chat_command: context.grouped || context.bot_in_other_group ? null : "invite",
        completion: "grouped",
        acknowledgement: context.grouped
          ? "We are already in a party together."
          : context.bot_in_other_group
            ? "I already belong to another party and cannot invite you."
          : "I will send you a party invitation.",
        timeout_ms: 4_000,
        fanout_limit: 1,
        follow_after_group: false,
      };
      break;
    case "accept":
      action = {
        intent,
        chat_command: context.grouped || context.bot_in_other_group ? null : "lfg 5",
        completion: "grouped",
        acknowledgement: context.grouped
          ? "I am already in your party."
          : context.bot_in_other_group
            ? "I already belong to another party and will not abandon its leader."
          : "I will join if the pinned role-balanced party has a place for me.",
        timeout_ms: 5_000,
        fanout_limit: 1,
        follow_after_group: false,
      };
      break;
    case "follow":
      if (context.grouped && context.sender_is_leader && context.allow_all_proven) {
        action = {
          intent,
          chat_command: "follow",
          completion: "following",
          acknowledgement: "You are the party leader and my ownership is verified; I will follow you.",
          timeout_ms: 4_000,
          fanout_limit: 1,
          follow_after_group: false,
        };
      } else if (context.grouped) {
        action = {
          intent,
          chat_command: null,
          completion: "guidance",
          acknowledgement: context.sender_is_leader
            ? "You lead this party, but Playerbots ownership is not proven, so I will not issue follow."
            : "Only my current party leader can direct my follow behavior.",
          timeout_ms: 1_000,
          fanout_limit: 1,
          follow_after_group: false,
        };
      } else if (context.bot_in_other_group) {
        action = {
          intent,
          chat_command: null,
          completion: "guidance",
          acknowledgement: "I already belong to another party and cannot follow you.",
          timeout_ms: 1_000,
          fanout_limit: 1,
          follow_after_group: false,
        };
      } else {
        action = {
          intent,
          chat_command: "lfg 5",
          completion: "follow_after_group",
          acknowledgement: "I will join your party first; follow is attempted only after ownership and leadership are observed.",
          timeout_ms: 5_000,
          fanout_limit: 1,
          follow_after_group: true,
        };
      }
      break;
    case "role":
      action = {
        intent,
        chat_command: null,
        completion: "guidance",
        acknowledgement:
          "Playerbots derives my Dungeon Finder role from my class and specialization; this pinned build has no safe chat command that overrides it.",
        timeout_ms: 1_000,
        fanout_limit: 1,
        follow_after_group: false,
      };
      break;
    case "queue":
      action = {
        intent,
        chat_command: context.grouped || context.bot_in_other_group ? null : "lfg 5",
        completion: context.grouped || context.bot_in_other_group ? "guidance" : "party_filled",
        acknowledgement: context.grouped
          ? "The human party leader must submit the Dungeon Finder queue; I will answer its role check and proposal."
          : context.bot_in_other_group
            ? "I already belong to another party and will not start a competing party fill."
            : "I will ask up to four eligible nearby mapped souls to fill a role-balanced party; the human leader must then submit Dungeon Finder.",
        timeout_ms: context.grouped ? 1_000 : 5_000,
        fanout_limit: context.grouped || context.bot_in_other_group ? 1 : 4,
        follow_after_group: false,
      };
      break;
    case "leave":
      action = {
        intent,
        chat_command: context.grouped ? "leave" : null,
        completion: "ungrouped",
        acknowledgement: context.grouped
          ? "I will leave the party cleanly."
          : "I am not currently in a party.",
        timeout_ms: 4_000,
        fanout_limit: 1,
        follow_after_group: false,
      };
      break;
    case "status":
      action = {
        intent,
        chat_command: null,
        completion: "status",
        acknowledgement: context.in_dungeon
          ? "The party is inside a dungeon."
          : context.in_lfg
            ? "The party is waiting in Dungeon Finder."
            : context.grouped
              ? `The party has ${context.member_count} members and is not currently in Dungeon Finder.`
              : "I am not currently in a party.",
        timeout_ms: 1_000,
        fanout_limit: 1,
        follow_after_group: false,
      };
      break;
  }

  return PlayerbotGroupActionSchema.parse(action);
}

export function buildPlayerbotGroupResponse(
  say: string,
  intent: PlayerbotGroupIntent,
  context: PlayerbotGroupContext,
): PlayerbotGroupActionResponse {
  return PlayerbotGroupActionResponseSchema.parse({
    say,
    group_action: buildPlayerbotGroupAction(intent, context),
  });
}

export function playerbotGroupPromptHint(action: {
  acknowledgement: string;
  chat_command: string | null;
  fanout_limit: number;
}): string {
  return [
    "Respond in character, but do not claim an action succeeded before its acknowledgement.",
    action.acknowledgement,
    action.chat_command
      ? `A bounded Playerbots command will be attempted after this reply: ${action.chat_command}.`
      : "No Playerbots command will be issued for this request.",
    action.fanout_limit > 1
      ? `The adapter may fan this verified command out to at most ${action.fanout_limit} eligible mapped nearby bots.`
      : "The adapter targets only the addressed mapped bot.",
  ].join(" ");
}

// ---------- WoW Forever (PlayerbotV2) closed command surface ----------------
// Verified against PlayerbotV2's PlayerbotAPI.cpp, LfgBotFill.h, and
// BotCommandParser.cpp (IsAuthorized + /setrole). Model-authored text is still
// never executable; only this closed enum can cross back to C++.

export const ForeverPlayerbotGroupCommandSchema = z.enum([
  "invite",
  "accept",
  "lfg_fill",
  "follow",
  "leave",
  "setrole tank",
  "setrole healer",
  "setrole dps",
  "setrole clear",
]);
export type ForeverPlayerbotGroupCommand = z.infer<typeof ForeverPlayerbotGroupCommandSchema>;

export const ForeverPlayerbotGroupActionSchema = z.object({
  intent: PlayerbotGroupIntentSchema,
  chat_command: ForeverPlayerbotGroupCommandSchema.nullable(),
  completion: PlayerbotGroupCompletionSchema,
  acknowledgement: z.string().min(1).max(240),
  timeout_ms: z.number().int().min(500).max(5_000),
  fanout_limit: z.number().int().min(1).max(4),
  follow_after_group: z.boolean(),
});
export type ForeverPlayerbotGroupAction = z.infer<typeof ForeverPlayerbotGroupActionSchema>;

export const ForeverPlayerbotGroupActionResponseSchema = z.object({
  say: z.string().min(1).max(500),
  group_action: ForeverPlayerbotGroupActionSchema,
});
export type ForeverPlayerbotGroupActionResponse = z.infer<
  typeof ForeverPlayerbotGroupActionResponseSchema
>;

export function buildForeverPlayerbotGroupAction(
  intentInput: PlayerbotGroupIntent,
  context: PlayerbotGroupContext,
): ForeverPlayerbotGroupAction {
  const intent = PlayerbotGroupIntentSchema.parse(intentInput);
  context = PlayerbotGroupContextSchema.parse(context);
  let action: ForeverPlayerbotGroupAction;

  switch (intent.kind) {
    case "invite":
      action = {
        intent,
        chat_command: context.grouped || context.bot_in_other_group ? null : "invite",
        completion: "grouped",
        acknowledgement: context.grouped
          ? "We are already in a party together."
          : context.bot_in_other_group
            ? "I already belong to another party and cannot invite you."
            : "I will send you a party invitation.",
        timeout_ms: 4_000,
        fanout_limit: 1,
        follow_after_group: false,
      };
      break;
    case "accept":
      action = {
        intent,
        chat_command: context.grouped || context.bot_in_other_group ? null : "accept",
        completion: "grouped",
        acknowledgement: context.grouped
          ? "I am already in your party."
          : context.bot_in_other_group
            ? "I already belong to another party and will not abandon its leader."
            : "I will join your party if an invite or open party slot is available.",
        timeout_ms: 5_000,
        fanout_limit: 1,
        follow_after_group: false,
      };
      break;
    case "follow":
      if (context.grouped && context.sender_is_leader && context.allow_all_proven) {
        action = {
          intent,
          chat_command: "follow",
          completion: "following",
          acknowledgement: "You lead our party and have command authority; I will follow you.",
          timeout_ms: 4_000,
          fanout_limit: 1,
          follow_after_group: false,
        };
      } else if (context.grouped) {
        action = {
          intent,
          chat_command: null,
          completion: "guidance",
          acknowledgement: context.sender_is_leader
            ? "I am bound to another owner and cannot take follow orders without owner authority."
            : "Only my current party leader can direct my follow behavior.",
          timeout_ms: 1_000,
          fanout_limit: 1,
          follow_after_group: false,
        };
      } else if (context.bot_in_other_group) {
        action = {
          intent,
          chat_command: null,
          completion: "guidance",
          acknowledgement: "I already belong to another party and cannot follow you.",
          timeout_ms: 1_000,
          fanout_limit: 1,
          follow_after_group: false,
        };
      } else {
        action = {
          intent,
          chat_command: "accept",
          completion: "follow_after_group",
          acknowledgement:
            "I will join your party first and follow once party leadership and authority are verified.",
          timeout_ms: 5_000,
          fanout_limit: 1,
          follow_after_group: true,
        };
      }
      break;
    case "role": {
      const roleCommand =
        intent.role === "tank"
          ? ("setrole tank" as const)
          : intent.role === "healer"
            ? ("setrole healer" as const)
            : intent.role === "damage"
              ? ("setrole dps" as const)
              : ("setrole clear" as const);
      if (context.grouped && context.sender_is_leader && context.allow_all_proven) {
        action = {
          intent,
          chat_command: roleCommand,
          completion: "status",
          acknowledgement:
            intent.role === "auto"
              ? "I will clear my pinned role override and return to my spec role."
              : `I will switch my party role override to ${intent.role}.`,
          timeout_ms: 3_000,
          fanout_limit: 1,
          follow_after_group: false,
        };
      } else {
        action = {
          intent,
          chat_command: null,
          completion: "guidance",
          acknowledgement: context.grouped
            ? "Only an authorized party leader can override my role."
            : "Group with me first so an authorized party leader can assign my role.",
          timeout_ms: 1_000,
          fanout_limit: 1,
          follow_after_group: false,
        };
      }
      break;
    }
    case "queue":
      if (context.bot_in_other_group) {
        action = {
          intent,
          chat_command: null,
          completion: "guidance",
          acknowledgement: "I already belong to another party and will not start a competing group fill.",
          timeout_ms: 1_000,
          fanout_limit: 1,
          follow_after_group: false,
        };
      } else if (context.grouped && (!context.sender_is_leader || context.member_count >= 5 || context.in_dungeon)) {
        action = {
          intent,
          chat_command: null,
          completion: "guidance",
          acknowledgement: !context.sender_is_leader
            ? "Only the party leader can fill the party or queue Group Finder."
            : context.in_dungeon
              ? "Our party is already inside a dungeon."
              : "Our five-player party is already full; the party leader can queue Group Finder.",
          timeout_ms: 1_000,
          fanout_limit: 1,
          follow_after_group: false,
        };
      } else {
        action = {
          intent,
          chat_command: "lfg_fill",
          completion: "party_filled",
          acknowledgement:
            "I will ask PlayerbotV2 to fill open party roles with level-matched companions; the human leader chooses the dungeon.",
          timeout_ms: 5_000,
          fanout_limit: 4,
          follow_after_group: false,
        };
      }
      break;
    case "leave":
      action = {
        intent,
        chat_command: context.grouped && context.allow_all_proven ? "leave" : null,
        completion: context.grouped && !context.allow_all_proven ? "guidance" : "ungrouped",
        acknowledgement: !context.grouped
          ? "I am not currently in a party."
          : !context.allow_all_proven
            ? "Only my owner or authorized leader can dismiss me from the party."
            : "I will leave the party cleanly.",
        timeout_ms: context.grouped && context.allow_all_proven ? 4_000 : 1_000,
        fanout_limit: 1,
        follow_after_group: false,
      };
      break;
    case "status":
      action = {
        intent,
        chat_command: null,
        completion: "status",
        acknowledgement: context.in_dungeon
          ? "The party is inside a dungeon."
          : context.in_lfg
            ? "The party is listed in Group Finder."
            : context.grouped
              ? `The party has ${context.member_count} members and is not currently queued.`
              : "I am not currently in a party.",
        timeout_ms: 1_000,
        fanout_limit: 1,
        follow_after_group: false,
      };
      break;
  }

  return ForeverPlayerbotGroupActionSchema.parse(action);
}
