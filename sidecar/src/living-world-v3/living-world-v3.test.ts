import { createExecutiveRouter, parseExecutiveTimeoutMs } from "./executive-router.ts";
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
import { AuctionLedger, parseAuctionMailSubject, parseAuctionSoldBody } from "./auction-ledger.ts";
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
    const speaker = { guid: 1, name: "Aldric", map: 0, zone: 1519, x: -8833, y: 622, z: 93, level: 60, class_id: 1, race_id: 1, team: 0 };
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

describe("Living World v3.1 combat outcomes & tactics", () => {
  test("tracks combat outcome deltas and flags has_signal=true on real kills/deaths/flee_saves", () => {
    const baseBody: BodyV3State = {
      guid: 777, name: "Aldric", level: 24, xp: 1000, xp_next: 10000, xp_locked: false,
      class_id: 8, race_id: 1, gold_copper: 5000, bag_free: 12,
      map: 0, zone: 40, area: 100, x: 0, y: 0, z: 0,
      alive: true, in_combat: false, hp_pct: 95, mana_pct: 90,
      in_bg: false, in_bg_queue: false, in_dungeon: false, in_raid: false, in_town: false,
      grouped: false, group_size: 0, group_leader: 0, guild_id: 0, guild_name: "",
      professions: [], nearby_players: [],
      combat: { pve_kills: 2, boss_kills: 0, pvp_kills: 0, deaths: 1, flee_saves: 0, potions_used: 1, combat_streak: 2, best_streak: 2 },
    };
    const life = createLifeState(baseBody, 10_000);
    const nextBody: BodyV3State = {
      ...baseBody,
      xp: 1750,
      combat: { pve_kills: 5, boss_kills: 1, pvp_kills: 1, deaths: 1, flee_saves: 2, potions_used: 2, combat_streak: 6, best_streak: 6 },
    };
    const delta = applyObservedOutcomes(life, nextBody, 25_000);
    expect(delta.has_signal).toBe(true);
    expect(delta.pve_kills_delta).toBe(3);
    expect(delta.boss_kills_delta).toBe(1);
    expect(delta.pvp_kills_delta).toBe(1);
    expect(delta.deaths_delta).toBe(0);
    expect(delta.flee_saves_delta).toBe(2);
    expect(delta.xp_delta).toBe(750);
    expect(life.lastPveKills).toBe(5);
  });
});

