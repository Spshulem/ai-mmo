// Living World v3 shared types — strictly model-agnostic (zero proprietary internals).

export interface ProfessionSkill {
  skill_id: number;
  value: number;
  max: number;
}

export interface EligibleDungeon {
  activity: number;
  map: number;
  size: number;
  is_raid?: boolean;
  min_lvl: number;
  max_lvl: number;
  name: string;
}

export interface NearbyPlayerV3 {
  guid: number;
  name: string;
  level: number;
  is_bot: boolean;
  dist: number;
}

export interface CombatStatsV3 {
  pve_kills: number;
  boss_kills: number;
  pvp_kills: number;
  deaths: number;
  flee_saves: number;
  potions_used: number;
  defensive_casts?: number;
  combat_streak: number;
  best_streak: number;
}

export interface TacticsV3 {
  stance?: string;
  stance_id?: number;
  risk_tolerance: number;
  opener_aggression: number;
  flee_hp_pct: number;
  health_pot_pct: number;
  mana_pot_pct: number;
  pull_recovery_pct: number;
  skill_pace_bonus_pct: number;
  target_focus?: number;
  defensive_hp_pct?: number;
  pull_level_offset?: number;
  avoid_packs?: number;
  predicted_reward?: number;
  epistemic_sigma?: number;
  encounters?: number;
}

export interface BodyV3State {
  guid: number;
  name: string;
  level: number;
  xp: number;
  xp_next: number;
  xp_locked: boolean;
  class_id: number;
  race_id: number;
  gold_copper: number;
  bag_free: number;
  map: number;
  zone: number;
  area: number;
  x: number;
  y: number;
  z: number;
  alive: boolean;
  in_combat: boolean;
  hp_pct?: number;
  mana_pct?: number;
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
  archetype?: {
    id: number;
    name: string;
    solo: number;
    group: number;
    pvp: number;
    profession: number;
    social: number;
    econ_profile: number;
  };
  combat?: CombatStatsV3;
  tactics?: TacticsV3;
  posture?: {
    solo: number;
    group: number;
    pvp: number;
    profession: number;
    social: number;
    econ_profile: number;
  };
  eligible_bgs?: Array<{ bg_type: number; name: string }>;
  eligible_dungeons?: EligibleDungeon[];
  nearby_players: NearbyPlayerV3[];
}

export interface DriveVector {
  progression: number;
  wealth: number;
  pvp: number;
  pve_group: number;
  social_guild: number;
  chill_explore: number;
}

export type LifeArc =
  | "leveler"
  | "twink_pvp"
  | "dungeon_runner"
  | "ah_goblin"
  | "gatherer_crafter"
  | "guild_social"
  | "chill_explorer";

export interface SoulLifeV3 {
  guid: number;
  name: string;
  classId?: number;
  drives: DriveVector;
  arc: LifeArc;
  econProfile: 0 | 1 | 2;
  xpLocked: boolean;
  twinkTicks: number;
  lastLevel: number;
  lastXp: number;
  lastGold: number;
  lastPveKills: number;
  lastBossKills: number;
  lastPvpKills: number;
  lastDeaths: number;
  lastFleeSaves: number;
  lastPotionsUsed: number;
  lastDefensiveCasts: number;
  lastTacticsKey: string;
  lastTacticalStance: string;
  lastSeenMs: number;
  stagnantTicks: number;
  bgTicks: number;
  dungeonTicks: number;
  lastSessionGen?: number;
  lastAppliedBiasPct?: number;
  lastAppliedBiasAtMs?: number;
  lastActionLabel: string;
  lastDecisionMs: number;
}

export interface AuctionOutcomeEvent {
  event_kind: "auction_outcome";
  outcome: "sold" | "expired" | "cancelled";
  mail_id: number;
  auction_id: number;
  seller_guid: number;
  item_entry: number;
  qty: number;
  gross_copper: number;
  net_copper: number;
  unit_price_copper: number;
  deposit_copper: number;
  bias_pct_at_post: number;
  scarcity_at_post: number;
  listings_at_post: number;
  house_id: number;
  time_to_clear_sec: number;
  buyer_is_ahbot: boolean;
  matched_listing: boolean;
  seller_level: number;
  seller_class_id: number;
}

export interface OutcomeDeltaV3 {
  soul_id: number;
  dt_sec: number;
  xp_delta: number;
  level_delta: number;
  gold_delta: number;
  pve_kills_delta: number;
  boss_kills_delta: number;
  pvp_kills_delta: number;
  deaths_delta: number;
  flee_saves_delta: number;
  potions_used_delta: number;
  defensive_casts_delta: number;
  combat_streak: number;
  stagnant_ticks: number;
  has_signal: boolean;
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
  samples: number;
  ewmaMinUnit: number;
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
  | { kind: "instance_launch"; activity: number; dungeon_name: string; is_raid?: boolean; reason: string }
  | { kind: "market_bias"; item_entry: number; bias_pct: number; reason: string };

export interface ExecutiveContext {
  body: BodyV3State;
  life: SoulLifeV3;
  marketHints: Array<{ item_entry: number; bias_pct: number; listings: number; min_unit: number }>;
  nowMs: number;
}

export interface ExecutiveDecision {
  intent: V3Intent;
  tactics?: TacticsV3;
  pricing_bias_pct?: number;
  pricing_arm?: string;
  source: "local_v3" | "http_executive";
  latencyMs: number;
}

export interface ExecutiveRouter {
  readonly name: string;
  decide(ctx: ExecutiveContext): Promise<ExecutiveDecision>;
  observe?(event: Record<string, unknown>): Promise<boolean>;
  observeAuction?(event: AuctionOutcomeEvent): Promise<boolean>;
}
