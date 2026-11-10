// Group-chat tactical classifier and the closed native vocabulary of the
// coordination family (F4). A line-for-line port of C.classify, ACTIONS,
// AB_OBJECTIVES, REPLIES and conversational() in
// lua/scripts/06_playerbot_coordination.lua: chat is perception, never proof,
// and known phrases compile only to this fixed command set. Both realms put the
// same command strings on the wire; the Forever engine maps them to PlayerbotV2.

export type CoordinationChannel = "party" | "raid" | "battleground";

export type IntentKind =
  | "quest_help"
  | "tank_lead"
  | "attack_enemy_flag_carrier"
  | "protect_flag_carrier"
  | "battleground_tactics"
  | "attack_leader_target"
  | "pull_leader_target"
  | "follow_leader"
  | "hold_position"
  | "retreat"
  | "dungeon_ready"
  | "quest_link_required";

export type Objective = "lumber_mill" | "gold_mine" | "blacksmith" | "stables" | "farm";

export interface Intent {
  kind: IntentKind;
  objective?: Objective;
  quest_id?: number;
}

export const ACTIONS: Partial<Record<IntentKind, string>> = {
  attack_enemy_flag_carrier: "do attack enemy flag carrier",
  protect_flag_carrier: "do bg protect fc",
  battleground_tactics: "do bg tactics",
  attack_leader_target: "do attack my target",
  pull_leader_target: "do pull my target",
  follow_leader: "do follow",
  hold_position: "do stay",
  retreat: "do flee",
};

/** Exact Arathi Basin node destinations (map 529, same geometry in Classic). */
export const AB_OBJECTIVES: Record<Objective, string> = {
  lumber_mill: "go 857.674;1146.16;11.529",
  gold_mine: "go 1144.9;850.049;-110.522",
  blacksmith: "go 978.269;1043.84;-44.4588",
  stables: "go 1167.98;1202.9;-56.4743",
  farm: "go 803.826;874.909;-55.2547",
};

export const ARATHI_BASIN_MAP = 529;

export const REPLIES: Partial<Record<IntentKind, readonly string[]>> = {
  attack_enemy_flag_carrier: ["trying efc", "trying to switch efc"],
  protect_flag_carrier: ["trying to peel to our fc", "trying to help fc"],
  battleground_tactics: ["trying that switch", "changing course"],
  attack_leader_target: ["trying your target", "trying to swap target"],
  pull_leader_target: ["trying the pull", "starting the pull if clear"],
  follow_leader: ["trying to stack on lead", "coming if pathing lets me"],
  hold_position: ["trying to hold here", "stopping here if clear"],
  retreat: ["trying to back out", "trying to fall back"],
};

/** Lua `%p`: ASCII punctuation. */
const PUNCT = /[!-/:-@[-`{-~]/g;

/** normalize() in 06_playerbot_coordination.lua. */
export function normalize(s: string | null | undefined): string {
  return (s ?? "")
    .toLowerCase()
    .replace(/\|c[0-9a-f]{8}/g, "")
    .replace(/\|r/g, "")
    .replace(PUNCT, " ")
    .replace(/\s+/g, " ")
    .replace(/^ /, "")
    .replace(/ $/, "");
}

/** Lua frontier pattern `%f[%a]word%f[%A]`. */
function word(text: string, w: string): boolean {
  return new RegExp(`(?<![a-z])${w}(?![a-z])`).test(text);
}

export function classify(message: string, channel: CoordinationChannel | string): Intent | null {
  const text = normalize(message);
  if (text === "" || text.length > 500) return null;
  const has = (needle: string) => text.includes(needle);
  const questMatch = /\|Hquest:(\d+)/.exec(message ?? "");
  const quest = questMatch ? Number(questMatch[1]) : NaN;
  if (Number.isFinite(quest) && (has("quest") || has("help") || has("do "))) {
    return { kind: "quest_help", quest_id: quest };
  }
  if (has("tank lead") || has("tank should lead") || has("let the tank lead") ||
      has("make the tank leader") || has("give the tank lead")) return { kind: "tank_lead" };
  if (channel === "battleground") {
    if (has("efc") || has("enemy flag carrier") || has("kill flag carrier")) return { kind: "attack_enemy_flag_carrier" };
    if (has("protect fc") || has("help fc") || has("escort flag") || has("our flag carrier")) return { kind: "protect_flag_carrier" };
    let objective: Objective | undefined;
    if (word(text, "lm") || has("lumber mill")) objective = "lumber_mill";
    else if (word(text, "gm") || has("gold mine") || has(" mines")) objective = "gold_mine";
    else if (word(text, "bs") || has("blacksmith") || has(" mid")) objective = "blacksmith";
    else if (word(text, "st") || has("stables")) objective = "stables";
    else if (has(" farm")) objective = "farm";
    if (objective) return { kind: "battleground_tactics", objective };
    if (/^go /.test(text) || word(text, "dr") ||
        has(" lumber mill") || has(" mines") || has(" blacksmith") ||
        has(" stables") || has(" farm") || has(" mid") || has(" tunnel") ||
        has(" roof") || has(" graveyard") || has(" flag room") || has(" base")) {
      return { kind: "battleground_tactics" };
    }
  }
  if (has("attack my target") || has("focus my target") || has("burn this") || has("kill this")) return { kind: "attack_leader_target" };
  if (has("pull my target") || text === "pull" || has("start the pull")) return { kind: "pull_leader_target" };
  if (has("follow") || has("stack on") || has("regroup") || has("come to me") || has("come here")) return { kind: "follow_leader" };
  if (has("hold here") || has("hold position") || has("stay here") || text === "wait" || has("defend here")) return { kind: "hold_position" };
  if (has("retreat") || has("fall back") || has("back out") || has("reset the fight")) return { kind: "retreat" };
  if (has("run a dungeon") || has("do a dungeon") || has("queue dungeon")) return { kind: "dungeon_ready" };
  if (has("this quest") || has("that quest") || has("quest together")) return { kind: "quest_link_required" };
  return null;
}

export function conversational(message: string): boolean {
  const text = normalize(message);
  return message.includes("?") || text.includes("where to") || text.includes("what is the plan") ||
    text.includes("what's the plan") || text.includes("who needs") || text.includes("anyone need") ||
    text.includes("ready check") || text === "ready";
}

/** command_for(intent, bot): an AB objective routes only inside Arathi Basin. */
export function commandFor(intent: Intent, botMap: number): string | null {
  if (intent.kind === "battleground_tactics" && intent.objective) {
    if (botMap !== ARATHI_BASIN_MAP) return null;
    return AB_OBJECTIVES[intent.objective] ?? null;
  }
  return ACTIONS[intent.kind] ?? null;
}

/** quest_reply(bot, quest): QuestStatus 0 none, 1 complete, 3 incomplete, 5 failed, 6 rewarded (same on both cores). */
export function questReply(status: number | null | undefined): [IntentKind | null, string] {
  if (status === 6) return [null, "already finished that quest"];
  if (status === 1) return [null, "already done with it - just need to turn it in"];
  if (status === 3) return ["follow_leader", "i have that quest too - grouping on it"];
  if (status === 5) return [null, "that quest is failed for me right now"];
  return [null, "i don't have that quest - try sharing it first"];
}

export function isRelativeKind(kind: IntentKind): boolean {
  return kind === "follow_leader" || kind === "hold_position" || kind === "attack_leader_target" || kind === "pull_leader_target";
}
