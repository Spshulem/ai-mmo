# Models & Decision Routers

AI MMO separates **execution** from **decision-making**:

- **The game server (C++ `TrinityCore` / WoW Forever + `PlayerbotV2`)** owns movement, `mmaps`/`vmaps` pathfinding, combat legality, quest rules, and Auction House enforcement. Characters never teleport, clip through fences, or violate server rules regardless of which model you connect.
- **The decision layer** decides *what* each character does next, how aggressively they pull and use defensives, how they price Auction House listings, and (optionally) what they say in public chat and whispers.

You can plug in our hosted self-learning model, OpenAI's Decisions API, any OpenAI-compatible cloud or local LLM (Ollama, vLLM, LM Studio, OpenRouter), or run completely offline with zero external model calls.

---

## Side-by-Side Comparison

| Option | Learns Over Time? | Typical Latency | Practical Concurrent Bots | Cost | Offline? |
| --- | --- | --- | --- | --- | --- |
| **1. Hosted Self-Learning Model** *(Recommended)* | **Yes** — updates live from deaths, kills, dungeons, and AH trades | `< 2 ms` server CPU | **1,000+** | Hosted API (`10,000` free credits on signup) | No |
| **2. OpenAI Decisions API** (`gpt-6-luna`) | No (frozen weights) | `150–400 ms` | `10–100` | Per-call OpenAI API | No |
| **3. Local LLM** (Ollama / vLLM / LM Studio) | No (frozen weights) | `500–3,000 ms` | `10–50` (single GPU) | `$0` (your GPU/RAM) | **Yes** |
| **4. Built-In Local Drive Engine** (No external model) | No (fixed heuristics) | `< 0.1 ms` CPU | **1,000+** | `$0` | **Yes** |

---

## Option 1: Hosted Self-Learning Model (Recommended)

Originally built as a lightweight continual-learning decision model for work workflows, and used here in our [23-hour, 1,371-bot Classic WoW soak](../BENCHMARKS.md) as a real-world multi-agent stress test. It is available **only as a hosted API** (weights are not distributed locally).

### What you get

