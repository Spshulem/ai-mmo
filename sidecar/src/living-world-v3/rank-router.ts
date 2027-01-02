import { selectLocalIntent } from "./drives.ts";
import type { ExecutiveContext, ExecutiveDecision, ExecutiveRouter, V3Intent } from "./types.ts";

const rank = {
  backend: "v5.6-prior-omni",
  checkpoint: "v56_ultra_12M",
  mode: "rank",
};

// Keep the drive engine's priority and eligibility rules. The ranker can
// accept the current proposal or defer it, never synthesize a command.
function candidates({ life, body, marketHints }: ExecutiveContext) {
  const options = new Map<string, V3Intent>();
  options.set("continue", { kind: "continue", reason: "rank_defer" });
  const proposal = selectLocalIntent(life, body, marketHints);
  switch (proposal.kind) {
    case "set_posture": options.set("set_posture", proposal); break;
    case "instance_launch": options.set(`instance_launch:${proposal.activity}`, proposal); break;
    case "market_bias": options.set(`market_bias:${proposal.item_entry}`, proposal); break;
    case "pvp_queue": options.set(`pvp_queue:${proposal.bg_type}`, proposal); break;
  }
  return options;
}

export class RankRouter implements ExecutiveRouter {
  readonly name = "http_rank";
  private readonly identity = { ...rank, stream_id: `gam23-${crypto.randomUUID()}` };
  // Resolves to the paired checkpoint name the service reports at creation.
  private ready?: Promise<string>;
  private cold = false;

  constructor(
    private readonly token: string,
    private readonly timeoutMs: number,
    private readonly fallback: ExecutiveRouter,
  ) {}

  private async post(path: "streams" | "decide", body: object, signal: AbortSignal) {
    const response = await fetch(`https://api.openagi.sh/v1/${path}`, {
      method: "POST", redirect: "error", signal,
      headers: { "content-type": "application/json", authorization: `Bearer ${this.token}` },
      body: JSON.stringify(body),
    });
    if (response.status !== 200) throw new Error("Rank service unavailable");
    const result = await response.json() as Record<string, unknown>;
    if (result.ok !== true || !Object.entries(this.identity).every(([k, v]) => result[k] === v)) {
      throw new Error("Unexpected rank identity");
    }
    return result;
  }

  // No outcomes are sent, so a cold stream cannot warm up. Stop before paying
  // for decisions that would only be discarded.
  private park() {
    if (!this.cold) console.warn("Executive v5.6 inactive (stream is cold), using local_v3");
    this.cold = true;
  }

  private async open(signal: AbortSignal): Promise<string> {
    const stream = await this.post("streams", this.identity, signal);
    const paired = stream.cortical_checkpoint;
    if (typeof paired !== "string" || !paired) throw new Error("Unexpected rank identity");
    if (stream.warm !== true) this.park();
    return paired;
  }

  async decide(ctx: ExecutiveContext): Promise<ExecutiveDecision> {
    const start = performance.now();
    const options = candidates(ctx);
    if (this.cold || options.size < 2) return this.fallback.decide(ctx);
    const signal = AbortSignal.timeout(this.timeoutMs);
    const entity_id = String(ctx.life.guid);
    const decision_id = crypto.randomUUID();
    try {
      // Share initialization across concurrent ticks, never request reset.
      this.ready ??= this.open(signal).catch(() => {
        this.ready = undefined;
        throw new Error("Stream unavailable");
      });
      const paired = await this.ready;
      if (this.cold) return this.fallback.decide(ctx);
      const result = await this.post("decide", {
        stream_id: this.identity.stream_id, entity_id, decision_id,
        features: { level: ctx.body.level, ...ctx.life.drives },
        candidates: Array.from(options, ([id, intent]) => ({
          id, features: Object.fromEntries(Object.entries(intent).filter(([, v]) => typeof v === "number")),
        })),
      }, signal);
      const choice = result.choice;
      if (result.warm === false) this.park();
      if (result.cortical_checkpoint === paired && result.version === rank.backend && result.entity_id === entity_id &&
          result.decision_id === decision_id && result.route === "local" && result.warm === true &&
          typeof choice === "string" && !signal.aborted) {
        const intent = options.get(choice);
        if (intent && String(ctx.life.guid) === entity_id &&
            JSON.stringify(candidates(ctx).get(choice)) === JSON.stringify(intent)) {
          return { intent, source: "http_executive", latencyMs: performance.now() - start };
        }
      }
    } catch {
      // Never log request credentials or upstream errors.
    }
    return this.fallback.decide(ctx);
  }
}