describe("Living World v3.5 direct listing-ID auction ledger", () => {
  test("parses TrinityCore AH mail subjects and immutable sold bodies", () => {
    const sub = parseAuctionMailSubject("4306:0:2:7837:10:0:0:0:0:0:0:0:");
    expect(sub).toEqual({ itemEntry: 4306, actionCode: 2, auctionId: 7837, qty: 10 });

    const ahbotBody = parseAuctionSoldBody("Player-70-00000009:2500:250:900:125:0");
    expect(ahbotBody).toEqual({
      bidderGuidLow: 9,
      grossCopper: 2500,
      unitOrBuyout: 250,
      depositCopper: 900,
      ahCutCopper: 125,
      buyerIsAhbot: true,
    });

    const realBotBody = parseAuctionSoldBody("Player-70-00000699:500:250:300:25:0");
    expect(realBotBody?.buyerIsAhbot).toBe(false);
    expect(realBotBody?.grossCopper).toBe(500);
  });

  test("matches posted listings by auction_id and FIFO commodity key and emits sold/expired events", async () => {
    let stage = 0;
    const mockDb = {
      async query(sql: string) {
        if (sql.includes("GROUP BY ii.itemEntry")) {
          return [[{ itemEntry: 4306, cnt: 4 }, { itemEntry: 6337, cnt: 1 }], []];
        }
        if (sql.includes("MAX(id)")) {
          return [[{ maxId: 100 }], []];
        }
        if (sql.includes("FROM `characters`.auctionhouse")) {
          if (stage === 0) return [[], []];
          if (stage === 1) {
            return [[
              { id: 101, auctionHouseId: 1, owner: 201, buyoutOrUnitPrice: 250, deposit: 50, startTime: 1000, endTime: 8200, itemEntry: 4306, count: 10, level: 40, classId: 8 },
              { id: 102, auctionHouseId: 1, owner: 203, buyoutOrUnitPrice: 22000, deposit: 200, startTime: 1000, endTime: 8200, itemEntry: 6337, count: 1, level: 35, classId: 1 },
            ], []];
          }
          return [[], []];
        }
        if (sql.includes("FROM `characters`.mail")) {
          if (stage === 1) {
            return [[
              { id: 101, receiver: 201, subject: "4306:0:2:0:10:0:0:", body: "Player-70-00000005:2750:275:50:137:0", money: 0, deliver_time: 5200, level: 40, classId: 8, now_ts: 1600 },
              { id: 102, receiver: 203, subject: "6337:0:3:102:1:0:0:", body: "", money: 0, deliver_time: 8200, level: 35, classId: 1, now_ts: 8210 },
            ], []];
          }
          return [[], []];
        }
        return [[], []];
      },
    };

    const ledger = new AuctionLedger(() => mockDb, "characters");
    const lives = new Map();
    const l201 = createLifeState(makeBody({ guid: 201, level: 40, class_id: 8 }), 1000);
    l201.lastAppliedBiasPct = 10;
    const l203 = createLifeState(makeBody({ guid: 203, level: 35, class_id: 1 }), 1000);
    l203.lastAppliedBiasPct = 22;
    lives.set(201, l201);
    lives.set(203, l203);

    const emitted: Array<Record<string, unknown>> = [];
    const router = {
      name: "test_router",
      async decide() { throw new Error("unused"); },
      async observeAuction(ev: Record<string, unknown>) {
        emitted.push(ev);
        return true;
      },
    };

    // Bootstrap poll sets watermarks
    await ledger.poll(lives, router as never);
    expect(emitted.length).toBe(0);

    // Next poll ingests both listings and resolves 1 commodity sale (auctionId=0 FIFO) + 1 gear expiry (exact auctionId=102)
    stage = 1;
    const n = await ledger.poll(lives, router as never);
    expect(n).toBe(2);
    expect(emitted.length).toBe(2);
    expect(emitted[0]?.outcome).toBe("sold");
    expect(emitted[0]?.bias_pct_at_post).toBe(10);
    expect(emitted[0]?.net_copper).toBe(2613);
    expect(emitted[0]?.matched_listing).toBe(true);
    expect(emitted[0]?.buyer_is_ahbot).toBe(true);
    expect(emitted[1]?.outcome).toBe("expired");
    expect(emitted[1]?.auction_id).toBe(102);
    expect(emitted[1]?.bias_pct_at_post).toBe(22);
    expect(emitted[1]?.matched_listing).toBe(true);
    expect(emitted[1]?.time_to_clear_sec).toBe(7200);
  });
});

describe("Living World v3 executive router timeout", () => {
  test("defaults to 450 ms and clamps custom timeouts for slower external LLMs", () => {
    expect(parseExecutiveTimeoutMs(undefined)).toBe(450);
    expect(parseExecutiveTimeoutMs("")).toBe(450);
    expect(parseExecutiveTimeoutMs("25")).toBe(100);
    expect(parseExecutiveTimeoutMs("2500")).toBe(2500);
    expect(parseExecutiveTimeoutMs("99999")).toBe(15000);
  });
});

