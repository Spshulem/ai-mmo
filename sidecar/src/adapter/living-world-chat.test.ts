import { describe, expect, test } from "bun:test";
import type { TrackedAuctionListing } from "../living-world-v3/auction-ledger.ts";
import {
  CLASSIC_INSTANCES,
  computeMissingRoles,
  enqueueAuctionTradeAnnouncement,
  findInstanceInText,
  formatBotJoinReply,
  formatCopperPrice,
  formatLfmCall,
  formatTradeAnnouncement,
  handleHumanGroupChat,
  livingWorldChatConfig,
  livingWorldChatController,
  notifyBossKillCallout,
  parsePlayerGroupChat,
  processTradeAnnouncements,
  tickGroupCallouts,
  tickLfmRecruitment,
  type RecruitingListing,
} from "./controllers/living-world-chat.ts";
import { snapshotController } from "./controllers/snapshot.ts";
import type { ActionBody, BotState, PlayerRef } from "./protocol.ts";
import { AdapterRuntime, type AdapterContext } from "./runtime.ts";
import { v2Controller } from "./v2.ts";

function makeBot(overrides: Partial<BotState> & { guid: number; name: string }): BotState {
  return {
    level: 60,
    race: 1,
    class: 1,
    map: 0,
    zone: 1519,
    x: 0,
    y: 0,
    z: 0,
    o: 0,
    is_bot: true,
    team: 0,
    instance: 0,
    hp_pct: 100,
    mana_pct: 100,
    in_combat: false,
    in_group: false,
    in_lfg: false,
    in_instance: false,
    moving: false,
    role: "damage",
    alive: true,
    in_battleground: false,
    in_dungeon: false,
    ...overrides,
  };
}

function makeHuman(overrides: Partial<PlayerRef> & { guid: number; name: string }): PlayerRef {
  return {
    level: 60,
    race: 1,
    class: 5,
    map: 0,
    zone: 1519,
    x: 0,
    y: 0,
    z: 0,
    o: 0,
    is_bot: false,
    team: 0,
    instance: 0,
    ...overrides,
  };
}

function createHarness(startNow = 500_000) {
  let now = startNow;
  const actions: ActionBody[] = [];
  const runtime = new AdapterRuntime({
    clock: () => now,
    random: () => 0.1,
    sleep: async () => {},
  });
  runtime.register(snapshotController).register(v2Controller);

  let capturedCtx: AdapterContext | null = null;
  runtime.register({
    name: "ctx-capture",
    kinds: ["world.snapshot"],
    handle(ctx) {
      capturedCtx = ctx;
    },
  });

  // Intercept queue.push so every acked() command resolves cleanly as an ok action.result.
  const origPush = runtime.queue.push.bind(runtime.queue);
  runtime.queue.push = (core, queued) => {
    origPush(core, queued);
    actions.push(queued.action);
    queueMicrotask(() => {
      void runtime.dispatch(core, [{ kind: "action.result", action_id: queued.id, ok: true, data: {} }]);
    });
  };

  const pushSnapshot = async (bots: BotState[], humans: PlayerRef[] = []) => {
    const res = await runtime.dispatch("forever", [{
      kind: "world.snapshot",
      bots,
      humans,
      creatures: [],
    }]);
    for (const a of res.actions) {
      actions.push(a.action);
      await runtime.dispatch("forever", [{ kind: "action.result", action_id: a.id, ok: true, data: {} }]);
    }
  };

  return {
    runtime,
    actions,
    get ctx(): AdapterContext {
      if (!capturedCtx) throw new Error("pushSnapshot first");
      return capturedCtx.queued();
    },
    advance(ms: number) {
      now += ms;
    },
    pushSnapshot,
  };
}

