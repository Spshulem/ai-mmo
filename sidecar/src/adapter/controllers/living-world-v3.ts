// Living World v3.1 Controller: universal, open-ended macro + tactical learning loop over AiSoulBodyV3.
// Enabled via AI_MMO_LIVING_WORLD_V3=1 (works for ALL online bots, zero hardcoded rails).

import { AuctionLedger } from "../../living-world-v3/auction-ledger.ts";
import { applyObservedOutcomes, createLifeState, rememberLifeV3 } from "../../living-world-v3/drives.ts";
import { createExecutiveRouter } from "../../living-world-v3/executive-router.ts";
import { updateMarketItem, WATCHED_MARKET_ITEMS } from "../../living-world-v3/market.ts";
import type { BodyV3State, ExecutiveRouter, MarketItemState, MarketQuote, SoulLifeV3, TacticsV3 } from "../../living-world-v3/types.ts";
import { acked } from "../chat-observe.ts";
import type { AdapterContext, Controller } from "../runtime.ts";
import { observe, sessionOf } from "../v2.ts";
import { worldView } from "../world-state.ts";
import { enqueueAuctionTradeAnnouncement, notifyBossKillCallout } from "./living-world-chat.ts";

interface V3RuntimeState {
  router: ExecutiveRouter;
  auctionLedger: AuctionLedger;
  lives: Map<number, SoulLifeV3>;
  market: Map<number, MarketItemState>;
  cursor: number;
  marketCursor: number;
  lastTickMs: number;
  lastMarketMs: number;
  lastAuctionPollMs: number;
  lastSummaryBucket: number;
  steppingSinceMs: number;
  bgQueueTimes: number[];
  dungeonLaunchTimes: number[];
  raidLaunchTimes: number[];
  botBgCooldown: Map<number, number>;
  botDungeonCooldown: Map<number, number>;
  botRaidCooldown: Map<number, number>;
  bgThrottled: number;
  dungeonThrottled: number;
  raidThrottled: number;
  decisions: number;
  httpDecisions: number;
  outcomesSent: number;
  tacticsUpdates: number;
  postureUpdates: number;
  dungeonLaunches: number;
  raidLaunches: number;
  bgQueues: number;
  marketBiases: number;
  totalPveKills: number;
  totalBossKills: number;
  totalPvpKills: number;
  totalDeaths: number;
  totalFleeSaves: number;
  totalDefensiveCasts: number;
  totalLatencyMs: number;
}

const TICK_MS = 5_000;
const BOTS_PER_TICK = 60;
const STEP_CONCURRENCY = 8;
const STEP_STALE_LOCK_MS = 25_000;
const MARKET_SCAN_MS = 15_000;
const MAX_ACTIVE_PVP_BOTS = 36;
const MAX_BG_QUEUES_PER_MIN = 3;
const MAX_ACTIVE_DUNGEON_BOTS = 72;
const MAX_DUNGEON_LAUNCHES_PER_MIN = 3;
const AUCTION_POLL_MS = 15_000;
const MAX_ACTIVE_RAID_BOTS = 60;
const MAX_UBRS_BOTS = 10;
const MAX_RAID_LAUNCHES_PER_MIN = 2;
const CLASSIC_RAID_MAPS = new Set([229, 309, 249, 409, 469, 509, 531, 533]);
const BOT_BG_COOLDOWN_MS = 300_000;
const BOT_DUNGEON_COOLDOWN_MS = 300_000;
const BOT_RAID_COOLDOWN_MS = 600_000;

export function livingWorldV3Enabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.AI_MMO_LIVING_WORLD_V3 === "1";
}

