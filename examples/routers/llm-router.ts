#!/usr/bin/env bun
/**
 * Starter HTTP Decision Router for AI MMO Living World v3.
 *
 * Implements the sidecar router contract:
 *   POST /v3/decide
 *   POST /v3/outcome
 *   POST /v3/auction_outcome
 *   GET  /health
 *
 * Supported backends (set ROUTER_BACKEND):
 *   - "openai_chat" (default): Any OpenAI-compatible /chat/completions server
 *       * OpenAI:     LLM_BASE_URL=https://api.openai.com/v1  LLM_MODEL=gpt-5.6-luna
 *       * Ollama:     LLM_BASE_URL=http://127.0.0.1:11434/v1  LLM_MODEL=qwen2.5:7b
 *       * LM Studio:  LLM_BASE_URL=http://127.0.0.1:1234/v1   LLM_MODEL=local-model
 *       * vLLM:       LLM_BASE_URL=http://127.0.0.1:8000/v1   LLM_MODEL=<served-model>
 *       * OpenRouter: LLM_BASE_URL=https://openrouter.ai/api/v1 LLM_MODEL=<provider/model>
 *   - "openai_decisions": OpenAI Decisions API (https://api.openai.com/v1/decisions)
 *       * Requires OPENAI_API_KEY (default model: gpt-6-luna)
 *
 * Note on learning:
 *   Frozen LLMs and the OpenAI Decisions API do not update their weights from
 *   live gameplay or Auction House outcomes, so /v3/outcome and /v3/auction_outcome
 *   are acknowledged as no-ops here. For online self-learning at 1,000+ bot scale,
 *   see docs/MODELS.md.
 */

const PORT = Number(process.env.ROUTER_PORT ?? 7799);
const BIND = process.env.ROUTER_BIND ?? "0.0.0.0";
const ROUTER_TOKEN = process.env.ROUTER_TOKEN?.trim() ?? "";
const BACKEND = (process.env.ROUTER_BACKEND ?? "openai_chat").trim() as
  | "openai_chat"
  | "openai_decisions";
const LLM_BASE_URL = (process.env.LLM_BASE_URL ?? "https://api.openai.com/v1").replace(/\/$/, "");
const LLM_API_KEY = (process.env.LLM_API_KEY ?? process.env.OPENAI_API_KEY ?? "").trim();
const LLM_MODEL = (
  process.env.LLM_MODEL ??
  (BACKEND === "openai_decisions" ? "gpt-6-luna" : "gpt-5.6-luna")
).trim();
const LLM_TIMEOUT_MS = Math.max(500, Math.min(15_000, Number(process.env.LLM_TIMEOUT_MS ?? 4000) || 4000));

interface EligibleBg {
  bg_type: number;
  name: string;
}

interface EligibleDungeon {
  activity: number;
  name: string;
  size: number;
  is_raid?: boolean;
  min_lvl: number;
  max_lvl: number;
}

interface DecideRequest {
  soul_id: number;
  arc?: string;
  drives?: Record<string, number>;
  body: {
    guid: number;
    name: string;
    level: number;
    class_id: number;
    gold_copper: number;
    bag_free: number;
    alive: boolean;
    in_combat: boolean;
    in_bg: boolean;
    in_bg_queue: boolean;
    in_dungeon: boolean;
    in_raid: boolean;
    in_town: boolean;
    grouped: boolean;
    group_size: number;
    eligible_bgs?: EligibleBg[];
    eligible_dungeons?: EligibleDungeon[];
    combat?: {
      pve_kills?: number;
      boss_kills?: number;
      pvp_kills?: number;
      deaths?: number;
      combat_streak?: number;
    };
  };
  market_hints?: Array<{ item_entry: number; bias_pct: number; listings: number; min_unit: number }>;
}

interface CandidateOption {
  id: string;
  description: string;
  intent: Record<string, unknown>;
}

