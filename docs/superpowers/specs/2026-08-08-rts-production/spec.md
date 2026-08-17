# AI MMO RTS — Production v1 Specification

**Status:** Proposed
**Date:** 2026-08-08
**Outcome:** A recoverable, deterministic RTS game inside the unified Playerbots AI MMO, with human, rule-bot, and bounded LLM commander control.

## Product contract

Players can start a solo match or challenge another player, control an isolated army through a tracked WoW 3.3.5a addon, finish a match reliably, and return to their original location. A server-authoritative simulation owns legality, economy, combat, timing, and victory. GPT-5.6 Luna with medium reasoning may choose infrequent high-level strategy; it never owns movement, damage, resource accounting, or the world tick.

## Production-v1 envelope

- Modes: solo and direct 1v1 challenge across all three arenas.
- Capacity: 10 concurrent isolated matches, up to 50 units and 20 buildings per side.
- Duration: a hard 20-minute match timeout, with deterministic tie resolution.
- Control: mouse-driven HUD plus keyboard/chat fallback.
- Commanders: human, deterministic rule bot, and soul-agent commander behind one bounded interface.
- Recovery: reconnect, worldserver restart, sidecar restart, and aborted provisioning all reconcile without stranded players or objects.
- Compatibility: the canonical `ai-mmo` Playerbot-fork stack on demo-host.

## User stories

1. As a player, I can start a solo match, learn the controls, build an economy and army, attack, win or lose, and return safely.
2. As a player, I can challenge another online player, accept or decline, reconnect during the grace period, and finish without affecting other matches.
3. As a player, I receive clear acknowledgements, errors, queue state, health, resources, alerts, and a single victory/defeat result in the HUD.
4. As an AI opponent, I can play the same legal game through the same command contract, continue under a deterministic fallback, and never stall the server while waiting for a model.
5. As an operator, I can inspect, abort, reconcile, and clean up a match; diagnose model, simulation, and bridge latency; and roll back without losing the MMO.

## Functional requirements

### Deterministic game core

- One authoritative runtime validates ownership, match, state version, cost, capacity, range, cooldown, target type, and alive state before every mutation.
- Attack targeting works for units and buildings. Exactly one combat authority owns health, damage, death, and victory.
- Build and train completion times are enforced server-side. Queue reservations prevent overspending or exceeding food capacity.
- Resource nodes deplete; deposits use authoritative carried amounts; all declared income and capacity mechanics work.
- Commands are transactional and idempotent. A retried command cannot double-spend, double-spawn, double-deposit, or double-kill.
- Victory depends on the designated primary town hall, not any expansion. Timeout, surrender, disconnect, and administrative abort have explicit results.

### Lifecycle, isolation, and recovery

- Lifecycle is `pending -> provisioning -> active -> finishing -> completed`, with explicit `expired`, `aborted`, and `recovering` paths.
- Every arena has an exclusive lease or isolated phase/instance. Match objects are tagged and indexed by match ID and epoch.
- Participant origin and scale are persisted before teleport. Cleanup is scoped to one match, idempotent, and restores every participant.
- Startup reconciliation resumes a valid snapshot or atomically aborts, despawns tagged entities, restores players, and releases the arena.
- Challenge expiry and the 20-minute match timeout are persisted and enforced, not held only in Lua memory.

### Player experience

- `AIRTSHud` is versioned and checked into the repository with installation instructions.
- Protocol messages include protocol version, match ID, epoch, and monotonically increasing sequence.
- The HUD supports target selection, unit groups, build/train/upgrade queues, resources, health, acknowledgements, actionable errors, reconnect, and end state.
- The HUD remains usable at 1024x768, 1280x720, 1920x1080, 2560x1440, and 3440x1440; movable frames cannot be lost off-screen.
- Chat commands remain a complete fallback and do not produce recurring status spam.

### Agent commanders

- Human, rule-bot, and soul-agent commanders implement the same `CommanderPolicy` interface and produce only legal bounded intents.
- The deterministic rule bot is independently capable of completing matches.
- The soul agent receives a sanitized snapshot at match start and infrequent phase triggers. GPT-5.6 Luna (`gpt-5.6-luna`) with `medium` reasoning returns a strict strategy plan.
- Model timeout, refusal, invalid JSON, or unavailable service immediately falls back to the rule bot. No simulation tick waits for a model response.
- Model, prompt version, plan, validation result, latency, and token usage are recorded for evaluation.

### Security, operations, and observability

- Internal mutation routes are authenticated and rate-limited; callers cannot submit arbitrary damage, healing, deposits, owners, or quantities.
- Structured logs and metrics cover match state, command rejection, tick time, queue depth, bridge/model latency, reconciliation, cleanup, and orphan counts.
- Operators can list, inspect, abort, reconcile, and clean matches through documented commands.
- Database migrations are ordered, checksummed, fail-fast, and tested on both fresh and upgraded databases.

## Release acceptance gates

- Unit/domain tests prove resource, food, timer, ownership, range, cooldown, victory, and idempotency invariants.
- Concurrency tests prove no double spend, duplicate spawn, over-credit, or double kill.
- Mocked Lua/native-adapter tests cover parsing, seed failure, target resolution, cleanup isolation, reconnect, and every terminal state.
- Solo end-to-end tests finish on every arena and difficulty while exercising gather, deposit, build, train, upgrade, tower, shrine, catapult, attack, victory, defeat, and surrender.
- PvP tests cover challenge, accept, decline, expiry, offline player, reconnect, disconnect policy, and origin restoration.
- Ten simultaneous matches remain isolated. A one-hour load test and 24-hour soak show no orphan growth.
- Sidecar/DB latency or outage cannot block the world thread. RTS work is p99 <= 10 ms per world tick and command acknowledgement is p95 <= 250 ms excluding model planning.
- A restart/chaos test at each lifecycle state converges to a valid active match or a fully cleaned terminal state.
- The release checklist includes a real demo-host in-game match; database-only or HTTP-only smoke tests are insufficient.

## Explicit non-goals for v1

- Matchmaking, ratings, spectators, replays, fog of war, elaborate formations, and broad live-generated dialogue.
- Letting an LLM emit arbitrary coordinates, SQL, Lua, console commands, per-unit actions, or combat values.
- Replacing Playerbots' open-world body/soul architecture. RTS commanders are a separate policy surface that reuse identity and strategy concepts.

## Current-state verdict

The existing RTS is a useful vertical slice, not a production game. Human attack is unreachable, `shrine` conflicts with the SQL enum, build timers are bypassed, cleanup is global, restart recovery and isolation are absent, sidecar calls can block the world tick, and the solo opponent is a free fixed wave generator rather than an agent. There are no RTS tests or tracked HUD addon. These are release blockers, not polish items.
