# AI MMO RTS — Production Implementation Plan

**Branch:** `codex/rts-production-ready`
**Specification:** [`spec.md`](./spec.md)
**Research:** [`research.md`](./research.md)
**Contracts:** [`data-model.md`](./data-model.md), [`contracts/http-api.md`](./contracts/http-api.md), [`contracts/addon-protocol.md`](./contracts/addon-protocol.md), [`contracts/rts-ai-plan.schema.json`](./contracts/rts-ai-plan.schema.json)

## Technical context

The deployed stack is AzerothCore Playerbot fork + mod-playerbots + mod-ale/Eluna, a Bun/TypeScript sidecar, and MySQL. The current RTS splits state between SQL, sidecar routes, Lua memory, and native world objects while making synchronous HTTP calls from world-tick paths. No project constitution or feature template exists; this plan therefore uses the repository's established `docs/superpowers/specs` convention and the verified production gates in the specification.

## Architecture target

```text
WoW client + AIRTSHud
          | versioned commands and deltas
          v
authoritative deterministic RTS runtime
          | async/batched events and commands
          v
sidecar domain service + MySQL event/snapshot state
          | bounded, infrequent strategy plans
          v
CommanderPolicy: human | rule bot | soul agent (GPT-5.6 Luna medium)
```

## Phase 0 — Lock baseline and model configuration

- Update current model defaults to `gpt-5.6-luna` and explicitly pass medium reasoning through the centralized LLM client.
- Validate plain and strict structured completions, typecheck, and existing tests.
- Capture an end-to-end failing-test baseline for every P0 defect: attack, shrine schema, timers, cleanup scope, restart, isolation, and blocking transport.
- Record current demo-host schema/revision and preserve rollback artifacts.

**Exit:** model configuration is live and observable; failing RTS acceptance tests demonstrate the prototype gaps without changing gameplay semantics.

## Phase 1 — Deterministic playable core (P0)

- Extract route SQL into a transactional RTS domain service with a deterministic clock and seeded RNG.
- Implement the v2 command envelope, idempotency ledger, optimistic versioning, and authoritative validation.
- Fix target selection and make one runtime own combat health/death/victory.
- Enforce build/train timers, resource depletion/deposit, lumber income, food reservations/capacity, primary-town-hall victory, and match timeout.
- Replace the drifting building enum with a versioned blueprint catalog; cover `shrine` and every advertised unit/building.
- Introduce `CommanderPolicy` and a deterministic rule bot capable of completing solo matches without free resources.

**Exit:** headless solo and PvP simulations finish deterministically; invariant and concurrency suites pass.

## Phase 2 — Runtime, lifecycle, and recovery (P0)

- Build a native `mod-rts` authoritative runtime, or first implement the same contract behind a bounded asynchronous bridge. Remove synchronous curl from every world-tick path.
- Add arena leases/isolation, match epochs, per-match entity registry, persisted player origin, tagged spawns, and scoped idempotent cleanup.
- Implement persisted provisioning, challenge expiry, disconnect/reconnect policy, terminal flow, origin restoration, and admin abort.
- Implement snapshots, heartbeat, startup reconciliation, duplicate-safe spawn/queue claims, and crash recovery at every lifecycle transition.
- Add authenticated runtime identity, route limits, schema readiness, metrics, structured logs, and operator commands.

**Exit:** restart/chaos and ten-match isolation tests converge cleanly; world-tick and command-latency budgets pass.

## Phase 3 — Production HUD (P1)

- Add the versioned AIRTSHud addon and protocol fixtures to the repository.
- Implement selection, groups, movement/attack/build/train/upgrade/cancel, health/resources/queues/objectives, alerts, reconnect, and end-state flow.
- Keep a complete keyboard/chat fallback and suppress poll-driven chat spam.
- Test protocol replay and UI state across the five target resolutions, UI scales, keyboard focus, duplicate/reordered traffic, reconnect, and protocol mismatch.

**Exit:** a new tester can install the addon and finish solo and 1v1 matches without database or console intervention.

## Phase 4 — Soul agent commanders (P1)

- Compile persona, goal, difficulty, and sanitized match context into strict `RTSStrategyPlanV1` using GPT-5.6 Luna with medium reasoning.
- Run model planning only at match start and bounded phase triggers; cache and persist plans with prompt/schema/model metadata.
- Convert plans to the same legal intents used by humans/rule bots. The deterministic controller handles tactical cadence and fallback.
- Add eval fixtures for strategy diversity, legality, persona consistency, latency, and cost. Run AI-vs-AI balance and degradation tests.

**Exit:** model outages and invalid plans are invisible to simulation reliability; soul commanders are measurably varied but never privileged.

## Phase 5 — Release candidate and launch hardening (P1/P2)

- Complete solo/PvP matrix, abuse/fuzz, fresh/upgrade migration, load, one-hour, and 24-hour soak gates.
- Add dashboards and alerts for match state, tick/command/model latency, errors, reconciliation, cleanup, and orphan growth.
- Tune balance from recorded deterministic replays/events; replace placeholder catapult visuals and polish arena/readability.
- Document deploy, compatibility matrix, feature flags, drain/abort, rollback, incident response, and support triage.
- Perform and record a real demo-host in-game release checklist.

**Exit:** every release gate in `spec.md` has evidence, rollback is rehearsed, and the RTS can be enabled independently of the rest of the MMO.

## Critical sequencing

The model-backed commander is deliberately Phase 4. The immediate production path is: make the rules correct and testable, remove world-thread network blocking, make matches recoverable and isolated, then give humans a dependable HUD. The soul agent plugs into that bounded command surface; it does not compensate for missing game mechanics.

## Risks and mitigations

- **Native module scope:** preserve the v2 contracts so an async bridge can ship incrementally before all logic moves into C++.
- **State migration:** dual-write and checksum snapshots before switching readers; retain auditable terminal rows.
- **Addon constraints:** design for 3.3.5a payload and UI limits from the first fixture, not after desktop UI implementation.
- **Model regression:** maintain route-level evals and separate model env variables even while both default to Luna.
- **Balance churn:** use deterministic seeds and event logs so balance changes are replayable and comparable.
