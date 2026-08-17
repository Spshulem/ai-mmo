# ALE / Eluna Setup

[mod-eluna](https://github.com/azerothcore/mod-eluna) is the Lua scripting engine for AzerothCore. The current upstream version was renamed to **ALE** (AzerothCore Lua Engine) — same Lua API surface, but config and reload commands now use the `ALE.*` prefix and `.reload ALE` instead of the historical `Eluna.*` / `reload eluna`.

## Status

Already cloned into `azerothcore/modules/mod-eluna` by the bring-up step.

## How our scripts get into the container

`azerothcore/docker-compose.override.yml` bind-mounts `lua/scripts/` → `/azerothcore/env/dist/lua_scripts/` inside the worldserver container. ALE's default `ALE.ScriptPath = "lua_scripts"` resolves to that path, so no extra config needed.

When the worldserver image is next built (`./scripts/up.sh`), ALE gets compiled in as part of the standard module build process — no extra steps.

## Configure (after first boot)

On first run, AzerothCore generates `azerothcore/env/dist/etc/mod_ale.conf.dist`. Copy to `mod_ale.conf` and tweak:

```
ALE.Enabled = 1
ALE.AutoReload = 1
ALE.AutoReloadInterval = 1
ALE.ScriptPath = "lua_scripts"
```

`AutoReload = 1` means the worldserver picks up Lua changes within ~1 second — no `.reload ALE` needed during dev.

## Iteration loop

1. Edit `lua/scripts/npc_chat.lua` on your Mac
2. ALE picks it up automatically (or you type `.reload ALE` in the worldserver console via `./scripts/console.sh`)
3. Talk to a tagged NPC in-game — `/say hello there`
4. NPC responds via the sidecar

## What's in `lua/scripts/`

- **`00_bootstrap.lua`** — sets `AI_MMO.SIDECAR_URL`, JSON encode/decode helpers, blocking `sidecar_post` shim that uses `curl`.
- **`npc_chat.lua`** — registers `RegisterPlayerEvent(18, ...)` (player /say) and routes nearby chat to the sidecar for tagged NPCs.

The `00_` prefix matters: Eluna loads `*.lua` alphabetically, so we use the prefix to make `AI_MMO` globals available before scripts that depend on them.

## Caveat: `sidecar_post` blocks the tick

The `curl`-based shim is synchronous. Each NPC reply blocks the worldserver tick for 1–3 seconds. Fine for development with 1–3 players. Fix is to ship `mod-ai-bridge` (see `modules/mod-ai-bridge/README.md`) which exposes a non-blocking `Sidecar.post(url, body, callback)` to Lua via Boost.Asio.

## Networking note

The sidecar runs **on the Mac host**, not in the AzerothCore container. The Lua bootstrap points at `host.docker.internal:8787`, which is Docker Desktop's special hostname for "the host machine." If you decide to run the sidecar inside compose, change `AI_MMO.SIDECAR_URL` in `00_bootstrap.lua` to the service name (e.g. `http://ai-mmo-sidecar:8787`).
