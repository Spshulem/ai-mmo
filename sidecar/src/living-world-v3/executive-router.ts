// Model-agnostic ExecutiveRouter boundary for Living World v3.
// Strictly zero proprietary model internals in this repo: talks either to the fast
// local drive engine (<1 ms, $0) OR to any external HTTP executive service via JSON.

import { selectLocalIntent } from "./drives.ts";
import type { ExecutiveContext, ExecutiveDecision, ExecutiveRouter, V3Intent } from "./types.ts";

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
}

export class HttpExecutiveRouter implements ExecutiveRouter {
  readonly name = "http_executive";
  private readonly fallback = new LocalDriveRouter();

  constructor(
    private readonly baseUrl: string,
    private readonly token: string,
    private readonly timeoutMs = 400,
  ) {}

  async decide(ctx: ExecutiveContext): Promise<ExecutiveDecision> {
    const t0 = performance.now();
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), this.timeoutMs);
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
      clearTimeout(timer);
      if (res.ok) {
        const json = (await res.json()) as { intent?: V3Intent };
        if (json?.intent && typeof json.intent.kind === "string") {
          return {
            intent: json.intent,
            source: "http_executive",
            latencyMs: Number((performance.now() - t0).toFixed(3)),
          };
        }
      }
    } catch {
      // Fail-open to fast local router so the living world never stalls.
    }
    return this.fallback.decide(ctx);
  }
}

export function createExecutiveRouter(env: Record<string, string | undefined> = process.env): ExecutiveRouter {
  const url = env.AI_MMO_V3_EXECUTIVE_URL?.trim();
  if (url) {
    return new HttpExecutiveRouter(url, env.AI_MMO_V3_EXECUTIVE_TOKEN?.trim() ?? "");
  }
  return new LocalDriveRouter();
}
