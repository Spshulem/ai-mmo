// Open-ended 6-drive life dynamics: zero hardcoded playstyles or scenario rails.
// Playstyles (twink, AH goblin, dungeon runner, guildie, leveler, explorer) emerge
// from continuous drives shaped by real lived outcomes.

import type { BodyV3State, DriveVector, LifeArc, OutcomeDeltaV3, SoulLifeV3, V3Intent } from "./types.ts";

const TWINK_BRACKETS = new Set([19, 29, 39, 49]);

function clamp01(x: number): number {
  if (!Number.isFinite(x)) return 0.15;
  return Math.max(0.05, Math.min(0.95, x));
}

export function normalizeDrives(d: DriveVector): DriveVector {
  const vals = [
    clamp01(d.progression),
    clamp01(d.wealth),
    clamp01(d.pvp),
    clamp01(d.pve_group),
    clamp01(d.social_guild),
    clamp01(d.chill_explore),
  ];
  const sum = vals.reduce((a, b) => a + b, 0) || 1;
  return {
    progression: vals[0]! / sum,
    wealth: vals[1]! / sum,
    pvp: vals[2]! / sum,
    pve_group: vals[3]! / sum,
    social_guild: vals[4]! / sum,
    chill_explore: vals[5]! / sum,
  };
}

/** Seed heterogeneous initial inclinations per character (mutable by lived outcomes). */
export function initialDrivesFor(guid: number, classId: number, level: number): DriveVector {
  let h = (Math.imul(guid ^ 0x9e3779b9, 2654435761) >>> 0) || 1;
  const next = () => {
    h = (Math.imul(h ^ (h >>> 15), 2246822519) >>> 0);
    return ((h >>> 8) & 0xffff) / 65535;
  };
  const base: DriveVector = {
    progression: level >= 60 ? 0.08 : 0.25 + next() * 0.35,
    wealth: 0.12 + next() * 0.35,
    pvp: 0.12 + next() * 0.38,
    pve_group: 0.14 + next() * 0.36,
    social_guild: 0.10 + next() * 0.28,
    chill_explore: 0.08 + next() * 0.22,
  };
  // Light class flavor (never deterministic)
  if (classId === 4 || classId === 3) base.pvp += 0.06;       // Rogue / Hunter
  if (classId === 1 || classId === 2 || classId === 5) base.pve_group += 0.06; // Warrior / Paladin / Priest
  return normalizeDrives(base);
}

export function classifyArc(d: DriveVector, body: BodyV3State, xpLocked: boolean): LifeArc {
  if (xpLocked && TWINK_BRACKETS.has(body.level)) return "twink_pvp";
  const ranked: Array<[LifeArc, number]> = [
    ["leveler", body.level >= 60 ? d.progression * 0.2 : d.progression],
    ["ah_goblin", d.wealth],
    ["twink_pvp", d.pvp],
    ["dungeon_runner", d.pve_group],
    ["guild_social", d.social_guild],
    ["chill_explorer", d.chill_explore],
  ];
  ranked.sort((a, b) => b[1] - a[1]);
  const top = ranked[0]![0];
  if (top === "ah_goblin" && body.professions.length > 0 && d.wealth < 0.30) return "gatherer_crafter";
  return top;
}

export function createLifeState(body: BodyV3State, nowMs: number): SoulLifeV3 {
  const drives = initialDrivesFor(body.guid, body.class_id, body.level);
  const arc = classifyArc(drives, body, body.xp_locked);
  const econProfile: 0 | 1 | 2 = drives.wealth >= 0.28 ? 2 : drives.wealth <= 0.12 ? 0 : 1;
  return {
    guid: body.guid,
    name: body.name,
    classId: body.class_id,
    drives,
    arc,
    econProfile,
    xpLocked: body.xp_locked,
    twinkTicks: 0,
    lastLevel: body.level,
    lastXp: body.xp,
    lastGold: body.gold_copper,
    lastPveKills: body.combat?.pve_kills ?? 0,
    lastBossKills: body.combat?.boss_kills ?? 0,
    lastPvpKills: body.combat?.pvp_kills ?? 0,
    lastDeaths: body.combat?.deaths ?? 0,
    lastFleeSaves: body.combat?.flee_saves ?? 0,
    lastPotionsUsed: body.combat?.potions_used ?? 0,
    lastDefensiveCasts: body.combat?.defensive_casts ?? 0,
    lastTacticsKey: "",
    lastTacticalStance: "default",
    lastSeenMs: nowMs,
    stagnantTicks: 0,
    bgTicks: 0,
    dungeonTicks: 0,
    lastActionLabel: `exploring zone ${body.zone}`,
    lastDecisionMs: 0,
  };
}

