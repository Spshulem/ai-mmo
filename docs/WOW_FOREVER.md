# WoW Forever + PlayerbotV2 Soul Fork Guide

This branch (`feat/wow-forever`) adapts AI MMO's Core AI Soul + Living Population system to **WoW Forever** (`advocaite/TrinityCore` `forever` branch for Classic 1.60.x + `Karrz1/Karrz-playerbots-wow-forever` `PlayerbotV2` `v0.1.28.2`) while keeping the canonical AzerothCore 3.3.5a (`acore`) workflow 100% intact when `AI_MMO_CORE_DIALECT` is unset.

## Architecture Overview

| Subsystem | AzerothCore (`acore` default) | WoW Forever (`AI_MMO_CORE_DIALECT=forever`) |
| --- | --- | --- |
| Core & Client Era | AzerothCore 3.3.5a (WotLK 12340) | TrinityCore `forever` (Classic 1.60.x) |
| Bot Engine | `mod-playerbots` (`acore_playerbots.playerbots_db_store`) | `PlayerbotV2` (`characters.playerbot_v2_character` + `playerbot_v2_personality` + shared `playerbot`) |
| In-Engine Bridge | `mod-ale` Lua (`lua/scripts/*.lua`) | Native C++20 `AiSoulBridge` (`runtime/forever/modules/AiSoulBridge/`) |
| Canned Bot Chatter Suppression | Lua chat event return `false` | `Verbosity::Silent` (`0`) + `BotChatReactor::SetExternalChatSuppressFn` (`0001-playerbot-v2-soul-hooks.patch`) |
| Group Execution | `mod-playerbots` whisper commands (`invite`, `lfg 5`, `follow`, `leave`) | Direct `Playerbot::API` + `Playerbot::V2::LfgFillNow` + `set_role_override` (`invite`, `accept`, `lfg_fill`, `follow`, `leave`, `setrole`) |
| Default Local Ports | DB `3307`, Sidecar `8787`, Auth `3725`, World `8086` | DB `3308`, Sidecar `8788`, BNet `1119`/`8089`, World `8087` |

### Threading & Reentrancy Guarantees (`AiSoulBridge`)

1. **Zero map-thread blocking:** `PlayerScript` hooks (`OnPlayerChat`, `OnPlayerKillCreature`, `OnPlayerKilledByCreature`, `OnPlayerLevelChanged`, `OnPlayerQuestStatusChange`, `OnPlayerLogin`, `OnPlayerLogout`) copy only scalar values and strings into a bounded mutex-guarded job queue (`AiSoulBridge.MaxQueue`, default `64`) for a dedicated Boost.Beast HTTP worker thread.
2. **World-thread-only mutations:** Completed HTTP responses are drained exclusively inside `WorldScript::OnBeforeMapsUpdate` when map worker threads are quiescent, where `ObjectAccessor::FindConnectedPlayer`, `Playerbot::API`, `Group`, and `ChannelMgr` calls are safe.
3. **Non-reentrant whisper delivery:** `DeliverWhisperNonReentrant` sends `WorldPackets::Chat::Chat` via `target->SendDirectMessage(...)` without re-triggering `sScriptMgr->OnPlayerChat`.
4. **Verified public channel delivery:** `DeliverPublicChannelLine` ensures the bot has joined local channels (`UpdateLocalChannels` / `LookingForGroup` `JoinChannel`) before calling `Channel::Say`, and posts `/playerbot/chat-delivery` only after `Channel::Say` succeeds.

---

## Step-by-Step Setup

### 1. Stage the External WoW Forever Source Tree

Keep the multi-GB C++ source tree and extracted client data on an external drive (or ignored `forever-runtime/`) via `FOREVER_RUNTIME_DIR`:

```bash
export FOREVER_RUNTIME_DIR=/path/to/external-drive/ai-mmo-forever-runtime

# Download and verify v0.1.28.2 source archive (skip if already extracted):
./scripts/setup-forever-runtime.sh --download

# Apply 0001-playerbot-v2-soul-hooks.patch and stage AiSoulBridge + Docker files:
./scripts/setup-forever-runtime.sh --apply

# Verify staged files, INI headers, patch state, and Compose config:
./scripts/setup-forever-runtime.sh --check
```

### 2. Client Data & TLS Certificates Prerequisite

Before starting `forever-worldserver` and `forever-bnetserver`:

- Extract `dbc`, `gt`, `maps`, and `vmaps` from a compatible Classic 1.60.x client into `FOREVER_DATA_DIR` (see `jibay442/forever_docker` extractor workflow).
- Place BNet TLS certificates (`forever.cert.pem` and `forever.key.pem`) in `FOREVER_CERTS_DIR`.

### 3. Bring Up MySQL + Sidecar + Forever Servers

Configure `.env` (including `MYSQL_PASSWORD`, `SIDECAR_INTERNAL_TOKEN`, `OPENAI_API_KEY`, and `FOREVER_*` paths), then build and launch the isolated Forever stack:

```bash
docker compose \
  --project-directory runtime/forever \
  --env-file .env \
  -f runtime/forever/docker-compose.forever.yml \
  up -d --build
```

Apply the AI MMO schema and migrations against the Forever MySQL instance (`MYSQL_PORT=3308`):

```bash
MYSQL_PORT=3308 ./scripts/apply-ai-mmo-sql.sh
MYSQL_PORT=3308 ./scripts/apply-ai-mmo-migrations.sh
```

### 4. Seed Living Population & Bind Forever Bots to Souls

Once `PlayerbotV2` has spawned its bot roster in `characters.playerbot_v2_character`:

```bash
cd sidecar

# Generate Classic-era synthetic profiles in ai_mmo:
AI_MMO_CORE_DIALECT=forever MYSQL_PORT=3308 bun run population:scale -- --count 200 --apply

# Preview deterministic bot -> soul bindings (zero LLM calls):
AI_MMO_CORE_DIALECT=forever MYSQL_PORT=3308 bun run population:bind-forever

# Persist soul_playerbot mappings + silent V2 personalities (verbosity=0):
AI_MMO_CORE_DIALECT=forever MYSQL_PORT=3308 bun run population:bind-forever -- --apply --limit 50
```

---

## Parallel Worktree Workflow

Because `AI_MMO_CORE_DIALECT` defaults to `"acore"`, improvements made on the primary AzerothCore workspace (`main` / `codex/*`) can be rebased or cherry-picked into `feat/wow-forever` cleanly, and shared sidecar improvements can be cherry-picked back without affecting AzerothCore deployments.