describe("living-world-chat pure helpers", () => {
  test("config auto-enables when living world v3 is enabled and respects explicit override", () => {
    expect(livingWorldChatConfig({ AI_MMO_LIVING_WORLD_V3: "1" }).enabled).toBe(true);
    expect(livingWorldChatConfig({ AI_MMO_LIVING_WORLD_V3: "1", AI_MMO_LIVING_WORLD_CHAT: "0" }).enabled).toBe(false);
    expect(livingWorldChatConfig({ AI_MMO_LIVING_WORLD_CHAT: "1" }).enabled).toBe(true);
    expect(livingWorldChatConfig({}).enabled).toBe(false);
  });

  test("computeMissingRoles and formatLfmCall produce authentic Classic WoW LFM calls", () => {
    const smCath = CLASSIC_INSTANCES.find((d) => d.id === "sm_cath")!;
    const zg = CLASSIC_INSTANCES.find((d) => d.id === "zg")!;

    const smListing: RecruitingListing = {
      leaderGuid: 10,
      leaderName: "Aldric",
      team: 0,
      instance: smCath,
      members: [
        { guid: 10, name: "Aldric", role: "dps", isBot: true },
        { guid: 11, name: "Bram", role: "dps", isBot: true },
        { guid: 12, name: "Cora", role: "dps", isBot: true },
      ],
      createdAtMs: 0,
      lastAnnouncedMs: 0,
      lastJoinMs: 0,
      announceCount: 1,
      launched: false,
    };
    const smMissing = computeMissingRoles(smCath, smListing.members);
    expect(smMissing).toEqual({ tanks: 1, healers: 1, dps: 0, totalNeeded: 2 });
    expect(formatLfmCall(smListing, smMissing, 0)).toBe("LFM SM Cath 3/5 need tank + healer");

    const zgListing: RecruitingListing = {
      leaderGuid: 20,
      leaderName: "Thorne",
      team: 0,
      instance: zg,
      members: [
        { guid: 20, name: "Thorne", role: "tank", isBot: true },
        { guid: 21, name: "Maren", role: "tank", isBot: true },
        { guid: 22, name: "Lira", role: "healer", isBot: true },
        { guid: 23, name: "Sera", role: "healer", isBot: true },
        ...Array.from({ length: 10 }, (_, i) => ({ guid: 30 + i, name: `Dps${i}`, role: "dps" as const, isBot: true })),
      ],
      createdAtMs: 0,
      lastAnnouncedMs: 0,
      lastJoinMs: 0,
      announceCount: 1,
      launched: false,
    };
    const zgMissing = computeMissingRoles(zg, zgListing.members);
    expect(zgMissing).toEqual({ tanks: 0, healers: 2, dps: 4, totalNeeded: 6 });
    expect(formatLfmCall(zgListing, zgMissing, 0)).toBe("LFM ZG 14/20 need 2 healers + 4 dps");
  });

  test("parsePlayerGroupChat parses LFM, LFG, and join replies accurately", () => {
    expect(findInstanceInText("lfm sm cath need tank")?.id).toBe("sm_cath");
    expect(findInstanceInText("lfg zg 60 priest")?.id).toBe("zg");

    const lfm = parsePlayerGroupChat("LFM SM Cath need tank + healer");
    expect(lfm?.kind).toBe("lfm");
    if (lfm?.kind === "lfm") {
      expect(lfm.instance.id).toBe("sm_cath");
      expect(lfm.neededRoles).toEqual(["tank", "healer"]);
    }

    const join = parsePlayerGroupChat("inv 60 priest healer");
    expect(join).toEqual({ kind: "join_reply", instance: null, role: "healer" });

    const joinTank = parsePlayerGroupChat("60 warrior tank here inv");
    expect(joinTank).toEqual({ kind: "join_reply", instance: null, role: "tank" });

    const lfg = parsePlayerGroupChat("LFG BRD tank");
    expect(lfg?.kind).toBe("lfg");
    if (lfg?.kind === "lfg") {
      expect(lfg.instance?.id).toBe("brd");
      expect(lfg.role).toBe("tank");
    }

    expect(parsePlayerGroupChat("nice weather in stormwind")).toBeNull();
  });

  test("formatBotJoinReply and formatTradeAnnouncement produce authentic Classic lines", () => {
    expect(formatBotJoinReply({ level: 60, class: 5 }, "healer", 0)).toBe("inv 60 priest");
    expect(formatBotJoinReply({ level: 38, class: 1 }, "tank", 0)).toBe("38 warrior tank here inv");

    expect(formatCopperPrice(35_000)).toBe("3g 50s");
    expect(formatCopperPrice(450_000)).toBe("45g");
    const listing: TrackedAuctionListing = {
      auctionId: 1,
      houseId: 1,
      sellerGuid: 101,
      itemEntry: 14047,
      totalQty: 20,
      remainingQty: 20,
      unitPriceCopper: 1750,
      depositCopper: 100,
      startTime: 1,
      endTime: 2,
      biasPctAtPost: 0,
      listingsAtPost: 3,
      scarcityAtPost: 0.25,
      sellerLevel: 60,
      sellerClassId: 8,
    };
    expect(formatTradeAnnouncement(listing, "Runecloth", 0)).toBe("WTS x20 [Runecloth] 3g 50s on AH");
  });
});

