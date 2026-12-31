// Model-agnostic ExecutiveRouter boundary for Living World v3.
// Strictly zero proprietary model internals in this repo: talks either to the fast
// local drive engine (<1 ms, $0) OR to any external HTTP executive service via JSON.

import { RankRouter } from "./rank-router.ts";
import { selectLocalIntent } from "./drives.ts";
import type { AuctionOutcomeEvent, ExecutiveContext, ExecutiveDecision, ExecutiveRouter, TacticsV3, V3Intent } from "./types.ts";

export class LocalDriveRouter implements ExecutiveRouter {
  readonly name = "local_v3";

  async decide(ctx: ExecutiveContext): Promise<ExecutiveDecision> {
    const t0 = performance.now();
    const intent = selectLocalIntent(ctx.life, ctx.body, ctx.marketHints);
    return {
      intent,
      source: "local_v3",
      latencyMs: Math.max(0.01, Number((performance.now() - t0).toFixed(3))),
    };
  }

  async observe(_event: Record<string, unknown>): Promise<boolean> {
    return false;
  }

  async observeAuction(_event: AuctionOutcomeEvent): Promise<boolean> {
    return false;
  }
}

function parseTactics(raw: unknown): TacticsV3 | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  if (typeof r.risk_tolerance !== "number" || typeof r.opener_aggression !== "number") return undefined;
  return {
    stance: typeof r.stance === "string" ? r.stance : undefined,
    stance_id: typeof r.stance_id === "number" ? r.stance_id : undefined,
    risk_tolerance: r.risk_tolerance,
    opener_aggression: r.opener_aggression,
    flee_hp_pct: typeof r.flee_hp_pct === "number" ? r.flee_hp_pct : 0,
    health_pot_pct: typeof r.health_pot_pct === "number" ? r.health_pot_pct : 0,
    mana_pot_pct: typeof r.mana_pot_pct === "number" ? r.mana_pot_pct : 0,
    pull_recovery_pct: typeof r.pull_recovery_pct === "number" ? r.pull_recovery_pct : 0,
    skill_pace_bonus_pct: typeof r.skill_pace_bonus_pct === "number" ? r.skill_pace_bonus_pct : 0,
    target_focus: typeof r.target_focus === "number" ? r.target_focus : 0,
    defensive_hp_pct: typeof r.defensive_hp_pct === "number" ? r.defensive_hp_pct : 0,
    pull_level_offset: typeof r.pull_level_offset === "number" ? r.pull_level_offset : 0,
    avoid_packs: typeof r.avoid_packs === "number" ? r.avoid_packs : 0,
    predicted_reward: typeof r.predicted_reward === "number" ? r.predicted_reward : undefined,
    epistemic_sigma: typeof r.epistemic_sigma === "number" ? r.epistemic_sigma : undefined,
    encounters: typeof r.encounters === "number" ? r.encounters : undefined,
  };
}

export class HttpExecutiveRouter implements ExecutiveRouter {
  readonly name = "http_executive";
  private readonly fallback = new LocalDriveRouter();

  constructor(
    private readonly baseUrl: string,
    private readonly token: string,
    private readonly timeoutMs = 450,
  ) {}

  async decide(ctx: ExecutiveContext): Promise<ExecutiveDecision> {
    const t0 = performance.now();
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.timeoutMs);
    try {
      const res = await fetch(`${this.baseUrl.replace(/\/$/, "")}/v3/decide`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(this.token ? { authorization: `Bearer ${this.token}` } : {}),
        },
        body: JSON.stringify({
          soul_id: ctx.life.guid,
          body: ctx.body,
          drives: ctx.life.drives,
          arc: ctx.life.arc,
          market_hints: ctx.marketHints,
        }),
        signal: ctrl.signal,
      });

      if (res.ok) {
        const json = (await res.json()) as {
          intent?: V3Intent;
          tactics?: unknown;
          pricing_bias_pct?: unknown;
          pricing_arm?: unknown;
        };
        if (json?.intent && typeof json.intent.kind === "string") {
          const pricingBias =
            typeof json.pricing_bias_pct === "number" && Number.isFinite(json.pricing_bias_pct)
              ? Math.max(-50, Math.min(50, Math.round(json.pricing_bias_pct)))
              : undefined;
          return {
            intent: json.intent,
            tactics: parseTactics(json.tactics),
            ...(pricingBias !== undefined ? { pricing_bias_pct: pricingBias } : {}),
            ...(typeof json.pricing_arm === "string" ? { pricing_arm: json.pricing_arm } : {}),
            source: "http_executive",
            latencyMs: Number((performance.now() - t0).toFixed(3)),
          };
        }
      }
    } catch {
      // Fail-open to fast local router so the living world never stalls.
    } finally {
      clearTimeout(timer);
    }
    return this.fallback.decide(ctx);
  }

  async observe(event: Record<string, unknown>): Promise<boolean> {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), this.timeoutMs);
      const res = await fetch(`${this.baseUrl.replace(/\/$/, "")}/v3/outcome`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(this.token ? { authorization: `Bearer ${this.token}` } : {}),
        },
        body: JSON.stringify(event),
        signal: ctrl.signal,
      });
      clearTimeout(timer);
      return res.ok;
    } catch {
      return false;
    }
  }

  async observeAuction(event: AuctionOutcomeEvent): Promise<boolean> {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), this.timeoutMs);
      const res = await fetch(`${this.baseUrl.replace(/\/$/, "")}/v3/auction_outcome`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(this.token ? { authorization: `Bearer ${this.token}` } : {}),
        },
        body: JSON.stringify(event),
        signal: ctrl.signal,
      });
      clearTimeout(timer);
      return res.ok;
    } catch {
      return false;
    }
  }
}

export function parseExecutiveTimeoutMs(raw: string | undefined): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 450;
  return Math.max(100, Math.min(15_000, Math.round(n)));
}

export function createExecutiveRouter(env: Record<string, string | undefined> = process.env): ExecutiveRouter {
  const model = env.AI_MMO_V3_EXECUTIVE_MODEL?.trim();
  if (model && model !== "wow-classic-v3.5") {
    const token = env.AI_MMO_V56_TOKEN?.trim();
    if (model === "v5.6" && token) {
      return new RankRouter(token, parseExecutiveTimeoutMs(env.AI_MMO_V3_EXECUTIVE_TIMEOUT_MS), new LocalDriveRouter());
    }
    console.warn(model === "v5.6"
      ? "Executive v5.6 unavailable (missing dedicated key), using local_v3"
      : "Invalid executive model, using local_v3");
    return new LocalDriveRouter();
  }
  const url = env.AI_MMO_V3_EXECUTIVE_URL?.trim();
  if (url) {
    const timeoutMs = parseExecutiveTimeoutMs(env.AI_MMO_V3_EXECUTIVE_TIMEOUT_MS);
    return new HttpExecutiveRouter(url, env.AI_MMO_V3_EXECUTIVE_TOKEN?.trim() ?? "", timeoutMs);
  }
  return new LocalDriveRouter();
}