const STANCE_PRESETS = {
  conservative: {
    stance: "conservative",
    stance_id: 0,
    risk_tolerance: 0.25,
    opener_aggression: 0.3,
    flee_hp_pct: 28,
    health_pot_pct: 48,
    mana_pot_pct: 35,
    pull_recovery_pct: 80,
    skill_pace_bonus_pct: 0,
    defensive_hp_pct: 55,
    pull_level_offset: -1,
    avoid_packs: 1,
  },
  balanced: {
    stance: "balanced",
    stance_id: 1,
    risk_tolerance: 0.55,
    opener_aggression: 0.55,
    flee_hp_pct: 16,
    health_pot_pct: 36,
    mana_pot_pct: 25,
    pull_recovery_pct: 68,
    skill_pace_bonus_pct: 5,
    defensive_hp_pct: 42,
    pull_level_offset: 0,
    avoid_packs: 0,
  },
  aggressive: {
    stance: "aggressive",
    stance_id: 2,
    risk_tolerance: 0.8,
    opener_aggression: 0.85,
    flee_hp_pct: 8,
    health_pot_pct: 28,
    mana_pot_pct: 20,
    pull_recovery_pct: 55,
    skill_pace_bonus_pct: 12,
    defensive_hp_pct: 30,
    pull_level_offset: 1,
    avoid_packs: 0,
  },
} as const;

type StanceName = keyof typeof STANCE_PRESETS;

function buildCandidates(req: DecideRequest): CandidateOption[] {
  const b = req.body;
  const opts: CandidateOption[] = [
    {
      id: "continue",
      description: "Keep current activity without changing posture or queuing.",
      intent: { kind: "continue", reason: "router_continue" },
    },
    {
      id: "solo_level",
      description: "Focus on solo questing, grinding, and leveling.",
      intent: {
        kind: "set_posture",
        solo: 0.7,
        group: 0.1,
        pvp: 0.05,
        profession: 0.1,
        social: 0.05,
        econ_profile: 0,
        reason: "router_solo_level",
      },
    },
    {
      id: "gather_craft",
      description: "Prioritize gathering, professions, and Auction House trading.",
      intent: {
        kind: "set_posture",
        solo: 0.25,
        group: 0.05,
        pvp: 0.05,
        profession: 0.55,
        social: 0.1,
        econ_profile: 2,
        reason: "router_gather_craft",
      },
    },
    {
      id: "group_social",
      description: "Prioritize grouping, guild social life, and capital visits.",
      intent: {
        kind: "set_posture",
        solo: 0.15,
        group: 0.45,
        pvp: 0.1,
        profession: 0.1,
        social: 0.2,
        econ_profile: 1,
        reason: "router_group_social",
      },
    },
  ];

  if (!b.in_bg && !b.in_bg_queue && !b.in_dungeon && !b.in_raid && b.eligible_bgs?.length) {
    for (const bg of b.eligible_bgs.slice(0, 2)) {
      opts.push({
        id: `pvp_queue:${bg.bg_type}`,
        description: `Queue for ${bg.name} PvP Battleground.`,
        intent: {
          kind: "pvp_queue",
          bg_type: bg.bg_type,
          bg_name: bg.name,
          reason: `router_bg_${bg.bg_type}`,
        },
      });
    }
  }

  if (!b.in_bg && !b.in_dungeon && !b.in_raid && b.eligible_dungeons?.length) {
    for (const inst of b.eligible_dungeons.slice(0, 3)) {
      opts.push({
        id: `instance:${inst.activity}`,
        description: `Form or join ${inst.is_raid ? "raid" : "dungeon"}: ${inst.name} (${inst.size}-player).`,
        intent: {
          kind: "instance_launch",
          activity: inst.activity,
          dungeon_name: inst.name,
          ...(inst.is_raid ? { is_raid: true } : {}),
          reason: `router_inst_${inst.activity}`,
        },
      });
    }
  }

  return opts;
}

