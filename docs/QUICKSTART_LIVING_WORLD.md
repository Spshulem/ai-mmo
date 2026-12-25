# Quick Start — Living World v3 (WoW Forever)

This guide gets a local, 100% offline Classic WoW (1.60.x) server running with autonomous AI players ("AI Souls") that level, quest, form guilds, run 5-man dungeons and 20-player raids, queue Battlegrounds, and trade on a player-driven Auction House with no fake vendor bot (`AHBot` disabled).

## 1. Prerequisites

- **OS:** Linux or macOS (Docker Engine + Compose v2, or Docker Desktop)
- **Hardware sizing:**
  - **50–150 AI players:** 16 GB RAM, 4–8 CPU cores (runs on a modern laptop)
  - **300–500 AI players:** 32 GB RAM, 8–16 CPU cores
  - **1,000+ AI players:** 64+ GB RAM, 16–32 CPU cores
- **Disk:** ~40 GB free for C++ build artifacts, MySQL data, and extracted client maps/vmaps/mmaps
- **Client:** Your own legally obtained Classic 1.60.x client (this repo does not distribute or link game clients or assets)
- **Decision router (optional):** Works out of the box with deterministic fallback, or point `LIVING_WORLD_ROUTER_URL` at any local HTTP model/LLM endpoint (Ollama, vLLM, OpenAI-compatible server, or custom policy service).

## 2. Clone and Configure

```bash
git clone https://github.com/Spshulem/ai-mmo.git
cd ai-mmo
cp .env.example .env
chmod 600 .env
```

Generate unique secrets for `.env`:

```bash
openssl rand -hex 32   # use a fresh value for MYSQL_PASSWORD and SIDECAR_INTERNAL_TOKEN
```

Key `.env` variables:

```dotenv
AI_MMO_CORE_DIALECT=forever
AIMMO_BIND_IP=127.0.0.1
MYSQL_PASSWORD=<generated>
SIDECAR_INTERNAL_TOKEN=<generated>

# External runtime directory (keeps multi-GB build & client data out of Git)
FOREVER_RUNTIME_DIR=/path/to/ai-mmo-forever-runtime
FOREVER_DATA_DIR=/path/to/ai-mmo-forever-runtime/data
FOREVER_CERTS_DIR=/path/to/ai-mmo-forever-runtime/certs
FOREVER_OVERRIDES_DIR=/path/to/ai-mmo-forever-runtime/overrides

# Optional: plug in any HTTP decision/chat model
# OPENAI_API_KEY=...
# LIVING_WORLD_ROUTER_URL=http://127.0.0.1:7799
```

> Keep `AIMMO_BIND_IP=127.0.0.1` for local play, or set it to your private LAN / Tailscale IP. Never expose MySQL or the sidecar port to the public internet.

## 3. Stage the WoW Forever Source & Patches

```bash
export FOREVER_RUNTIME_DIR=/path/to/ai-mmo-forever-runtime

# Download pinned WoW Forever + PlayerbotV2 source archive
./scripts/setup-forever-runtime.sh --download

# Apply all Living World v3 patches (0001–0027) and stage AiSoulBridge
./scripts/setup-forever-runtime.sh --apply

# Verify staged tree, patches, and Compose config
./scripts/setup-forever-runtime.sh --check
```

## 4. Extract Client Data & TLS Certs

1. Extract `dbc`, `gt`, `maps`, `vmaps`, and `mmaps` from your Classic 1.60.x client into `$FOREVER_DATA_DIR`.
2. Place local BNet TLS certs (`forever.cert.pem` and `forever.key.pem`) in `$FOREVER_CERTS_DIR`.
3. Optional: tune population cap and Auction House rules in `$FOREVER_OVERRIDES_DIR/zz-living-world.conf`:
   ```ini
   Playerbot.MinBots = 100
   Playerbot.MaxBots = 150
   AuctionHouseBot.Seller.Enabled = 0
   mmap.enablePathFinding = 1
   vmap.enableLOS = 1
   vmap.enableHeight = 1
   ```

## 5. Build and Start

```bash
docker compose \
  --project-directory runtime/forever \
  --env-file .env \
  -f runtime/forever/docker-compose.forever.yml \
  up -d --build
```

Check health:

```bash
docker ps --filter "name=ai-mmo-forever"
docker logs -f ai-mmo-forever-worldserver
```

Once `worldserver` finishes loading maps and `mmaps` (~60–90 seconds), connect with your local WoW Forever client pointed at `AIMMO_BIND_IP`.

## Plugging In Your Own Model

The sidecar (`sidecar/src/adapter/controllers/living-world-v3.ts`) communicates with an external decision router over a plain JSON-over-HTTP contract:

- **`POST /decide`** — receives bounded bot state (level, zone, role, hp/mana, nearby group/combat/AH context) and returns a high-level intent (`quest`, `gather`, `dungeon`, `raid`, `bg`, `ah_errand`, tactical posture, or AH pricing bias).
- **`POST /outcome`** — receives resolved outcomes (XP gained, kills/deaths, auction sold/expired, dungeon/raid completion) so online or stateful models can adapt over time.
- **Deterministic safety:** All movement, combat legality, pathfinding (`mmaps`/`vmaps`), and game rules remain enforced by the C++ core. If your model times out or is offline, bots fall back cleanly without stalling.

## Pausing and Resuming

```bash
# Pause bots while keeping MySQL state intact
docker stop ai-mmo-forever-worldserver ai-mmo-forever-sidecar ai-mmo-forever-bnetserver

# Resume later (characters, guilds, quests, and AH listings persist)
docker compose \
  --project-directory runtime/forever \
  --env-file .env \
  -f runtime/forever/docker-compose.forever.yml \
  up -d
```
