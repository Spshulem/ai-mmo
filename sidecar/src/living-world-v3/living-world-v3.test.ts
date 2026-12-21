import { findNearestBotForSay } from "../adapter/controllers/bot-chat.ts";
import { worldView } from "../adapter/world-state.ts";
import { AdapterRuntime } from "../adapter/runtime.ts";
import { describe, expect, test } from "bun:test";
import {
  applyObservedOutcomes,
  createLifeState,
  describeLifeV3,
  rememberLifeV3,
  selectLocalIntent,
} from "./drives.ts";
import { HttpExecutiveRouter, LocalDriveRouter } from "./executive-router.ts";
import { updateMarketItem } from "./market.ts";
import type { BodyV3State, MarketQuote } from "./types.ts";

function makeBody(overrides: Partial<BodyV3State> = {}): BodyV3State {
  return {
    guid: 101,
    name: "Kaelen",
    level: 19,
    class_id: 4,
    race_id: 1,
    team: "alliance",
    xp: 1000,
    xp_locked: false,
    gold_copper: 50000,
    map: 0,
    zone: 12,
    area: 87,
    x: -8900,
    y: -120,
    z: 82,
    alive: true,
    in_combat: false,
    in_bg: false,
    in_bg_queue: false,
    in_dungeon: false,
    in_raid: false,
    in_town: true,
    grouped: false,
    group_size: 0,
    group_leader: 0,
    guild_id: 1,
    guild_name: "Silver Vanguard",
    professions: [{ skill_id: 182, value: 75, max: 150 }],
    eligible_bgs: [{ bg_type: 2, name: "Warsong Gulch" }],
    eligible_dungeons: [
      { activity: 204544, map: 36, size: 5, min_lvl: 17, max_lvl: 26, name: "Deadmines" },
      { activity: 203776, map: 43, size: 5, min_lvl: 15, max_lvl: 24, name: "Wailing Caverns" },
    ],
    nearby_players: [],
    ...overrides,
  };
}

describe("Living World v3 drives & open-ended agency", () => {
  test("emergent L19 twink locks XP when PvP drive rises, then eventually graduates", () => {
    const body = makeBody({ level: 19, xp_locked: false });
    const life = createLifeState(body, 1000);
    life.drives = { progression: 0.15, wealth: 0.15, pvp: 0.36, pve_group: 0.14, social_guild: 0.10, chill_explore: 0.10 };
    const intent = selectLocalIntent(life, body, []);
    expect(intent.kind).toBe("set_posture");
    if (intent.kind === "set_posture") {
      expect(intent.xp_lock).toBe(true);
      expect(intent.reason).toBe("emergent_twink_L19");
    }

    // After prolonged twinking, boredom gently nudges progression up so it can graduate
    const lockedBody = makeBody({ level: 19, xp_locked: true, in_bg: false });
    life.xpLocked = true;
    life.twinkTicks = 45;
    for (let i = 0; i < 12; i++) applyObservedOutcomes(life, lockedBody, 2000 + i * 1000);
    expect(life.drives.pvp).toBeLessThan(0.22);
    const grad = selectLocalIntent(life, lockedBody, []);
    expect(grad.kind).toBe("set_posture");
    if (grad.kind === "set_posture") {
      expect(grad.xp_lock).toBe(false);
    }
  });

  test("dynamic AH market scales price bias UP on scarcity and DOWN on glut", () => {
    const baseQuote: MarketQuote = { house_id: 7, item_entry: 2770, listings: 8, total_units: 80, bot_listings: 6, min_unit: 500, median_unit: 600 };
    let st = updateMarketItem(undefined, baseQuote, 1000);
    // Scarcity shock (only 1 listing, 10 units) -> positive markup
    st = updateMarketItem(st, { ...baseQuote, listings: 1, total_units: 10 }, 2000);
    expect(st.lastBiasPct).toBeGreaterThanOrEqual(6);
    st = updateMarketItem(st, { ...baseQuote, listings: 1, total_units: 5 }, 3000);
    expect(st.lastBiasPct).toBeGreaterThanOrEqual(12);

    // Glut shock (25 listings, 400 units) -> negative markdown
    st = updateMarketItem(st, { ...baseQuote, listings: 25, total_units: 400 }, 4000);
    expect(st.lastBiasPct).toBeLessThanOrEqual(-6);
  });

  test("selects any eligible Classic dungeon without Deadmines hardcoding", () => {
    const body = makeBody({
      level: 38,
      eligible_dungeons: [
        { activity: 211712, map: 189, size: 5, min_lvl: 36, max_lvl: 44, name: "Scarlet Monastery Armory" },
      ],
      posture: { archetype_id: 1, econ_profile: 1, solo: 0.2, group: 0.4, pvp: 0.1, profession: 0.15, social: 0.15 },
    });
    const life = createLifeState(body, 1000);
    life.drives = { progression: 0.20, wealth: 0.15, pvp: 0.10, pve_group: 0.40, social_guild: 0.10, chill_explore: 0.05 };
    life.econProfile = 1;
    const intent = selectLocalIntent(life, body, []);
    expect(intent.kind).toBe("instance_launch");
    if (intent.kind === "instance_launch") {
      expect(intent.activity).toBe(211712);
      expect(intent.dungeon_name).toBe("Scarlet Monastery Armory");
    }
  });

  test("grounded describeLifeV3 exposes factual arc for chat grounding", () => {
    const body = makeBody({ guid: 999, level: 29, xp_locked: true, gold_copper: 125000 });
    const life = createLifeState(body, 1000);
    life.xpLocked = true;
    life.arc = "twink_pvp";
    rememberLifeV3(life);
    const desc = describeLifeV3(999);
    expect(desc).toContain("locked-XP level 29 PvP twink");
    expect(desc).toContain("12.5g");
  });

  test("HttpExecutiveRouter fails open to LocalDriveRouter when unreachable", async () => {
    const router = new HttpExecutiveRouter("http://127.0.0.1:19999", "", 50);
    const body = makeBody();
    const life = createLifeState(body, 1000);
    const res = await router.decide({ body, life, marketHints: [], nowMs: 1000 });
    expect(res.source).toBe("local_v3");
    expect(res.latencyMs).toBeGreaterThan(0);
    const local = new LocalDriveRouter();
    const direct = await local.decide({ body, life, marketHints: [], nowMs: 1000 });
    expect(direct.intent.kind).toBe(res.intent.kind);
  });

  test("untargeted /say picks nearest bot within 18 yd and ignores distant bots", () => {
    const rt = new AdapterRuntime();
    const ctx = rt.context("forever", () => {});
    const speaker = { guid: 1, name: "Spencer", map: 0, zone: 1519, x: -8833, y: 622, z: 93, level: 60, class_id: 1, race_id: 1, team: 0 };
    worldView(ctx).current = {
      at: 1000,
      humans: [speaker],
      bots: [
        { ...speaker, guid: 20, name: "FarBot", x: -8880, y: 622, z: 93 },
        { ...speaker, guid: 21, name: "NearBot", x: -8840, y: 622, z: 93 },
        { ...speaker, guid: 22, name: "MidBot", x: -8848, y: 622, z: 93 },
      ],
      creatures: [],
    };
    const picked = findNearestBotForSay(ctx, speaker, 18);
    expect(picked?.guid).toBe(21);
    expect(findNearestBotForSay(ctx, speaker, 5)).toBeNull();
  });
});