/** Update character drives organically from observed real-world deltas. */
export function applyObservedOutcomes(life: SoulLifeV3, body: BodyV3State, nowMs: number): OutcomeDeltaV3 {
  const d = { ...life.drives };
  const dtSec = Math.max(1, Math.round((nowMs - life.lastSeenMs) / 1000));
  const levelDelta = Math.max(0, body.level - life.lastLevel);
  const leveledUp = levelDelta > 0;
  const xpDelta = leveledUp ? Math.max(body.xp, 500) : Math.max(0, body.xp - life.lastXp);
  const gainedXp = xpDelta > 0 || leveledUp;
  const goldDelta = body.gold_copper - life.lastGold;
  const curPve = body.combat?.pve_kills ?? life.lastPveKills;
  const curBoss = body.combat?.boss_kills ?? life.lastBossKills;
  const curPvp = body.combat?.pvp_kills ?? life.lastPvpKills;
  const curDeaths = body.combat?.deaths ?? life.lastDeaths;
  const curFlee = body.combat?.flee_saves ?? life.lastFleeSaves;
  const curPots = body.combat?.potions_used ?? life.lastPotionsUsed;
  const curDef = body.combat?.defensive_casts ?? life.lastDefensiveCasts;
  const pveKillsDelta = Math.max(0, curPve - life.lastPveKills);
  const bossKillsDelta = Math.max(0, curBoss - life.lastBossKills);
  const pvpKillsDelta = Math.max(0, curPvp - life.lastPvpKills);
  const deathsDelta = Math.max(0, curDeaths - life.lastDeaths);
  const fleeSavesDelta = Math.max(0, curFlee - life.lastFleeSaves);
  const potionsUsedDelta = Math.max(0, curPots - life.lastPotionsUsed);
  const defensiveCastsDelta = Math.max(0, curDef - life.lastDefensiveCasts);

  if (leveledUp) {
    d.progression += 0.04;
    d.pve_group += 0.02;
    life.stagnantTicks = 0;
  } else if (gainedXp) {
    d.progression += 0.015;
    life.stagnantTicks = 0;
  } else if (!body.in_bg && !body.in_dungeon && !body.in_town) {
    life.stagnantTicks += 1;
    // Boredom / diminishing returns: stagnant grinding pushes toward group, wealth/upgrades, or PvP!
    if (life.stagnantTicks >= 4) {
      d.progression = Math.max(0.05, d.progression - 0.02);
      d.pve_group += 0.015;
      d.wealth += 0.01;
      d.pvp += 0.01;
    }
  }

  // Real gold gains reinforce AH/wealth drive (emergent AH goblins!)
  if (goldDelta >= 5000) {
    d.wealth += 0.035;
  } else if (goldDelta <= -10000 && body.gold_copper < 20000) {
    // Low on gold -> motivate farming / AH selling
    d.wealth += 0.02;
  }

  if (body.in_bg) {
    life.bgTicks += 1;
    d.pvp += 0.015;
    if (life.xpLocked) life.twinkTicks += 1;
  } else if (life.xpLocked && TWINK_BRACKETS.has(body.level)) {
    life.twinkTicks += 1;
  }

  if (body.in_dungeon || body.in_raid) {
    life.dungeonTicks += 1;
    d.pve_group += 0.025;
    d.social_guild += 0.015;
  }

  if (body.guild_id > 0 && body.grouped) {
    d.social_guild += 0.01;
  }

  if (!body.alive) {
    // Dying nudges toward grouping up or buying gear upgrades on AH
    d.pve_group += 0.02;
    d.wealth += 0.015;
  }

  // Organic twink lifecycle: after many ticks locked as a twink, PvP drive gently saturates
  // so characters aren't frozen forever — they can eventually unlock XP and push to 60!
  if (life.xpLocked && life.twinkTicks > 40) {
    d.pvp = Math.max(0.08, d.pvp - 0.02);
    d.progression += 0.025;
  }

  if (bossKillsDelta > 0) d.pve_group += 0.04;
  if (pvpKillsDelta > 0) d.pvp += 0.025;
  if (deathsDelta > 0) {
    d.pve_group += 0.015;
    d.wealth += 0.01;
  }

  life.drives = normalizeDrives(d);
  life.lastLevel = body.level;
  life.lastXp = body.xp;
  life.lastGold = body.gold_copper;
  life.lastPveKills = curPve;
  life.lastBossKills = curBoss;
  life.lastPvpKills = curPvp;
  life.lastDeaths = curDeaths;
  life.lastFleeSaves = curFlee;
  life.lastPotionsUsed = curPots;
  life.lastDefensiveCasts = curDef;
  life.lastSeenMs = nowMs;
  life.xpLocked = body.xp_locked;
  life.econProfile = life.drives.wealth >= 0.26 ? 2 : life.drives.wealth <= 0.12 ? 0 : 1;
  life.arc = classifyArc(life.drives, body, life.xpLocked);

  const hasSignal =
    pveKillsDelta > 0 ||
    bossKillsDelta > 0 ||
    pvpKillsDelta > 0 ||
    deathsDelta > 0 ||
    fleeSavesDelta > 0 ||
    xpDelta > 0 ||
    levelDelta > 0 ||
    Math.abs(goldDelta) >= 100 ||
    life.stagnantTicks >= 4;

  return {
    soul_id: life.guid,
    dt_sec: dtSec,
    xp_delta: xpDelta,
    level_delta: levelDelta,
    gold_delta: goldDelta,
    pve_kills_delta: pveKillsDelta,
    boss_kills_delta: bossKillsDelta,
    pvp_kills_delta: pvpKillsDelta,
    deaths_delta: deathsDelta,
    flee_saves_delta: fleeSavesDelta,
    potions_used_delta: potionsUsedDelta,
    defensive_casts_delta: defensiveCastsDelta,
    combat_streak: body.combat?.combat_streak ?? 0,
    stagnant_ticks: life.stagnantTicks,
    has_signal: hasSignal,
  };
}

