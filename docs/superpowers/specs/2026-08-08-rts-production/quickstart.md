# RTS Production Verification Quickstart

This document defines the target developer and release workflow. Commands marked **target** are acceptance infrastructure to add during implementation; they are not claimed to exist today.

## Local checks

```bash
cd sidecar
bun install --frozen-lockfile
bun run typecheck
bun test
bun run test:rts:integration       # target
bun run test:rts:concurrency       # target
bun run test:rts:recovery          # target
```

Validate the addon protocol fixtures and Lua/native adapter without a live server:

```bash
bun run test:rts:addon             # target
bun run test:rts:adapter           # target
```

## operator test host release candidate

1. Apply migrations to a clone and prove both fresh install and current-schema upgrade.
2. Build and boot the unified Playerbot-fork stack.
3. Confirm sidecar readiness includes MySQL, schema revision, runtime lease, and command queue—not HTTP alone.
4. Install the matching AIRTSHud version in the test client.
5. Run `.rts solo 1 normal`; complete a match using gather, build, train, upgrade, attack, and surrender/victory paths.
6. Complete one 1v1 challenge and one reconnect/restart recovery scenario.
7. Run ten isolated AI-vs-AI matches, then the one-hour load gate. Schedule the 24-hour soak before promotion.
8. Query the orphan/entity/reconciliation dashboards and require zero unresolved cleanup.

## Model validation

The active default is `gpt-5.6-luna` with `OPENAI_REASONING_EFFORT=medium`. Validate both conversational routes and strict `RTSStrategyPlanV1` parsing. Simulate timeout, refusal, invalid output, and rate limiting; every case must fall back to the rule bot without delaying a simulation tick.

## Rollback

- Disable `SoulAgentCommander` through its feature flag; `RuleBotCommander` remains playable.
- Stop new match allocation, allow or abort active matches, and run reconciliation.
- Roll back the RTS runtime and addon protocol together when the compatibility matrix requires it.
- Never roll back by deleting active match rows; terminal cleanup must remain auditable and idempotent.
