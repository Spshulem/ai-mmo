// Real-time AH Market Elasticity Tracker (scales prices UP on scarcity, DOWN on glut).

import type { MarketItemState, MarketQuote } from "./types.ts";

export const WATCHED_MARKET_ITEMS: ReadonlyArray<{ entry: number; name: string }> = [
  { entry: 2996, name: "Bolt of Linen Cloth" },
  { entry: 2318, name: "Light Leather" },
  { entry: 2840, name: "Copper Bar" },
  { entry: 2997, name: "Bolt of Woolen Cloth" },
  { entry: 3575, name: "Iron Bar" },
  { entry: 4305, name: "Bolt of Silk Cloth" },
  { entry: 4339, name: "Bolt of Mageweave" },
  { entry: 2770, name: "Copper Ore" },
  { entry: 2589, name: "Linen Cloth" },
  { entry: 2447, name: "Peacebloom" },
  { entry: 765,  name: "Silverleaf" },
  { entry: 2771, name: "Tin Ore" },
  { entry: 2592, name: "Wool Cloth" },
  { entry: 4306, name: "Silk Cloth" },
  { entry: 2450, name: "Briarthorn" },
  { entry: 2452, name: "Swiftthistle" },
  { entry: 2772, name: "Iron Ore" },
  { entry: 4338, name: "Mageweave Cloth" },
  { entry: 14047, name: "Runecloth" },
  { entry: 10620, name: "Thorium Ore" },
  { entry: 13468, name: "Black Lotus" },
];

export function updateMarketItem(prev: MarketItemState | undefined, quote: MarketQuote, nowMs: number): MarketItemState {
  const alpha = 0.25;
  if (!prev) {
    const initialBias = quote.listings <= 2 ? 12 : quote.listings >= 15 ? -10 : 0;
    return {
      item_entry: quote.item_entry,
      ewmaListings: Math.max(1, quote.listings),
      ewmaUnits: Math.max(1, quote.total_units),
      ewmaMinUnit: quote.min_unit,
      samples: 1,
      lastBiasPct: initialBias,
      lastQuoteAtMs: nowMs,
    };
  }
  const ewmaListings = prev.ewmaListings * (1 - alpha) + quote.listings * alpha;
  const ewmaUnits = prev.ewmaUnits * (1 - alpha) + quote.total_units * alpha;
  const ewmaMinUnit = quote.min_unit > 0
    ? (prev.ewmaMinUnit > 0 ? prev.ewmaMinUnit * (1 - alpha) + quote.min_unit * alpha : quote.min_unit)
    : prev.ewmaMinUnit;

  // Dynamic elasticity:
  // - Scarcity (<= 2 listings or units < 55% of rolling average) -> scale UP +6..+28%
  // - Glut (listings > 140% of average or >= 18 competing lots)  -> scale DOWN -6..-28%
  let bias = prev.lastBiasPct;
  if (quote.listings <= 2 || quote.total_units < prev.ewmaUnits * 0.55) {
    bias = Math.min(28, Math.max(6, bias + 6));
  } else if (quote.listings >= 18 || quote.total_units > prev.ewmaUnits * 1.45) {
    bias = Math.max(-28, Math.min(-6, bias - 6));
  } else {
    // Gentle mean reversion when market is balanced
    bias = Math.trunc(bias * 0.7);
  }

  return {
    item_entry: quote.item_entry,
    ewmaListings,
    ewmaUnits,
    ewmaMinUnit,
    samples: prev.samples + 1,
    lastBiasPct: bias,
    lastQuoteAtMs: nowMs,
  };
}
