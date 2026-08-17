# lua/

ALE / Eluna Lua scripts. Hot-reloadable in the worldserver console with `.reload ALE` (or automatically every ~1s with `ALE.AutoReload = 1`).

> Note: upstream `mod-eluna` was renamed to ALE. The Lua API (RegisterPlayerEvent, SendUnitSay, etc.) is preserved; only the config prefix and reload command changed.

For wiring instructions see [`../docs/ELUNA_SETUP.md`](../docs/ELUNA_SETUP.md).

## Layout

```
lua/scripts/
├── 00_bootstrap.lua    # AI_MMO globals, JSON helpers, sidecar HTTP shim
└── npc_chat.lua        # OnPlayerChat hook — routes /say to AI NPCs
```

Files are loaded alphabetically. The `00_` prefix on `bootstrap.lua` ensures it runs first, exposing the `AI_MMO` globals other scripts depend on.

## Iteration

Edit a script → it reloads automatically (with `AutoReload = 1`) or via `reload eluna` in the worldserver console (`./scripts/console.sh`).

## Sidecar HTTP shim

The bootstrap exposes `AI_MMO.sidecar_post(path, body_table) → response_string`
which shells out to `curl`. **This blocks the worldserver tick** for the
duration of the call (currently about 1–3s in `gpt-5.6-luna` medium-reasoning
smoke tests). Fine for dev; it must be replaced by `mod-ai-bridge` before a
production concurrency claim. See `modules/mod-ai-bridge/README.md`.

## Adding more AI NPCs

Edit `AI_MMO_NPCS` at the top of `npc_chat.lua`:

```lua
local AI_MMO_NPCS = {
    [6741] = {
        name = "Innkeeper Allison",
        persona = "warm, gossipy, knows everyone in Stormwind",
        zone = "Stormwind City",
    },
    [12345] = {
        name = "Some Other NPC",
        persona = "...",
        zone = "...",
    },
}
```

NPC entry IDs come from the `creature_template` table in the AzerothCore world DB. Use the worldserver console (`.npc info`) on a selected NPC to see its entry ID in-game.