function summarizeState(req: DecideRequest): Record<string, unknown> {
  const b = req.body;
  return {
    soul_id: req.soul_id,
    name: b.name,
    level: b.level,
    class_id: b.class_id,
    arc: req.arc ?? "leveler",
    drives: req.drives ?? {},
    gold_silver: Math.round((b.gold_copper ?? 0) / 100),
    bag_free: b.bag_free,
    in_combat: b.in_combat,
    in_town: b.in_town,
    in_bg: b.in_bg,
    in_dungeon: b.in_dungeon,
    in_raid: b.in_raid,
    grouped: b.grouped,
    group_size: b.group_size,
    combat: b.combat ?? {},
    market_hints_count: req.market_hints?.length ?? 0,
  };
}

function clampBias(v: unknown): number {
  if (typeof v !== "number" || !Number.isFinite(v)) return 0;
  return Math.max(-50, Math.min(50, Math.round(v)));
}

async function decideWithOpenAiDecisions(
  req: DecideRequest,
  candidates: CandidateOption[],
): Promise<Record<string, unknown>> {
  if (!LLM_API_KEY) throw new Error("OPENAI_API_KEY is required for openai_decisions backend");

  const payload = {
    model: LLM_MODEL,
    input: JSON.stringify(summarizeState(req)),
    questions: [
      {
        type: "choice",
        name: "action",
        instructions:
          "Pick the next high-level goal for this Classic WoW character based on its level, arc, drives, combat history, and current location.",
        choices: candidates.map((c) => ({ value: c.id, description: c.description })),
      },
      {
        type: "choice",
        name: "stance",
        instructions:
          "Pick the combat risk stance: conservative after recent deaths, aggressive on strong kill streaks, or balanced otherwise.",
        choices: [
          { value: "conservative", description: "Careful pulls, earlier potions and flee threshold." },
          { value: "balanced", description: "Standard solo and group combat pacing." },
          { value: "aggressive", description: "Faster pulls and offensive openers." },
        ],
      },
    ],
  };

  const res = await fetch("https://api.openai.com/v1/decisions", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${LLM_API_KEY}`,
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(LLM_TIMEOUT_MS),
  });

  if (!res.ok) {
    throw new Error(`openai_decisions_http_${res.status}`);
  }
  const data = (await res.json()) as {
    answers?: Array<{ type: string; name?: string; choice?: string }>;
  };
  const actionChoice = data.answers?.find((a) => a.name === "action")?.choice;
  const stanceChoice = data.answers?.find((a) => a.name === "stance")?.choice as StanceName | undefined;

  const picked = candidates.find((c) => c.id === actionChoice) ?? candidates[0]!;
  const tactics = STANCE_PRESETS[stanceChoice && stanceChoice in STANCE_PRESETS ? stanceChoice : "balanced"];

  return {
    intent: picked.intent,
    tactics,
    pricing_bias_pct: 0,
  };
}

async function decideWithOpenAiChat(
  req: DecideRequest,
  candidates: CandidateOption[],
): Promise<Record<string, unknown>> {
  const allowedIds = candidates.map((c) => c.id);
  const systemPrompt = [
    "You route one autonomous Classic WoW character.",
    "Reply with a single JSON object and no markdown:",
    '{"choice":"<one of allowed_choices>","stance":"conservative|balanced|aggressive","pricing_bias_pct":0}',
    "pricing_bias_pct must be an integer from -25 to 25 (Auction House undercut/markup vs market).",
  ].join(" ");

  const userPrompt = JSON.stringify({
    state: summarizeState(req),
    allowed_choices: candidates.map((c) => ({ id: c.id, description: c.description })),
  });

  const headers: Record<string, string> = { "content-type": "application/json" };
  if (LLM_API_KEY) headers.authorization = `Bearer ${LLM_API_KEY}`;

  const body: Record<string, unknown> = {
    model: LLM_MODEL,
    temperature: 0.2,
    max_tokens: 120,
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: userPrompt },
    ],
  };

  // Request JSON object output when supported; local servers that ignore it still work via regex parse.
  if (LLM_BASE_URL.includes("api.openai.com") || LLM_BASE_URL.includes("openrouter.ai")) {
    body.response_format = { type: "json_object" };
  }

  const res = await fetch(`${LLM_BASE_URL}/chat/completions`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(LLM_TIMEOUT_MS),
  });

  if (!res.ok) {
    throw new Error(`openai_chat_http_${res.status}`);
  }

  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const rawText = data.choices?.[0]?.message?.content ?? "";
  const jsonMatch = rawText.match(/\{[\s\S]*\}/);
  let parsed: { choice?: string; stance?: string; pricing_bias_pct?: number } = {};
  if (jsonMatch) {
    try {
      parsed = JSON.parse(jsonMatch[0]) as typeof parsed;
    } catch {
      parsed = {};
    }
  }

  const pickedId = parsed.choice && allowedIds.includes(parsed.choice) ? parsed.choice : "continue";
  const picked = candidates.find((c) => c.id === pickedId) ?? candidates[0]!;
  const stanceKey: StanceName =
    parsed.stance === "conservative" || parsed.stance === "aggressive" ? parsed.stance : "balanced";

  return {
    intent: picked.intent,
    tactics: STANCE_PRESETS[stanceKey],
    pricing_bias_pct: clampBias(parsed.pricing_bias_pct),
  };
}

let totalCalls = 0;
let totalErrors = 0;
let totalOutcomes = 0;
let totalAuctionOutcomes = 0;
let latencySumMs = 0;

function checkAuth(req: Request): boolean {
  if (!ROUTER_TOKEN) return true;
  return req.headers.get("authorization") === `Bearer ${ROUTER_TOKEN}`;
}

const server = Bun.serve({
  hostname: BIND,
  port: PORT,
  async fetch(req) {
    const url = new URL(req.url);

    if (req.method === "GET" && url.pathname === "/health") {
      return Response.json({
        ok: true,
        backend: BACKEND,
        model: LLM_MODEL,
        base_url: BACKEND === "openai_decisions" ? "https://api.openai.com/v1/decisions" : LLM_BASE_URL,
        calls: totalCalls,
        errors: totalErrors,
        outcomes_received: totalOutcomes,
        auction_outcomes_received: totalAuctionOutcomes,
        avg_latency_ms: totalCalls > 0 ? Number((latencySumMs / totalCalls).toFixed(1)) : 0,
      });
    }

    if (!checkAuth(req)) {
      return Response.json({ error: "unauthorized" }, { status: 401 });
    }

    if (req.method === "POST" && url.pathname === "/v3/outcome") {
      totalOutcomes++;
      return Response.json({ ok: true, learned: false, note: "frozen_backend_noop" });
    }

    if (req.method === "POST" && url.pathname === "/v3/auction_outcome") {
      totalAuctionOutcomes++;
      return Response.json({ ok: true, learned: false, note: "frozen_backend_noop" });
    }

    if (req.method === "POST" && url.pathname === "/v3/decide") {
      const t0 = performance.now();
      totalCalls++;
      try {
        const body = (await req.json()) as DecideRequest;
        const candidates = buildCandidates(body);
        const result =
          BACKEND === "openai_decisions"
            ? await decideWithOpenAiDecisions(body, candidates)
            : await decideWithOpenAiChat(body, candidates);
        latencySumMs += performance.now() - t0;
        return Response.json(result);
      } catch (err) {
        totalErrors++;
        latencySumMs += performance.now() - t0;
        const msg = err instanceof Error ? err.message : String(err);
        console.warn(`[llm-router] fallback (${msg})`);
        return Response.json({
          intent: { kind: "continue", reason: "router_error_fallback" },
        });
      }
    }

    return Response.json({ error: "not_found" }, { status: 404 });
  },
});

console.log(
  `[llm-router] listening on http://${server.hostname}:${server.port} ` +
    `(backend=${BACKEND}, model=${LLM_MODEL}, timeout=${LLM_TIMEOUT_MS}ms)`,
);