describe("executive model selection", () => {
  const body = makeBody();
  const ctx = { body, life: createLifeState(body, 1000), marketHints: [], nowMs: 1000 };

  test("keyless opt-in and invalid choices stay local until disabled", async () => {
    const paths: string[] = [];
    const server = Bun.serve({
      hostname: "127.0.0.1", port: 3101,
      fetch(req) {
        paths.push(new URL(req.url).pathname);
        return Response.json({ intent: { kind: "continue" } });
      },
    });
    try {
      const router = (model?: string) => createExecutiveRouter({
        AI_MMO_V3_EXECUTIVE_URL: server.url.href,
        AI_MMO_V3_EXECUTIVE_MODEL: model,
      });
      for (const model of ["v5.6", "unknown"]) {
        const selected = router(model);
        expect((await selected.decide(ctx)).source).toBe("local_v3");
        expect(await selected.observe?.({})).toBe(false);
      }
      expect(paths).toEqual([]);
      for (const model of ["", undefined, "wow-classic-v3.5"]) {
        expect((await router(model).decide(ctx)).source).toBe("http_executive");
      }
      expect(paths).toEqual(Array(3).fill("/v3/decide"));
    } finally {
      server.stop(true);
    }
  });

  test("unavailable service and stalled JSON body fall back locally", async () => {
    let calls = 0;
    const server = Bun.serve({
      hostname: "127.0.0.1", port: 3102,
      fetch() {
        if (++calls === 1) return new Response(null, { status: 503 });
        return new Response(new ReadableStream({
          start(controller) { controller.enqueue(new TextEncoder().encode("{")); },
        }));
      },
    });
    try {
      const router = new HttpExecutiveRouter(server.url.href, "", 100);
      expect((await router.decide(ctx)).source).toBe("local_v3");
      expect((await router.decide(ctx)).source).toBe("local_v3");
      expect(calls).toBe(2);
    } finally {
      server.stop(true);
    }
  });
});

test("rank opt-in validates stream reuse, routing, eligibility and correlation offline", async () => {
  const original = globalThis.fetch;
  const body = makeBody();
  const ctx = { body, life: createLifeState(body, 1000), marketHints: [], nowMs: 1000 };
  const env = { AI_MMO_V3_EXECUTIVE_MODEL: "v5.6", AI_MMO_V56_TOKEN: "fixture",
    AI_MMO_V3_EXECUTIVE_TIMEOUT_MS: "100" };
  const router = createExecutiveRouter(env);
  const streams: Record<string, unknown>[] = [];
  const decisions: Record<string, unknown>[] = [];
  let patch: Record<string, unknown> = {};
  let unavailable = false;
  let stall = false;
  let expire = false;
  const urls: string[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    urls.push(url);
    const request = JSON.parse(String(init.body));
    if (new Headers(init.headers).get("authorization") !== "Bearer fixture") return Response.error();
    if (url.endsWith("/streams")) {
      streams.push(request);
      return Response.json({ ...request, ok: true, created: true, cortical_checkpoint: "paired-fixture", warm: true,
        ...(streams.length > 1 ? { checkpoint: "v56_ultra_6M" } : {}) });
    }
    decisions.push(request);
    if (stall) return new Promise<Response>((_, reject) => init.signal?.addEventListener("abort", () => reject()));
    if (unavailable) return new Response(null, { status: 503 });
    if (expire) body.in_combat = true;
    return Response.json({ ...streams[0], ok: true, cortical_checkpoint: "paired-fixture", version: "v5.6-prior-omni",
      entity_id: request.entity_id, decision_id: request.decision_id,
      route: "local", warm: true, choice: "set_posture", ...patch });
  }) as typeof fetch;
  try {
    const [first, second] = await Promise.all([router.decide(ctx), router.decide(ctx)]);
    expect(first.source).toBe("http_executive");
    expect(second.intent).toEqual(selectLocalIntent(ctx.life, body, []));
    expect(streams).toEqual([{ backend: "v5.6-prior-omni", checkpoint: "v56_ultra_12M",
      mode: "rank", stream_id: expect.any(String) }]);
    expect(urls).toEqual(["https://api.openagi.sh/v1/streams", ...Array(2).fill("https://api.openagi.sh/v1/decide")]);
    expect(decisions[0].stream_id).toBe(streams[0].stream_id);
    expect(decisions[0].entity_id).toBe("101");
    expect(decisions[0].decision_id).not.toBe(decisions[1].decision_id);
    expect(decisions[0].candidates).toMatchObject([{ id: "continue" }, { id: "set_posture" }]);
    for (patch of [{ route: "escalate", eligible_local: true }, { choice: "pvp_queue:999" },
      { checkpoint: "other" }, { mode: "other" }, { backend: "other" },
      { version: "other" }, { stream_id: "other" }, { entity_id: "other" }, { decision_id: "other" }, { ok: false }]) {
      expect((await router.decide(ctx)).source).toBe("local_v3");
    }
    patch = { choice: "continue" };
    expect((await router.decide(ctx)).intent.kind).toBe("continue");
    const count = decisions.length;
    expect((await createExecutiveRouter(env).decide(ctx)).source).toBe("local_v3");
    expect(decisions.length).toBe(count);
    expect(streams[1].stream_id).not.toBe(streams[0].stream_id);
    unavailable = true;
    expect((await router.decide(ctx)).source).toBe("local_v3");
    unavailable = false;
    stall = true;
    expect((await router.decide(ctx)).source).toBe("local_v3");
    stall = false;
    patch = {};
    expire = true;
    expect((await router.decide(ctx)).source).toBe("local_v3");
  } finally {
    globalThis.fetch = original;
  }
});

