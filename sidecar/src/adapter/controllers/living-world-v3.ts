// Living World v3 Controller: universal, open-ended life loop over AiSoulBodyV3.
// Enabled via AI_MMO_LIVING_WORLD_V3=1 (works for ALL online bots, zero hardcoded rails).

import { applyObservedOutcomes, createLifeState, rememberLifeV3 } from "../../living-world-v3/drives.ts";
import { createExecutiveRouter } from "../../living-world-v3/executive-router.ts";
import { updateMarketItem, WATCHED_MARKET_ITEMS } from "../../living-world-v3/market.ts";
import type { BodyV3State, ExecutiveRouter, MarketItemState, MarketQuote, SoulLifeV3 } from "../../living-world-v3/types.ts";
import { acked } from "../chat-observe.ts";
import type { AdapterContext, Controller } from "../runtime.ts";
import { observe, sessionOf } from "../v2.ts";
import { worldView } from "../world-state.ts";

interface V3RuntimeState {
  router: ExecutiveRouter;
  lives: Map<number, SoulLifeV3>;
  market: Map<number, MarketItemState>;
  cursor: number;
  marketCursor: number;
  lastTickMs: number;
  lastMarketMs: number;
  lastSummaryBucket: number;
  decisions: number;
  postureUpdates: number;
  dungeonLaunches: number;
  bgQueues: number;
  marketBiases: number;
}

const TICK_MS = 10_000;
const BOTS_PER_TICK = 15;
const MARKET_SCAN_MS = 15_000;

export function livingWorldV3Enabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.AI_MMO_LIVING_WORLD_V3 === "1";
}

function getState(ctx: AdapterContext): V3RuntimeState {
  return ctx.state<V3RuntimeState>("living-world-v3", () => ({
    router: createExecutiveRouter(),
    lives: new Map(),
    market: new Map(),
    cursor: 0,
    marketCursor: 0,
    lastTickMs: 0,
    lastMarketMs: 0,
    lastSummaryBucket: 0,
    decisions: 0,
    postureUpdates: 0,
    dungeonLaunches: 0,
    bgQueues: 0,
    marketBiases: 0,
  }));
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
    st.lives.set(guid, life);
  } else {
    applyObservedOutcomes(life, body, now);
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
  life.lastDecisionMs = now;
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
    const r = await acked(ctx, { kind: "v3.pvp_queue", bot: guid, bg_type: intent.bg_type });
    if (r?.ok) {
      st.bgQueues += 1;
      life.lastActionLabel = `queued for ${intent.bg_name}`;
    }
  } else if (intent.kind === "instance_launch") {
    const r = await acked(ctx, { kind: "v3.instance_launch", bot: guid, activity: intent.activity });
    if (r?.ok) {
      st.dungeonLaunches += 1;
      life.lastActionLabel = `launched ${intent.dungeon_name}`;
    }
  } else if (intent.kind === "market_bias") {
    const r = await acked(ctx, { kind: "v3.market_bias", bot: guid, item_entry: intent.item_entry, bias_pct: intent.bias_pct });
    if (r?.ok) {
      st.marketBiases += 1;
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

    if (now - st.lastTickMs < TICK_MS) return;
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

    ctx.background("living-world-v3-step", async (bg) => {
      for (const guid of batch) {
        await stepOneBot(bg, st, guid, now);
      }
      const bucket = Math.floor(st.decisions / 30);
      if (bucket > st.lastSummaryBucket) {
        st.lastSummaryBucket = bucket;
        console.log(
          `[living_world_v3] summary tracked=${st.lives.size} decisions=${st.decisions} posture=${st.postureUpdates} dungeons=${st.dungeonLaunches} bg_queues=${st.bgQueues} market_biases=${st.marketBiases}`,
        );
      }
    });
  },
};
