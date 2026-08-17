# RTS v2 operations

The production RTS is independently gated by `RTS_V2_ENABLED`. Internal
mutation, runtime, and operator routes require bearer tokens and are never
published on the realm ports. Keep token values in the deployment `.env`;
do not paste them into commands, logs, tickets, or this repository.

## Inspect

Run these from inside the sidecar network with the operator token supplied
through the process environment:

```sh
curl --fail-with-body -sS \
  -H "Authorization: Bearer $RTS_OPS_TOKEN" \
  http://ai-mmo-sidecar:8787/rts/ops/matches

curl --fail-with-body -sS \
  -H "Authorization: Bearer $RTS_OPS_TOKEN" \
  http://ai-mmo-sidecar:8787/rts/ops/orphans

curl --fail-with-body -sS \
  -H "Authorization: Bearer $RTS_OPS_TOKEN" \
  'http://ai-mmo-sidecar:8787/rts/ops/metrics?minutes=60'
```

The list reports lifecycle state, epoch, arena lease, heartbeat, cleanup,
participants, and live native bindings. An entity is an orphan when its
epoch is stale, its match is terminal, or its live match has no valid lease.
The metrics view reports match states, runtime queue depth, orphan count,
latency percentiles, and explicit alerts for the 10 ms world-dispatch p99 and
250 ms command-ack p95 release budgets.

## Drain, reconcile, and abort

Drain before deployment so no new match lease is assigned:

```sh
curl --fail-with-body -sS -X POST \
  -H "Authorization: Bearer $RTS_OPS_TOKEN" \
  -H 'Content-Type: application/json' \
  --data '{"draining":true}' \
  http://ai-mmo-sidecar:8787/rts/ops/runtime/demo-host/drain
```

Reconciliation marks expired live leases `recovering`. The world runtime's
authenticated reconcile call then receives match-scoped `despawn`, `spawn`,
`bind`, `cleanup`, and `resume` actions. Every action includes match ID and
epoch; never use an unscoped global despawn.

Administrative abort is idempotent. It records a terminal snapshot and event,
releases the arena, and returns persisted participant origins for restoration:

```sh
curl --fail-with-body -sS -X POST \
  -H "Authorization: Bearer $RTS_OPS_TOKEN" \
  -H 'Content-Type: application/json' \
  --data '{"epoch":1,"reason":"operator_abort"}' \
  http://ai-mmo-sidecar:8787/rts/ops/matches/MATCH_UUID/abort
```

## Incident rules

- If the world runtime disappears, do not delete database rows. Let its lease
  expire, reconcile, then either resume from the latest checksum snapshot or
  abort and restore participants.
- If sidecar latency rises, the Lua bridge applies local backpressure and the
  deterministic simulation continues from its last state. Do not re-enable
  synchronous `curl` in a world tick.
- If orphan count is non-zero after reconciliation, drain, abort only the
  affected match/epoch, and verify all participant `connection_state` values
  are `restored` before undraining.
- Roll back application images before rolling back additive schema. The v2
  tables do not replace the MMO or Playerbots tables and may safely remain.