test("a cold rank stream never triggers paid decisions", async () => {
  const original = globalThis.fetch;
  const warn = console.warn;
  const body = makeBody();
  const ctx = { body, life: createLifeState(body, 1000), marketHints: [], nowMs: 1000 };
  const env = { AI_MMO_V3_EXECUTIVE_MODEL: "v5.6", AI_MMO_V56_TOKEN: "fixture" };
  let warmAtCreation: boolean | undefined;
  let paired: string | undefined = "paired-fixture";
  let patch: Record<string, unknown> = {};
  const calls: string[] = [];
  const warnings: string[] = [];
  console.warn = (message: string) => { warnings.push(message); };
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push(url.split("/").pop()!);
    const request = JSON.parse(String(init.body));
    return Response.json({ backend: "v5.6-prior-omni", checkpoint: "v56_ultra_12M", mode: "rank",
      version: "v5.6-prior-omni", ...request, ok: true, cortical_checkpoint: paired,
      route: "local", choice: "set_posture", warm: warmAtCreation, ...(url.endsWith("/decide") ? patch : {}) });
  }) as typeof fetch;
  try {
    for (warmAtCreation of [false, undefined]) {
      const router = createExecutiveRouter(env);
      await Promise.all([router.decide(ctx), router.decide(ctx)]);
      expect((await router.decide(ctx)).source).toBe("local_v3");
    }
    expect(calls).toEqual(["streams", "streams"]);
    expect(warnings).toEqual(Array(2).fill("Executive v5.6 inactive (stream is cold or changed), using local_v3"));

    // Sequential ticks pay only for the decision that reveals a cold or changed
    // stream. Ticks already in flight at that moment are each paid for.
    warmAtCreation = true;
    for (patch of [{ warm: false }, { warm: undefined }, { cortical_checkpoint: "other" }, { cortical_checkpoint: undefined }]) {
      calls.length = 0;
      const router = createExecutiveRouter(env);
      for (let i = 0; i < 3; i++) expect((await router.decide(ctx)).source).toBe("local_v3");
      expect(calls).toEqual(["streams", "decide"]);
    }

    // Without a reported pairing the stream is unusable.
    calls.length = 0;
    paired = undefined;
    expect((await createExecutiveRouter(env).decide(ctx)).source).toBe("local_v3");
    expect(calls).toEqual(["streams"]);
  } finally {
    globalThis.fetch = original;
    console.warn = warn;
  }
});
