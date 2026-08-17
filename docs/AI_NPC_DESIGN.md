# AI-NPC Design

Goal: NPCs that talk, react, and (eventually) dungeon-master in real time, driven by an LLM, without freezing the worldserver tick.

## Architecture

```
       ┌─────────────────┐   gossip/chat hook    ┌──────────────────┐
       │   worldserver   │ ──────────────────▶   │   Eluna script   │
       │  (AzerothCore)  │                       │ (lua/scripts/*)  │
       └─────────────────┘                       └────────┬─────────┘
                  ▲                                       │ HTTP POST
                  │ NPC says text                         ▼
                  │                              ┌──────────────────┐
                  │                              │   sidecar (Bun)  │
                  └──────────────────────────────│   POST /npc/say  │
                                                 │   POST /npc/dm   │
                                                 └────────┬─────────┘
                                                          │
                                                          ▼
                                                    OpenAI GPT-5
```

### Why a sidecar (not a direct C++ call)

- Worldserver runs on a single tick loop. Blocking on a 1–3s LLM call freezes the world.
- Eluna's HTTP support is limited; pushing the integration into a sidecar lets us use real async, retries, caching, and structured outputs without touching C++.
- The sidecar can be restarted independently of the server.

### Why Eluna first (not a custom C++ module)

- Hot-reloadable Lua scripts → 5-second iteration loop on NPC behavior.
- Once a pattern is proven, hot paths can be ported to a native C++ module under `modules/` for performance.

## Sidecar contract (v0)

`POST /npc/say`

```json
{
  "npc_id": 12345,
  "npc_name": "Innkeeper Allison",
  "npc_persona": "warm, gossipy, knows everyone in Stormwind",
  "player_name": "Throgg",
  "player_message": "Heard any news lately?",
  "context": {
    "zone": "Stormwind City",
    "time_of_day": "evening",
    "recent_events": ["Lich King raid completed by server-first guild last night"]
  }
}
```

Response:

```json
{
  "say": "Aye, Throgg, sit yourself down — did you hear? <Vanguard> killed the Lich King last night. Whole keep's been buzzin'.",
  "emote": 1,
  "tokens_in": 120,
  "tokens_out": 38,
  "model": "gpt-5.6-luna"
}
```

`POST /npc/dm` — for encounter direction (boss taunt, dynamic phase callouts). Returns structured JSON with optional gameplay effects (spawn add, change phase, etc.) that Eluna validates against an allowlist.

## Model choice

- **Default: `gpt-5.6-luna` at medium reasoning** — efficient enough for the
  high-volume game workload while retaining bounded planning capability.
- The sidecar keeps model and reasoning settings explicit in environment
  configuration so production evals can split high-quality planning from
  latency-sensitive chatter later without changing route contracts.

## Rate limiting & abuse

- Per-player cooldown (e.g. 1 LLM call per NPC per 10 sec) enforced in Eluna.
- Sidecar adds a hard global QPS cap.
- Cache responses by `(npc_id, hash(player_message))` for 60s — players spamming the same line shouldn't burn tokens.

## Structured-output use cases (later)

- NPC returns `quest_offer: { id, objective, reward }` and Eluna inserts it into the quest table.
- Boss returns `phase_transition: 2, spawn_adds: ["abomination", "abomination"]` and the encounter script executes it (allowlist-validated).
- DM returns world-event proposals approved by an admin queue.

## Open questions

- Voice (TTS) for NPC speech bubbles? Out of scope for v0; would need a client-side patch to play synthesized audio.
- Long-term NPC memory (vector store keyed on `npc_id × player_guid`)? Yes, but post-MVP.
- Multiplayer fairness — should two players talking to the same NPC see consistent responses? Probably yes; cache by `npc_id`, vary by `player_message`.
