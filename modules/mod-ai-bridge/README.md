# mod-ai-bridge (planned, not built)

A native AzerothCore module that exposes a non-blocking HTTP client to Lua so Eluna scripts can call the sidecar without freezing the worldserver tick.

**Status:** designed, not implemented. v0 of the AI-NPC system uses a `curl` shellout from Lua — works but blocks the tick for 1–3s per call. We promote to this module when the blocking shim becomes a problem.

## What it does

Registers a Lua-callable global table:

```lua
Sidecar.post(path, body_table, function(ok, response_table)
    if not ok then return end
    creature:SendUnitSay(response_table.say, 0)
end)
```

The C++ side runs the HTTP request on a background thread (or via Boost.Asio's async APIs which AzerothCore already pulls in), then schedules the Lua callback on the worldserver tick the next time the tick runs. The script never blocks.

## Why we're deferring

1. The blocking `curl` shim is good enough for 1–3 player dev testing.
2. Writing a clean async HTTP module that integrates with AzerothCore's threading model and Eluna's Lua state lifecycle is a real chunk of work — boost::beast or libcurl-multi, plus Lua callback management.
3. We want to validate the *product* (NPC dialog quality, structured DM logic) before investing in core perf.

## Skeleton (when we build it)

```
modules/mod-ai-bridge/
├── CMakeLists.txt
├── README.md (this file)
├── conf/
│   └── mod_ai_bridge.conf.dist     # Sidecar URL, timeouts, max in-flight
├── include/
│   └── AIBridge.h
└── src/
    ├── AIBridgeLoader.cpp           # AddAIBridgeScripts() — module entrypoint
    ├── AIBridge.cpp                 # IO thread, request queue, completion drain
    └── AIBridgeLua.cpp              # Lua bindings registered against Eluna's lua_State
```

Key design decisions when we build:

- **Single dedicated IO thread**, not a thread per request.
- **Bounded request queue** (default 32 in-flight). Excess requests reject synchronously so Lua scripts have a path to back off.
- **Callback marshaling.** HTTP response lands on the IO thread, but Lua callbacks must run on the worldserver thread that owns the Lua state. Use AzerothCore's `WorldServer::Update`-aligned task queue for that handoff.
- **Lua state lifecycle.** If Eluna reloads scripts mid-flight, the callback's Lua reference is invalid. Track callbacks by Eluna's reload generation; drop stale ones.
- **Timeout default 8s.** Above the measured simple-call latency for
  `gpt-5.6-luna` at medium reasoning; below human "this NPC is broken"
  perception threshold. Production validation must measure tail latency, not
  rely on this development default.

## What goes in `conf/mod_ai_bridge.conf.dist`

```
AIBridge.Enabled = 1
AIBridge.SidecarUrl = "http://host.docker.internal:8787"
AIBridge.MaxInFlight = 32
AIBridge.TimeoutMs = 8000
```

## Path from v0 to v1

1. v0 (now): Eluna scripts call `AI_MMO.sidecar_post(path, body)` (blocking curl shim in `lua/scripts/00_bootstrap.lua`).
2. Build this module. Wire `Sidecar.post(...)` into the Eluna Lua state.
3. Migrate scripts to call `Sidecar.post` and pass callbacks instead of doing inline string handling.
4. Delete the curl shim once nothing references it.
