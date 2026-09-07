# RTS Production Research and Decisions

## Verified baseline

- The unified Playerbot stack and soul system are separate from RTS control today.
- operator test host contains no recorded RTS matches, so the deployed RTS has not passed an end-to-end gameplay gate.
- Lua polls the sidecar synchronously and can issue additional HTTP requests per entity.
- The sidecar and database carry most intended state, while Lua also owns critical volatile registries and native world objects.
- Solo AI is a fixed free-wave rotation; no soul, Playerbot, or model controls it.

## Decisions

### 1. Authoritative deterministic runtime, durable control plane

The world-facing RTS runtime owns movement, collision-facing state, combat, cooldowns, spawns, and the fixed simulation tick. The sidecar/MySQL control plane owns lifecycle, leases, commands, event history, results, agent planning, and recovery snapshots. State mutations use one validated domain service rather than route-specific SQL sequences.

Why: Lua-native combat plus caller-supplied virtual damage creates two truths. Production requires one combat authority and a durable recovery trail.

### 2. LLM as strategic compiler

GPT-5.6 Luna with medium reasoning emits a small, strict `RTSStrategyPlan` at match start and rare phase transitions. A deterministic executor turns that plan into validated commands. The rule bot remains active as fallback and tactical controller.

Why: strategic variety benefits from a model; simulation correctness and latency do not. This mirrors the broader Playerbot design: model chooses bounded intent, deterministic systems execute mechanics.

Rejected: model calls per tick or per unit, arbitrary model-authored commands, and model-generated combat numbers.

### 3. Versioned idempotent commands

Every mutation carries `command_id`, `match_id`, `epoch`, `actor_id`, and `expected_version`. The server returns the committed version and the same result for a duplicate command ID.

Why: Lua retries, reconnects, and network failures are normal. Exactly-once effects must be approximated through transactional idempotency.

### 4. Reconciliation instead of memory-only recovery

Persist participant origin, arena lease, lifecycle state, entity identity, heartbeat, snapshots, and cleanup progress. On startup, compare durable state with tagged world entities and either resume or abort cleanly.

Why: in-memory tables cannot distinguish a recoverable match from orphaned objects after a reload.

### 5. Batched asynchronous bridge

The world tick never shells out to synchronous curl. It consumes queued commands and emits batched snapshots/events through an asynchronous native bridge or bounded worker queue. Backpressure drops/coalesces non-critical telemetry, not world ticks.

Why: an eight-second curl timeout on a world-thread path is an MMO-wide outage mechanism.

### 6. Versioned addon protocol

The tracked `AIRTSHud` addon uses a versioned, sequenced snapshot/delta protocol with explicit acknowledgements. Chat remains a complete fallback.

Why: the current code tells players to use a HUD that is not in the repository and uses ad hoc messages without compatibility guarantees.

### 7. Fixed launch envelope

Production v1 targets 10 isolated matches, 50 units and 20 buildings per side, three arenas, solo and 1v1, and a 20-minute timeout. This gives load, balance, and recovery testing concrete limits.

## Alternatives considered

- **Keep Lua authoritative:** fastest incremental path, but difficult to test and unsafe under blocking I/O. Suitable only as a temporary adapter.
- **Put the full simulation in the sidecar:** easy to test, but requires robust asynchronous projection into AzerothCore and risks visual/state drift.
- **Build a native `mod-rts`:** best world-thread and entity guarantees. Recommended production destination; a batched bridge is an acceptable intermediate seam if it obeys the same contracts.
- **Reuse Playerbot tactical AI directly:** useful for embodied open-world characters, but RTS units and economy need match-scoped deterministic semantics. Reuse the soul policy pattern, not the Playerbot runtime itself.

## External model decision

The app is updated to `gpt-5.6-luna` with explicit `medium` reasoning for both current conversational tiers. Chat Completions and strict structured output remain compatible with the installed SDK, so a Responses API migration is not required for this change. Before broad rollout, compare conversational quality and latency against the prior split (`gpt-5.4-mini` chatter / `gpt-5.4` DM); Luna is intentionally an efficiency-tier choice.
