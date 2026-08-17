# RTS Production Data Model

## State machine

```text
pending -> provisioning -> active -> finishing -> completed
   |             |           |           |
 expired       aborted    recovering    aborted
                              |
                         active | aborted
```

Only the lifecycle service may transition state. Every transition records an event and increments `state_version`.

## Match aggregate

Extend or replace the prototype tables with the following durable aggregate:

- `rts_match`: UUID, mode, status, state version, epoch, arena and arena revision, lease owner/expiry, difficulty, created/started/finished/timeout timestamps, winner, finish reason, heartbeat, cleanup state, and simulation revision.
- `rts_participant`: match, player GUID, team, commander type, soul ID, connection state, last sequence, original map/position/orientation/scale, joined/left timestamps, and result. This removes the two-column `player_a/player_b` ceiling.
- `rts_player_state`: resources, carried resources, food used/cap/reserved, upgrades, and lock version. Add non-negative/capacity constraints.
- `rts_entity`: stable entity ID, match/epoch/team/owner, kind/blueprint revision, logical position, health/state, native GUID, spawn revision, queue/timer state, and lock version. Units, buildings, and resource nodes share lifecycle identity even if specialized detail tables remain.
- `rts_command`: command UUID, match/epoch, actor, expected/committed version, type, validated payload, status, result/error, and timestamps. Unique `(match_id, command_id)` supplies idempotency.
- `rts_event`: append-only sequence, match/epoch, event type, actor/entity, payload, timestamp, and causation command ID. Unique `(match_id, epoch, sequence)`.
- `rts_snapshot`: match/epoch/version, simulation revision, serialized deterministic state, checksum, and timestamp.
- `rts_ai_plan`: match/team/soul, model, reasoning effort, prompt/schema version, input snapshot hash, strict plan JSON, validation/fallback status, latency, token counts, and timestamps.

## Required invariants

- A live arena lease is unique for `(arena_id, arena_revision)`.
- A match epoch is immutable after provisioning. Stale epoch commands are rejected.
- Resources, carried resources, health, food, reservations, and queue counts cannot be negative.
- `food_used + food_reserved <= food_cap` at commit.
- A native world GUID maps to at most one live `(match_id, epoch, entity_id)`.
- Terminal transitions and cleanup are idempotent. A match has at most one winner and one final result per participant.
- Blueprint kind is a foreign key or unconstrained string validated against a versioned catalog; it is not a drifting SQL enum.
- Every successful command and its resource/entity changes commit in one transaction.

## Migration strategy

1. Add new columns/tables without changing live prototype reads.
2. Backfill match epoch, participants, origins, and blueprint revisions.
3. Dual-write through the new domain service and verify event/snapshot checksums.
4. Switch readers to aggregate snapshots.
5. remove legacy direct mutations only after replay and restart tests pass.

Migrations must be checksummed and fail-fast. Fresh install and upgrade-from-current are separate CI cases.
