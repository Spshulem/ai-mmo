# RTS Internal API v2 Contract

All routes are internal, authenticated, JSON-only, rate-limited, and namespaced under `/rts/v2`. Mutation requests use an idempotency key and optimistic state version. Clients never submit authoritative damage, healing, resource quantities, ownership, or completion percentages.

## Lifecycle

- `POST /matches/solo` — reserve arena and create a provisioning match.
- `POST /matches/challenge` — create a persisted expiring challenge.
- `POST /matches/:id/accept` and `/decline` — resolve a challenge idempotently.
- `POST /matches/:id/surrender` — request a terminal result.
- `GET /matches/:id/snapshot?after_version=N` — full snapshot or bounded delta.

## Commands

`POST /matches/:id/commands`

```json
{
  "command_id": "uuid",
  "epoch": 3,
  "actor_id": "player-or-commander-id",
  "expected_version": 41,
  "intent": {
    "type": "train",
    "building_id": "entity-id",
    "unit_type": "grunt"
  }
}
```

Allowed intents are a closed discriminated union: `assign_workers`, `move`, `attack`, `stop`, `build`, `train`, `upgrade`, `cancel`, `set_group`, and `surrender`. IDs refer to match-scoped entities; coordinates are arena-local and server-clamped.

Success returns `command_id`, `status`, `committed_version`, emitted events, and the smallest UI delta. A duplicate `command_id` returns the original result. A stale version returns `409 stale_version` with the current version and a resync hint.

## Runtime bridge

- `POST /runtime/:server_id/lease` — acquire/renew bounded match leases.
- `POST /runtime/:server_id/events:batch` — append ordered observations/results from the authoritative runtime.
- `POST /runtime/:server_id/reconcile` — report tagged native entities and receive resume/cleanup actions.
- `GET /runtime/:server_id/commands?after_sequence=N` — bounded command batch with long-poll or message-bus implementation behind the contract.

## Error vocabulary

`unauthorized`, `rate_limited`, `match_not_found`, `wrong_epoch`, `invalid_state`, `stale_version`, `not_participant`, `not_owner`, `invalid_target`, `out_of_range`, `cooldown`, `insufficient_resources`, `food_cap`, `queue_full`, `arena_unavailable`, and `internal_retryable`.

Every response carries `request_id`, `match_id`, `epoch`, and current `state_version`. Errors are safe for display and contain no SQL, secrets, prompts, or stack traces.