/** Decide whether to lock or unlock XP organically (emergent L19/29/39/49 twinking). */
export function desiredXpLock(life: SoulLifeV3, body: BodyV3State): boolean | undefined {
  if (body.level >= 60) return body.xp_locked ? false : undefined;
  if (!body.xp_locked && TWINK_BRACKETS.has(body.level) && life.drives.pvp >= 0.24) {
    return true;
  }
  if (body.xp_locked && (life.drives.pvp < 0.16 || !TWINK_BRACKETS.has(body.level))) {
    return false;
  }
  return undefined;
}

/** Pick the next open-ended motor action from ALL live legal affordances. */
export function selectLocalIntent(
  life: SoulLifeV3,
  body: BodyV3State,
  marketHints: Array<{ item_entry: number; bias_pct: number; listings: number; min_unit: number }>,
): V3Intent {
  if (!body.alive || body.in_combat || body.in_bg || body.in_dungeon || body.in_raid) {
    return { kind: "continue", reason: "busy_in_active_gameplay" };
  }

  // 1. Check if XP-lock or BotArchetype posture needs an organic shift
  const wantLock = desiredXpLock(life, body);
  const postureDrift =
    !body.posture ||
    body.posture.econ_profile !== life.econProfile ||
    Math.abs(body.posture.pvp - life.drives.pvp) > 0.12 ||
    Math.abs(body.posture.group - life.drives.pve_group) > 0.12 ||
    Math.abs(body.posture.profession - life.drives.wealth) > 0.12 ||
    wantLock !== undefined;

  if (postureDrift) {
    return {
      kind: "set_posture",
      solo: Number(life.drives.progression.toFixed(3)),
      group: Number(life.drives.pve_group.toFixed(3)),
      pvp: Number(life.drives.pvp.toFixed(3)),
      profession: Number(life.drives.wealth.toFixed(3)),
      social: Number((life.drives.social_guild + life.drives.chill_explore).toFixed(3)),
      econ_profile: life.econProfile,
      ...(wantLock !== undefined ? { xp_lock: wantLock } : {}),
      reason: wantLock === true
        ? `emergent_twink_L${body.level}`
        : wantLock === false
          ? `twink_graduation_L${body.level}`
          : `align_posture_${life.arc}`,
    };
  }

  // 2. Wealth-driven AH pricing elasticity adjustment (if market scanner spotted scarcity/glut)
  if (life.drives.wealth >= 0.22 && marketHints.length > 0) {
    const strongest = marketHints.reduce((a, b) => (Math.abs(b.bias_pct) > Math.abs(a.bias_pct) ? b : a));
    if (Math.abs(strongest.bias_pct) >= 6) {
      return {
        kind: "market_bias",
        item_entry: strongest.item_entry,
        bias_pct: strongest.bias_pct,
        reason: strongest.bias_pct > 0 ? "ah_scarcity_markup" : "ah_oversupply_markdown",
      };
    }
  }

  // 3. Autonomous ANY-dungeon launch when PvE-group drive is high and eligible dungeons exist
  const dungeons = body.eligible_dungeons ?? [];
  if (life.drives.pve_group >= 0.27 && !body.grouped && dungeons.length > 0) {
    const pick = dungeons[(life.guid + Math.floor(life.lastSeenMs / 60_000)) % dungeons.length]!;
    return {
      kind: "instance_launch",
      activity: pick.activity,
      dungeon_name: pick.name,
      is_raid: Boolean(pick.is_raid || pick.size > 5),
      reason: `pve_drive_launch_${pick.name}`,
    };
  }

  // 4. Queue ANY eligible Battleground when PvP drive is high
  const bgs = body.eligible_bgs ?? [];
  if (life.drives.pvp >= 0.26 && !body.in_bg_queue && bgs.length > 0) {
    const pick = bgs[(life.guid + life.bgTicks) % bgs.length]!;
    return {
      kind: "pvp_queue",
      bg_type: pick.bg_type,
      bg_name: pick.name,
      reason: `pvp_drive_queue_${pick.name}`,
    };
  }

  return { kind: "continue", reason: `steady_${life.arc}` };
}