describe("living-world-chat controller flows", () => {
  test("autonomous LFM -> bot-to-bot chat reply -> group.invite -> instance launch", async () => {
    const prev = process.env.AI_MMO_LIVING_WORLD_CHAT;
    process.env.AI_MMO_LIVING_WORLD_CHAT = "1";
    try {
      const h = createHarness(600_000);
      const bots = [
        makeBot({ guid: 101, name: "Tankbot", level: 40, class: 1, role: "tank" }),
        makeBot({ guid: 102, name: "Healbot", level: 40, class: 5, role: "healer" }),
        makeBot({ guid: 103, name: "Magebot", level: 40, class: 8, role: "damage" }),
        makeBot({ guid: 104, name: "Roguebot", level: 40, class: 4, role: "damage" }),
        makeBot({ guid: 105, name: "Huntbot", level: 40, class: 3, role: "damage" }),
      ];
      await h.pushSnapshot(bots);

      // Tick 1: opens an LFM listing in General/LFG
      await tickLfmRecruitment(h.ctx);
      const lfmPosts = h.actions.filter((a) => a.kind === "bot.channel" && /LF\d*M/.test(a.text));
      expect(lfmPosts.length).toBeGreaterThanOrEqual(1);

      // Subsequent ticks: eligible ungrouped bots reply in chat and get invited via group.invite
      for (let i = 0; i < 4; i++) {
        h.advance(10_000);
        await tickLfmRecruitment(h.ctx);
      }
      const invites = h.actions.filter((a) => a.kind === "group.invite");
      expect(invites.length).toBeGreaterThanOrEqual(3);
      const replies = h.actions.filter((a) => a.kind === "bot.channel" && /\binv\b/i.test(a.text));
      expect(replies.length).toBeGreaterThanOrEqual(3);

      // Once full, launches instance via v3.instance_launch
      h.advance(25_000);
      await tickLfmRecruitment(h.ctx);
      const launches = h.actions.filter((a) => a.kind === "v3.instance_launch");
      expect(launches.length).toBe(1);
    } finally {
      if (prev === undefined) delete process.env.AI_MMO_LIVING_WORLD_CHAT;
      else process.env.AI_MMO_LIVING_WORLD_CHAT = prev;
    }
  });

  test("human replying inv joins open bot listing; human LFM gets eligible bot volunteer", async () => {
    const prev = process.env.AI_MMO_LIVING_WORLD_CHAT;
    process.env.AI_MMO_LIVING_WORLD_CHAT = "1";
    try {
      const h = createHarness(700_000);
      const bots40 = [
        makeBot({ guid: 201, name: "Aldric", level: 40, class: 1, role: "tank", team: 0 }),
        makeBot({ guid: 202, name: "Miriel", level: 40, class: 5, role: "healer", team: 0 }),
      ];
      const tank60 = makeBot({ guid: 203, name: "Kaelen", level: 60, class: 1, role: "tank", team: 0 });
      const human = makeHuman({ guid: 9001, name: "PlayerOne", level: 40, class: 8, team: 0 });
      await h.pushSnapshot(bots40, [human]);

      // Open a bot LFM listing for level 40 dungeon
      await tickLfmRecruitment(h.ctx);
      await h.pushSnapshot([...bots40, tank60], [human]);
      const beforeInvites = h.actions.filter((a) => a.kind === "group.invite").length;

      // Human replies "inv 40 mage" in LFG -> bot leader invites the human and whispers confirmation
      const handledJoin = await handleHumanGroupChat(h.ctx, {
        kind: "player.chat",
        player: human,
        channel: "lfg",
        text: "inv 40 mage",
      });
      expect(handledJoin).toBe(true);
      const invitesToHuman = h.actions.filter((a) => a.kind === "group.invite" && a.member === human.guid);
      expect(invitesToHuman.length).toBe(beforeInvites + 1);
      const whispersToHuman = h.actions.filter((a) => a.kind === "bot.whisper" && a.to === human.guid);
      expect(whispersToHuman.length).toBe(1);

      // Human posts "LFM ZG need tank" in General -> eligible level-60 tank bot replies!
      const human60 = makeHuman({ guid: 9002, name: "RaidLead", level: 60, class: 5, team: 0 });
      const handledLfm = await handleHumanGroupChat(h.ctx, {
        kind: "player.chat",
        player: human60,
        channel: "general",
        text: "LFM ZG need tank",
      });
      expect(handledLfm).toBe(true);
      const tankReply = h.actions.find(
        (a) => a.kind === "bot.channel" && a.bot === 203 && a.channel === "general" && /tank/i.test(a.text),
      );
      expect(tankReply).toBeDefined();
    } finally {
      if (prev === undefined) delete process.env.AI_MMO_LIVING_WORLD_CHAT;
      else process.env.AI_MMO_LIVING_WORLD_CHAT = prev;
    }
  });

  test("Trade chat announces real AH listings and respects cooldown", async () => {
    const prev = process.env.AI_MMO_LIVING_WORLD_CHAT;
    process.env.AI_MMO_LIVING_WORLD_CHAT = "1";
    try {
      const h = createHarness(800_000);
      const seller = makeBot({ guid: 301, name: "Crafter", level: 60, class: 8, zone: 1519, team: 0 });
      await h.pushSnapshot([seller]);

      enqueueAuctionTradeAnnouncement(h.ctx, {
        auctionId: 42,
        houseId: 1,
        sellerGuid: 301,
        itemEntry: 13468, // Black Lotus
        totalQty: 1,
        remainingQty: 1,
        unitPriceCopper: 650_000,
        depositCopper: 500,
        startTime: 10,
        endTime: 20,
        biasPctAtPost: 0,
        listingsAtPost: 1,
        scarcityAtPost: 0.5,
        sellerLevel: 60,
        sellerClassId: 8,
      });

      const first = await processTradeAnnouncements(h.ctx);
      expect(first).toBe(true);
      const tradePost = h.actions.find((a) => a.kind === "bot.channel" && a.channel === "trade");
      expect(tradePost).toBeDefined();
      if (tradePost?.kind === "bot.channel") {
        expect(tradePost.text).toContain("[Black Lotus]");
        expect(tradePost.text).toContain("65g");
      }

      // Second listing right away is throttled by team/bot cooldown
      enqueueAuctionTradeAnnouncement(h.ctx, {
        auctionId: 43,
        houseId: 1,
        sellerGuid: 301,
        itemEntry: 14047,
        totalQty: 20,
        remainingQty: 20,
        unitPriceCopper: 1500,
        depositCopper: 100,
        startTime: 10,
        endTime: 20,
        biasPctAtPost: 0,
        listingsAtPost: 1,
        scarcityAtPost: 0.5,
        sellerLevel: 60,
        sellerClassId: 8,
      });
      expect(await processTradeAnnouncements(h.ctx)).toBe(false);
    } finally {
      if (prev === undefined) delete process.env.AI_MMO_LIVING_WORLD_CHAT;
      else process.env.AI_MMO_LIVING_WORLD_CHAT = prev;
    }
  });

  test("in-group /party and /raid callouts fire for oom, ready, pull, boss kill, and wipe", async () => {
    const prev = process.env.AI_MMO_LIVING_WORLD_CHAT;
    process.env.AI_MMO_LIVING_WORLD_CHAT = "1";
    try {
      const h = createHarness(900_000);
      const healer = makeBot({ guid: 401, name: "Priestess", level: 60, class: 5, role: "healer", map: 309, in_group: true, in_instance: true, in_dungeon: true, mana_pct: 22, in_combat: false });
      const tank = makeBot({ guid: 402, name: "Shieldwall", level: 60, class: 1, role: "tank", map: 309, in_group: true, in_instance: true, in_dungeon: true, in_combat: false });
      const dps = makeBot({ guid: 403, name: "Fireball", level: 60, class: 8, role: "damage", map: 309, in_group: true, in_instance: true, in_dungeon: true, in_combat: false });

      // 1. OOM drinking in ZG raid -> /raid "oom drinking"
      await h.pushSnapshot([healer, tank, dps]);
      await tickGroupCallouts(h.ctx);
      expect(h.actions.some((a) => a.kind === "bot.group_chat" && a.channel === "raid" && /drink|mana/i.test(a.text))).toBe(true);

      // 2. Ready after drinking
      h.advance(30_000);
      await h.pushSnapshot([{ ...healer, mana_pct: 92 }, tank, dps]);
      await tickGroupCallouts(h.ctx);
      expect(h.actions.some((a) => a.kind === "bot.group_chat" && a.channel === "raid" && /ready|g2g|mana good/i.test(a.text))).toBe(true);

      // 3. Tank enters combat -> "pulling" / "inc" / "care pat"
      h.advance(80_000);
      await h.pushSnapshot([{ ...healer, mana_pct: 95 }, { ...tank, in_combat: true }, dps]);
      await tickGroupCallouts(h.ctx);
      expect(h.actions.some((a) => a.kind === "bot.group_chat" && a.channel === "raid" && /pull|inc|pat/i.test(a.text))).toBe(true);

      // 4. Boss kill -> "gz" / "nice kill" / "clean" / "gg"
      h.advance(30_000);
      const bossCalled = await notifyBossKillCallout(h.ctx, {
        guid: 403,
        name: "Fireball",
        level: 60,
        xp: 0,
        xp_next: 0,
        xp_locked: false,
        class_id: 8,
        race_id: 1,
        gold_copper: 0,
        bag_free: 10,
        map: 309,
        zone: 1977,
        area: 0,
        x: 0,
        y: 0,
        z: 0,
        alive: true,
        in_combat: false,
        in_bg: false,
        in_bg_queue: false,
        in_dungeon: true,
        in_raid: true,
        in_town: false,
        grouped: true,
        group_size: 20,
        group_leader: 402,
        guild_id: 0,
        guild_name: "",
        professions: [],
        nearby_players: [],
      });
      expect(bossCalled).toBe(true);
      expect(h.actions.some((a) => a.kind === "bot.group_chat" && a.channel === "raid" && /gz|nice|clean|gg/i.test(a.text))).toBe(true);

      // 5. Wipe (2/3 dead in instance) -> "mb run back" / "wipe"
      h.advance(30_000);
      await h.pushSnapshot([
        { ...healer, alive: false, hp_pct: 0 },
        { ...tank, alive: false, hp_pct: 0 },
        dps,
      ]);
      await tickGroupCallouts(h.ctx);
      expect(h.actions.some((a) => a.kind === "bot.group_chat" && a.channel === "raid" && /wipe|run back/i.test(a.text))).toBe(true);
    } finally {
      if (prev === undefined) delete process.env.AI_MMO_LIVING_WORLD_CHAT;
      else process.env.AI_MMO_LIVING_WORLD_CHAT = prev;
    }
  });

  test("controller registration handles player.level ding callout in group", async () => {
    const prev = process.env.AI_MMO_LIVING_WORLD_CHAT;
    process.env.AI_MMO_LIVING_WORLD_CHAT = "1";
    try {
      const h = createHarness(950_000);
      h.runtime.register(livingWorldChatController);
      const mate = makeBot({ guid: 501, name: "Buddy", level: 39, class: 5, role: "healer", map: 189, in_group: true, in_dungeon: true, in_instance: true, team: 0 });
      const dinged = makeBot({ guid: 502, name: "Leveler", level: 40, class: 1, role: "tank", map: 189, in_group: true, in_dungeon: true, in_instance: true, team: 0 });
      await h.pushSnapshot([mate, dinged]);
      await h.runtime.dispatch("forever", [{ kind: "player.level", player: dinged, old_level: 39 }]);
      await new Promise((r) => setTimeout(r, 15));
      expect(h.actions.some((a) => a.kind === "bot.group_chat" && a.channel === "party" && /gz|grats/i.test(a.text))).toBe(true);
    } finally {
      if (prev === undefined) delete process.env.AI_MMO_LIVING_WORLD_CHAT;
      else process.env.AI_MMO_LIVING_WORLD_CHAT = prev;
    }
  });
});
