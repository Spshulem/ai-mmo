// Living World v3: universal, open-ended character life types (model-agnostic).

export interface EligibleDungeon {
  activity: number;
  map: number;
  size: number;
  min_lvl: number;
  max_lvl: number;
  name: string;
}

export interface EligibleBg {
  bg_type: number;
  name: string;
}

export interface ProfessionSkill {
  skill_id: number;
  value: number;
  max: number;
}

export interface NearbyPlayer {
  guid: number;
  name: string;
  level: number;
  is_bot: boolean;
  dist: number;
}

export interface BodyV3State {
  guid: number;
  name: string;
  level: number;
  class_id: number;
  race_id: number;
  team: "alliance" | "horde";
  xp: number;
  xp_locked: boolean;
  gold_copper: number;
  map: number;
  zone: number;
  area: number;
  x: number;
  y: number;
  z: number;
  alive: boolean;
  in_combat: boolean;
  in_bg: boolean;
  in_bg_queue: boolean;
  in_dungeon: boolean;
  in_raid: boolean;
  in_town: boolean;
  grouped: boolean;
  group_size: number;
  group_leader: number;
  guild_id: number;
  guild_name: string;
  professions: ProfessionSkill[];
  eligible_bgs: EligibleBg[];
  eligible_dungeons?: EligibleDungeon[];
  nearby_players: NearbyPlayer[];
  posture?: {
    archetype_id: number;
    econ_profile: number;
    solo: number;
    group: number;
    pvp: number;
    profession: number;
    social: number;
  };
}

export interface DriveVector {
  progression: number;  // XP, quests, leveling
  wealth: number;       // gold maximizing, AH flipping, crafting profit
  pvp: number;          // BGs, twinking, dueling, world PvP
  pve_group: number;    // 5-man dungeons, raids, group mastery
  social_guild: number; // guild leadership, parties, chat
  chill_explore: number;// towns, campfires, fishing, casual wandering
}

export type LifeArc =
  | "leveler"
  | "twink_pvp"
  | "ah_goblin"
  | "dungeon_runner"
  | "guild_social"
  | "gatherer_crafter"
  | "chill_explorer";

export interface SoulLifeV3 {
  guid: number;
  name: string;
  drives: DriveVector;
  arc: LifeArc;
  econProfile: 0 | 1 | 2;
  xpLocked: boolean;
  twinkTicks: number;
  lastLevel: number;
  lastXp: number;
  lastGold: number;
  lastSeenMs: number;
  stagnantTicks: number;
  bgTicks: number;
  dungeonTicks: number;
  lastActionLabel: string;
  lastDecisionMs: number;
}

export interface MarketQuote {
  house_id: number;
  item_entry: number;
  listings: number;
  total_units: number;
  bot_listings: number;
  min_unit: number;
  median_unit: number;
}

export interface MarketItemState {
  item_entry: number;
  ewmaListings: number;
  ewmaUnits: number;
  ewmaMinUnit: number;
  samples: number;
  lastBiasPct: number;
  lastQuoteAtMs: number;
}

export type V3Intent =
  | { kind: "continue"; reason: string }
  | {
      kind: "set_posture";
      solo: number;
      group: number;
      pvp: number;
      profession: number;
      social: number;
      econ_profile: 0 | 1 | 2;
      xp_lock?: boolean;
      reason: string;
    }
  | { kind: "pvp_queue"; bg_type: number; bg_name: string; reason: string }
  | { kind: "instance_launch"; activity: number; dungeon_name: string; reason: string }
  | { kind: "market_bias"; item_entry: number; bias_pct: number; reason: string };

export interface ExecutiveContext {
  body: BodyV3State;
  life: SoulLifeV3;
  marketHints: Array<{ item_entry: number; bias_pct: number; listings: number; min_unit: number }>;
  nowMs: number;
}

export interface ExecutiveDecision {
  intent: V3Intent;
  source: "local_v3" | "http_executive";
  latencyMs: number;
}

export interface ExecutiveRouter {
  readonly name: string;
  decide(ctx: ExecutiveContext): Promise<ExecutiveDecision>;
  observe?(event: Record<string, unknown>): Promise<void>;
}