// Live registry so bot-chat.ts can inject accurate real-time v3 life context into /say & /whisper
const LIVE_LIFE = new Map<number, SoulLifeV3>();

export function rememberLifeV3(life: SoulLifeV3): void {
  LIVE_LIFE.set(life.guid, life);
}

export function getLifeV3(guid: number): SoulLifeV3 | undefined {
  return LIVE_LIFE.get(guid);
}

export function describeLifeV3(guid: number): string | null {
  const life = LIVE_LIFE.get(guid);
  if (!life) return null;
  const arcLabel: Record<LifeArc, string> = {
    leveler: "leveling up and questing",
    twink_pvp: life.xpLocked ? `playing as a locked-XP level ${life.lastLevel} PvP twink` : "pushing Battlegrounds and PvP",
    ah_goblin: "playing the Auction House and maximizing gold",
    dungeon_runner: "running group dungeons for gear and XP",
    guild_social: "hanging out with guildmates and grouping up",
    gatherer_crafter: "gathering mats and crafting for profit",
    chill_explorer: "taking it slow, exploring and hanging out",
  };
  const goldG = (life.lastGold / 10_000).toFixed(1);
  return `Life focus: ${arcLabel[life.arc]} (L${life.lastLevel}, ${goldG}g${life.xpLocked ? ", XP locked" : ""}; recent action: ${life.lastActionLabel}).`;
}