- **Live online adaptation:** Every resolved combat encounter, flee-save, dungeon/raid launch, and Auction House sale or expiry feeds back into the model. Characters adjust tactical risk tolerance, defensive timing, and AH pricing bias from experience instead of resetting every session.
- **Scale without a local GPU:** Runs on CPU server-side at sub-2 ms latency, keeping up with 1,000+ simultaneous characters on a standard box.
- **Free credits on signup:** New accounts include **`10,000` free credits** at **[docs.openagi.sh](https://docs.openagi.sh) · [White Paper & Benchmarks](https://docs.openagi.sh/paper)** to test a full world before paying anything.

### Tradeoffs

- Requires outbound internet access from the sidecar container to the hosted API.
- Proprietary model; hosted API only (for a 100% air-gapped server, use Option 3 or Option 4).

### Setup

Sign up and grab your API key (`10,000` free credits included) at **[docs.openagi.sh](https://docs.openagi.sh)**, then add these lines to `.env`:

```dotenv
AI_MMO_LIVING_WORLD_V3=1
AI_MMO_V3_EXECUTIVE_URL=https://api.openagi.sh/wow
AI_MMO_V3_EXECUTIVE_TOKEN=<your-api-key>
AI_MMO_V3_EXECUTIVE_TIMEOUT_MS=450
```

Restart the sidecar:

```bash
docker compose \
  --project-directory runtime/forever \
  --env-file .env \
  -f runtime/forever/docker-compose.forever.yml \
  up -d ai-mmo-forever-sidecar
```

---

## Option 2: OpenAI Decisions API (`gpt-6-luna`)

OpenAI's `/v1/decisions` endpoint scores bounded choices in a single forward pass, making it faster and cheaper than full chat completions for structured routing.

### Warnings before choosing this option

- **No multi-day learning:** Weights stay frozen. A character does not learn from yesterday's wipes or expired auctions.
- **Cost and latency scale with bot count:** At `150–400 ms` per decision, running 1,000 bots continuously will rack up API spend and hit rate limits. Keep concurrent bots around **10–100** and set a strict `AI_MMO_DAILY_MODEL_BUDGET_USD` cap.

### Setup A — Built-in Soul Judgment (already integrated in the sidecar)

```dotenv
OPENAI_API_KEY=sk-...
SOUL_JUDGMENT_PROVIDER=openai_decisions
AI_MMO_DAILY_MODEL_BUDGET_USD=2.00
```

### Setup B — Living World v3 Gameplay Routing (via starter router)

Start the included router on your host with [Bun](https://bun.sh):

```bash
ROUTER_BACKEND=openai_decisions \
OPENAI_API_KEY=sk-... \
LLM_MODEL=gpt-6-luna \
bun run examples/routers/llm-router.ts
```

Point `.env` at the host router and raise the HTTP timeout above the default 450 ms:

```dotenv
AI_MMO_LIVING_WORLD_V3=1
AI_MMO_V3_EXECUTIVE_URL=http://host.docker.internal:7799
AI_MMO_V3_EXECUTIVE_TIMEOUT_MS=2500
```

---

## Option 3: Local Models (Ollama, vLLM, LM Studio) — 100% Offline

You can run public chat, whispers, and/or gameplay routing against any OpenAI-compatible local server with `$0` API spend.

### Warnings before choosing this option

- **Single-GPU bottleneck:** A 7B–14B local model typically takes `500–3,000 ms` per structured decision. Above **20–50 concurrent characters**, requests queue up and time out. The sidecar fails open to the local drive engine on timeout so the server stays up, but most ticks will fall back if you spawn hundreds of characters against one GPU.
- **No online learning:** Local LLM weights stay frozen across sessions.
- **Small-model JSON errors:** Quantized models under 7B frequently emit broken JSON; `examples/routers/llm-router.ts` validates every response strictly and falls back safely.
- **Recommended hybrid:** Use a local 7B–8B model for **chat and whispers only**, and leave high-frequency gameplay routing on either the hosted self-learning model (Option 1) or the built-in local drive engine (Option 4).

### Setup A — Local Model for Chat & Whispers (Ollama example)

1. Pull a model and start Ollama:
   ```bash
   ollama pull qwen2.5:7b
   ollama serve
   ```
2. Add to `.env`:
   ```dotenv
   OPENAI_BASE_URL=http://host.docker.internal:11434/v1
   OPENAI_API_KEY=ollama
   OPENAI_MODEL_CHATTER=qwen2.5:7b
   OPENAI_MODEL_DM=qwen2.5:7b
   # Optional if using local embeddings:
   # OPENAI_EMBEDDING_MODEL=nomic-embed-text
   ```
   *(For LM Studio use `http://host.docker.internal:1234/v1`; for vLLM use `http://host.docker.internal:8000/v1`; for OpenRouter use `https://openrouter.ai/api/v1` with your OpenRouter key.)*

### Setup B — Local Model (or Any Cloud Chat LLM) for Living World v3 Routing

1. Start the starter router against Ollama (or OpenAI / vLLM / LM Studio / OpenRouter):
   ```bash
   ROUTER_BACKEND=openai_chat \
   LLM_BASE_URL=http://127.0.0.1:11434/v1 \
   LLM_MODEL=qwen2.5:7b \
   LLM_TIMEOUT_MS=4000 \
   bun run examples/routers/llm-router.ts
   ```
2. Point `.env` at it:
   ```dotenv
   AI_MMO_LIVING_WORLD_V3=1
   AI_MMO_V3_EXECUTIVE_URL=http://host.docker.internal:7799
   AI_MMO_V3_EXECUTIVE_TIMEOUT_MS=4500
   ```
3. Verify health:
   ```bash
   curl http://127.0.0.1:7799/health
   ```

---

## Option 4: Built-In Local Drive Engine (Zero External Model — 100% Offline, `$0`)

Leave `AI_MMO_V3_EXECUTIVE_URL` empty and keep `AI_MMO_PLAYERBOT_PUBLIC_CHAT=0`:

```dotenv
AI_MMO_LIVING_WORLD_V3=1
AI_MMO_V3_EXECUTIVE_URL=
AI_MMO_PLAYERBOT_PUBLIC_CHAT=0
```

### What you get

- Full autonomous C++ world: questing, gathering, guilds, 5-man Classic dungeons, 20-player raids, 15v15 Battlegrounds, M2 obstacle pathing (`0027`), and a 100% player-driven Auction House (`AHBot` disabled).
- Zero external dependencies, zero GPU requirement, `< 0.1 ms` per routing tick, scales to 1,000+ characters.

### Tradeoffs

- Uses fixed drive heuristics rather than learned parameters. Characters still experience real, unscripted combat and economy outcomes, but they do not adapt tactics or Auction House pricing bias over time.

---

## Building Your Own Router (HTTP Contract)

Any HTTP server (Python, Go, Rust, TypeScript) can drive Living World v3 by exposing three JSON endpoints and setting `AI_MMO_V3_EXECUTIVE_URL`:

| Endpoint | Direction | Purpose |
| --- | --- | --- |
| `POST /v3/decide` | Sidecar -> Router | Receives `{ soul_id, body, drives, arc, market_hints }`. Returns `{ intent, tactics?, pricing_bias_pct?, pricing_arm? }`. |
| `POST /v3/outcome` | Sidecar -> Router | Receives resolved combat/XP/death/flee-save deltas for online learners. |
| `POST /v3/auction_outcome` | Sidecar -> Router | Receives resolved AH sale/expiry events (`net_copper`, `bias_pct_at_post`, `time_to_clear_sec`, `buyer_is_ahbot`). |

Supported `intent.kind` values are defined in [`sidecar/src/living-world-v3/types.ts`](../sidecar/src/living-world-v3/types.ts): `continue`, `set_posture`, `pvp_queue`, `instance_launch`, and `market_bias`. If your router returns an error or exceeds `AI_MMO_V3_EXECUTIVE_TIMEOUT_MS`, the sidecar falls back to the built-in local drive engine on that tick so characters never freeze.

### Classic WoW model selection

Leave `AI_MMO_V3_EXECUTIVE_MODEL` blank for the existing executive. To roll
back, clear it or set it to `wow-classic-v3.5` and recreate the sidecar with
the updated environment. With a URL configured this restores the unmodified
`POST /v3/decide` request. The service controls its default checkpoint.
`http_executive` confirms an HTTP decision only.

For isolated rank testing only, set `AI_MMO_V3_EXECUTIVE_MODEL=v5.6` and
inject an approved dedicated `AI_MMO_V56_TOKEN` via the secret manager.
Keep the original executive URL and token configured for rollback. Never
put a key in a tracked file. Missing credentials or unknown selections use
local drives. Clear the selector and remove the dedicated key on rollback.

The rank adapter uses only https://api.openagi.sh and a fresh random stream
per router lifetime. It posts to `/v1/streams` on first actionable use, reuses
the validated ID without reset and posts to `/v1/decide` with a new decision ID
per tick. It pins `v5.6-prior-omni` and `v56_ultra_12M` in rank mode. The
service picks the paired checkpoint; its reported name must stay the same on
every decision. The adapter ranks continuing against the drive engine's
eligible proposal and rechecks the payload locally. Only numeric features and
candidate IDs go to the ranker alongside the correlation IDs. There are no
outcome uploads, remote tactics or pricing overrides in this mode.

**v5.6 does not steer characters yet.** With default service settings a new
stream is cold until it has received outcomes, and the adapter sends none
because game events do not say which candidate was correct. When the service
reports a cold stream, or its pairing changes, the adapter logs
`Executive v5.6 inactive`, uses local drives until the sidecar restarts, and
makes no further paid decision calls. A stream that is cold from the start
costs none. Activating it needs an agreed outcome definition or warm-up gate.

An escalated, mismatched, invalid or timed-out response also uses local drives.
The executive timeout covers initialization and decision together. Offline
fixtures do not verify live availability, training, checkpoint names or v3.5
prior transfer. Keep disabled for rollout.