function getState(ctx: AdapterContext): V3RuntimeState {
  return ctx.state<V3RuntimeState>("living-world-v3", () => ({
    router: createExecutiveRouter(),
    auctionLedger: new AuctionLedger(),
    lives: new Map(),
    market: new Map(),
    cursor: 0,
    marketCursor: 0,
    lastTickMs: 0,
    lastMarketMs: 0,
    lastAuctionPollMs: 0,
    lastSummaryBucket: 0,
    steppingSinceMs: 0,
    bgQueueTimes: [],
    dungeonLaunchTimes: [],
    raidLaunchTimes: [],
    botBgCooldown: new Map(),
    botDungeonCooldown: new Map(),
    botRaidCooldown: new Map(),
    bgThrottled: 0,
    dungeonThrottled: 0,
    raidThrottled: 0,
    decisions: 0,
    httpDecisions: 0,
    outcomesSent: 0,
    tacticsUpdates: 0,
    postureUpdates: 0,
    dungeonLaunches: 0,
    raidLaunches: 0,
    bgQueues: 0,
    marketBiases: 0,
    totalPveKills: 0,
    totalBossKills: 0,
    totalPvpKills: 0,
    totalDeaths: 0,
    totalFleeSaves: 0,
    totalDefensiveCasts: 0,
    totalLatencyMs: 0,
  }));
}

function tacticsKey(t: TacticsV3): string {
  return `${t.risk_tolerance}:${t.opener_aggression}:${t.flee_hp_pct}:${t.health_pot_pct}:${t.mana_pot_pct}:${t.pull_recovery_pct}:${t.skill_pace_bonus_pct}:${t.target_focus ?? 0}:${t.defensive_hp_pct ?? 0}:${t.pull_level_offset ?? 0}:${t.avoid_packs ?? 0}`;
}

async function scanOneMarketItem(ctx: AdapterContext, st: V3RuntimeState, now: number): Promise<void> {
  const item = WATCHED_MARKET_ITEMS[st.marketCursor % WATCHED_MARKET_ITEMS.length]!;
  st.marketCursor += 1;
  const res = await acked(ctx, { kind: "v3.market_quote", item_entry: item.entry, house_id: 1 });
  if (!res?.ok || !res.data) return;
  const q = res.data as unknown as MarketQuote;
  if (typeof q.listings !== "number") return;
  const next = updateMarketItem(st.market.get(item.entry), q, now);
  st.market.set(item.entry, next);
  if (Math.abs(next.lastBiasPct) >= 6) {
    console.log(
      `[living_world_v3] market_quote item=${item.name}(${item.entry}) listings=${q.listings} units=${q.total_units} bot_listings=${q.bot_listings} min_c=${q.min_unit} bias=${next.lastBiasPct}%`,
    );
  }
}

async function stepOneBot(ctx: AdapterContext, st: V3RuntimeState, guid: number, now: number): Promise<void> {
  const sess = sessionOf(ctx, guid);
  if (!sess?.online) return;
  let obs: Record<string, unknown>;
  try {
    obs = await observe(ctx, guid, sess.generation, ["body_v3"]);
  } catch {
    return;
  }
  const body = obs.body_v3 as BodyV3State | undefined;
  if (!body || typeof body.guid !== "number") return;

  let life = st.lives.get(guid);
  if (!life) {
    life = createLifeState(body, now);
    life.lastSessionGen = sess.generation;
    st.lives.set(guid, life);
  } else {
    // If bot relogged or worldserver restarted (generation changed), force re-sync of in-memory tactics & AH pricing bias.
    if (life.lastSessionGen !== sess.generation) {
      life.lastSessionGen = sess.generation;
      life.lastTacticsKey = "";
      life.lastAppliedBiasPct = undefined;
    }
    const delta = applyObservedOutcomes(life, body, now);
    st.totalPveKills += delta.pve_kills_delta;
    st.totalBossKills += delta.boss_kills_delta;
    if (delta.boss_kills_delta > 0) {
      await notifyBossKillCallout(ctx, body);
    }
    st.totalPvpKills += delta.pvp_kills_delta;
    st.totalDeaths += delta.deaths_delta;
    st.totalFleeSaves += delta.flee_saves_delta;
    st.totalDefensiveCasts += delta.defensive_casts_delta;

    // Stream real resolved gameplay outcomes back to the external learning router!
    if (delta.has_signal && st.router.observe) {
      const ok = await st.router.observe({
        ...delta,
        body,
        drives: life.drives,
        arc: life.arc,
      });
      if (ok) st.outcomesSent += 1;
    }
  }
  rememberLifeV3(life);

  const marketHints = [...st.market.values()].map((m) => ({
    item_entry: m.item_entry,
    bias_pct: m.lastBiasPct,
    listings: Math.round(m.ewmaListings),
    min_unit: Math.round(m.ewmaMinUnit),
  }));

  const decision = await st.router.decide({ body, life, marketHints, nowMs: now });
  st.decisions += 1;
  st.totalLatencyMs += decision.latencyMs;
  if (decision.source === "http_executive") st.httpDecisions += 1;
  life.lastDecisionMs = now;

  // Apply learned combat/recovery tactics whenever they change for this soul
  if (decision.tactics) {
    const t = decision.tactics;
    const key = tacticsKey(t);
    if (key !== life.lastTacticsKey) {
      const tr = await acked(ctx, {
        kind: "v3.set_tactics",
        bot: guid,
        risk_tolerance: t.risk_tolerance,
        opener_aggression: t.opener_aggression,
        flee_hp_pct: t.flee_hp_pct,
        health_pot_pct: t.health_pot_pct,
        mana_pot_pct: t.mana_pot_pct,
        pull_recovery_pct: t.pull_recovery_pct,
        skill_pace_bonus_pct: t.skill_pace_bonus_pct,
        target_focus: t.target_focus ?? 0,
        defensive_hp_pct: t.defensive_hp_pct ?? 0,
        pull_level_offset: t.pull_level_offset ?? 0,
        avoid_packs: t.avoid_packs ?? 0,
      });
      if (tr?.ok) {
        st.tacticsUpdates += 1;
        life.lastTacticsKey = key;
        if (t.stance) life.lastTacticalStance = t.stance;
      }
    }
  }

  // Apply orthogonal bot-wide AH pricing bias (item_entry = 0) whenever it changes for this soul
  if (
    decision.pricing_bias_pct !== undefined &&
    decision.pricing_bias_pct !== life.lastAppliedBiasPct
  ) {
    const br = await acked(ctx, {
      kind: "v3.market_bias",
      bot: guid,
      item_entry: 0,
      bias_pct: decision.pricing_bias_pct,
    });
    if (br?.ok) {
      st.marketBiases += 1;
      life.lastAppliedBiasPct = decision.pricing_bias_pct;
      life.lastAppliedBiasAtMs = now;
    }
  }

  const intent = decision.intent;
  if (intent.kind === "set_posture") {
    const r = await acked(ctx, {
      kind: "v3.set_posture",
      bot: guid,
      solo: intent.solo,
      group: intent.group,
      pvp: intent.pvp,
      profession: intent.profession,
      social: intent.social,
      econ_profile: intent.econ_profile,
      ...(intent.xp_lock !== undefined ? { xp_lock: intent.xp_lock } : {}),
    });
    if (r?.ok) {
      st.postureUpdates += 1;
      life.lastActionLabel = intent.reason;
      if (intent.xp_lock !== undefined) life.xpLocked = intent.xp_lock;
    }
  } else if (intent.kind === "pvp_queue") {
    const botsNow = worldView(ctx).current.bots;
    const activePvp = botsNow.filter((b) => b.in_battleground || b.in_bg_queue || b.bg_queued).length;
    st.bgQueueTimes = st.bgQueueTimes.filter((t) => now - t < 60_000);
    const botCd = st.botBgCooldown.get(guid) ?? 0;
    if (activePvp >= MAX_ACTIVE_PVP_BOTS || st.bgQueueTimes.length >= MAX_BG_QUEUES_PER_MIN || now - botCd < BOT_BG_COOLDOWN_MS) {
      st.bgThrottled += 1;
    } else {
      st.bgQueueTimes.push(now);
      st.botBgCooldown.set(guid, now);
      const r = await acked(ctx, { kind: "v3.pvp_queue", bot: guid, bg_type: intent.bg_type });
      if (r?.ok) {
        st.bgQueues += 1;
        life.lastActionLabel = `queued for ${intent.bg_name}`;
      }
    }
  } else if (intent.kind === "instance_launch") {
    const botsNow = worldView(ctx).current.bots;
    const matchedAct = body.eligible_dungeons?.find((d) => d.activity === intent.activity);
    const isRaid = Boolean(intent.is_raid || matchedAct?.is_raid || (matchedAct && matchedAct.size > 5));
    if (isRaid) {
      const activeRaid = botsNow.filter((b) => CLASSIC_RAID_MAPS.has(b.map)).length;
      const activeUbrs = botsNow.filter((b) => b.map === 229).length;
      const isUbrs = intent.activity === 214272;
      st.raidLaunchTimes = st.raidLaunchTimes.filter((t) => now - t < 60_000);
      const botCd = st.botRaidCooldown.get(guid) ?? 0;
      if (
        activeRaid >= MAX_ACTIVE_RAID_BOTS ||
        (isUbrs && activeUbrs >= MAX_UBRS_BOTS) ||
        st.raidLaunchTimes.length >= MAX_RAID_LAUNCHES_PER_MIN ||
        now - botCd < BOT_RAID_COOLDOWN_MS
      ) {
        st.raidThrottled += 1;
      } else {
        st.botRaidCooldown.set(guid, now);
        const r = await acked(ctx, { kind: "v3.instance_launch", bot: guid, activity: intent.activity });
        if (r?.ok) {
          st.raidLaunchTimes.push(now);
          st.raidLaunches += 1;
          life.lastActionLabel = `launched raid ${intent.dungeon_name}`;
          console.log(`[living_world_v3] raid_launched bot=${guid} activity=${intent.activity} name=${intent.dungeon_name}`);
        } else {
          console.log(`[living_world_v3] raid_launch_refused bot=${guid} activity=${intent.activity} name=${intent.dungeon_name} err=${r?.error ?? "no_ack"}`);
        }
      }
    } else {
      const activeDungeon = botsNow.filter((b) => b.in_dungeon && !CLASSIC_RAID_MAPS.has(b.map)).length;
      st.dungeonLaunchTimes = st.dungeonLaunchTimes.filter((t) => now - t < 60_000);
      const botCd = st.botDungeonCooldown.get(guid) ?? 0;
      if (activeDungeon >= MAX_ACTIVE_DUNGEON_BOTS || st.dungeonLaunchTimes.length >= MAX_DUNGEON_LAUNCHES_PER_MIN || now - botCd < BOT_DUNGEON_COOLDOWN_MS) {
        st.dungeonThrottled += 1;
      } else {
        st.dungeonLaunchTimes.push(now);
        st.botDungeonCooldown.set(guid, now);
        const r = await acked(ctx, { kind: "v3.instance_launch", bot: guid, activity: intent.activity });
        if (r?.ok) {
          st.dungeonLaunches += 1;
          life.lastActionLabel = `launched ${intent.dungeon_name}`;
        }
      }
    }
  } else if (intent.kind === "market_bias") {
    const r = await acked(ctx, { kind: "v3.market_bias", bot: guid, item_entry: intent.item_entry, bias_pct: intent.bias_pct });
    if (r?.ok) {
      st.marketBiases += 1;
      if (intent.item_entry === 0 || life.lastAppliedBiasPct === undefined) {
        life.lastAppliedBiasPct = intent.bias_pct;
        life.lastAppliedBiasAtMs = now;
      }
      life.lastActionLabel = `adjusted AH pricing (${intent.bias_pct > 0 ? "+" : ""}${intent.bias_pct}%)`;
    }
  }
}

export const livingWorldV3Controller: Controller<"world.snapshot"> = {
  name: "living-world-v3",
  kinds: ["world.snapshot"],
  handle(ctx, event) {
    if (event.kind !== "world.snapshot" || !livingWorldV3Enabled()) return;
    const st = getState(ctx);
    const now = ctx.now();

    if (now - st.lastMarketMs >= MARKET_SCAN_MS) {
      st.lastMarketMs = now;
      ctx.background("living-world-v3-market", async (bg) => {
        await scanOneMarketItem(bg, st, now);
      });
    }

    if (now - st.lastAuctionPollMs >= AUCTION_POLL_MS) {
      st.lastAuctionPollMs = now;
      ctx.background("living-world-v3-auction-ledger", async (bg) => {
        await st.auctionLedger.poll(st.lives, st.router, (listing) => {
          enqueueAuctionTradeAnnouncement(bg, listing);
        });
      });
    }

    if (now - st.lastTickMs < TICK_MS) return;
    if (st.steppingSinceMs > 0 && now - st.steppingSinceMs < STEP_STALE_LOCK_MS) return;
    st.lastTickMs = now;
    const bots = worldView(ctx).current.bots;
    if (bots.length === 0) return;

    const batch: number[] = [];
    const seen = new Set<number>();
    const humans = worldView(ctx).current.humans;
    for (const h of humans) {
      for (const b of bots) {
        if (batch.length >= BOTS_PER_TICK) break;
        if (st.lives.has(b.guid) || seen.has(b.guid) || b.map !== h.map) continue;
        const dx = b.x - h.x, dy = b.y - h.y;
        if (dx * dx + dy * dy <= 60 * 60) {
          batch.push(b.guid);
          seen.add(b.guid);
        }
      }
    }
    let advanced = 0;
    for (let i = 0; i < bots.length && batch.length < BOTS_PER_TICK; i++) {
      const b = bots[(st.cursor + i) % bots.length]!;
      advanced += 1;
      if (seen.has(b.guid)) continue;
      batch.push(b.guid);
      seen.add(b.guid);
    }
    st.cursor = (st.cursor + Math.max(1, advanced)) % bots.length;

    st.steppingSinceMs = now;
    ctx.background("living-world-v3-step", async (bg) => {
      try {
        for (let i = 0; i < batch.length; i += STEP_CONCURRENCY) {
          const chunk = batch.slice(i, i + STEP_CONCURRENCY);
          await Promise.all(chunk.map((guid) => stepOneBot(bg, st, guid, now)));
        }
        const bucket = Math.floor(st.decisions / 60);
        if (bucket > st.lastSummaryBucket) {
          st.lastSummaryBucket = bucket;
          const avgMs = (st.totalLatencyMs / Math.max(1, st.decisions)).toFixed(2);
          console.log(
            `[living_world_v3] summary router=${st.router.name} tracked=${st.lives.size} decisions=${st.decisions} http_ok=${st.httpDecisions} outcomes=${st.outcomesSent} tactics=${st.tacticsUpdates} posture=${st.postureUpdates} dungeons=${st.dungeonLaunches}(thr=${st.dungeonThrottled}) raids=${st.raidLaunches}(thr=${st.raidThrottled}) bg=${st.bgQueues}(thr=${st.bgThrottled}) ah=${st.marketBiases} ah_sold=${st.auctionLedger.soldCount} ah_exp=${st.auctionLedger.expiredCount} ah_can=${st.auctionLedger.cancelledCount} kills=${st.totalPveKills}/${st.totalPvpKills}pvp/${st.totalBossKills}boss deaths=${st.totalDeaths} flee_saves=${st.totalFleeSaves} def_casts=${st.totalDefensiveCasts} avg_ms=${avgMs}`,
          );
        }
      } finally {
        st.steppingSinceMs = 0;
      }
    });
  },
};
