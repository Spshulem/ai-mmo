# Proposed living-world interfaces

Status: design contract, not currently available routes. Implement in `sidecar/src/routes/living-world.ts`, domain modules, and the native bridge. Existing health/chat/group APIs remain compatible. New endpoints inherit private authentication; the operator UI gets sanitized read projections, not arbitrary native command access.

## Trust boundary

The authenticated bridge identity fixes the realm and permitted producer. Resolve actors, party/guild membership, source message, and human consent from native evidence. Do not trust an LLM-supplied actor ID, a plain-text player name, or body-provided `isAdmin` as authority. A separately scoped bot-orchestration path may control enrolled souls only; preserve current human-to-bot ownership checks.

Model proposals are data. Every action has a closed kind enum, validated typed target, capability version, fresh preconditions, authorized participants, deadline, and unique intent ID. Arbitrary shell commands, SQL, raw Playerbot command strings, and privileged game commands are not accepted.

## Event ingest

`POST /living-world/events` accepts up to 32 events and at most 64 KiB per request. Events include:

```text
event_id, schema_version, producer_boot_id, producer_sequence,
occurred_at, actor_ref, actor_generation,
world_context { map, instance, phase },
audience { kind, source_membership_ref, eligible_recipient_refs },
kind, payload
```

Realm comes from bridge configuration/authentication. The sidecar validates freshness and visibility using native snapshots and appropriate channel rules. Whisper recipients are exact; say is proximity-scoped; party/guild/channel scopes require current membership; instances/phases cannot be collapsed into map ID. Recipients cannot expand their own audience. Any textual output crossing audiences must be re-evaluated against the destination's permitted evidence.

Persist events and work derivation durably before returning accepted IDs. Duplicate IDs return the original result. Response includes rejected IDs/reasons and backpressure hints. Events are sparse semantic changes, not every combat tick. Native disconnect can delay delivery; original occurrence time and a bounded lateness policy prevent stale opportunities from being newly acted upon.

## Action dispatch and receipt

- `POST /living-world/actions/lease`: authenticated native worker requests up to 16 enrolled-actor actions; returns action ID, version/fence, kind/typed target, preconditions, expiry, and capability requirement. Leasing is not execution success.
- `POST /living-world/actions/receipts`: native worker supplies action/fence, actor generation, receipt/effect ID, `applied | rejected | indeterminate`, and bounded native result references. Duplicate receipts are idempotent; conflicting receipts are quarantined.
- `POST /living-world/actions/reconcile`: reports or requests an actual effect lookup for uncertain work; no automatic retry of resource mutations lacking durable native deduplication.

Initial capability families: `presence.login/logout`, `goal.quest/travel`, `group.invite/accept/follow/leave`, `dungeon.queue/enter`, `guild.create/invite/accept/leave`, and `market.gather/craft/list/cancel/buy/trade`. These are proposed typed names, not proof all native implementations exist. Every capability defaults unavailable until its pinned-runtime spike and tests pass.

Native execution rejects stale actor generation, expired action, changed owner/group, insufficient role/resources, unavailable target, unsupported capability, or absent required consent. Preconditions are checked again at execution, even if planning checked them earlier.

## Commitments and sessions

Internal domain operations `propose`, `accept`, `decline`, `cancel`, and `advance` take expected version, originating event ID, participant authority, terms, and deadline. Acceptance reserves time/role/resources transactionally; conflict returns the current commitment and an explicit reason. Human chat consent may cover a stated bounded plan, not arbitrary future actions.

Session evaluation uses profile/schedule version, UTC time derived from persisted timezone rules, deterministic seed, and current native snapshot. It produces desired presence and typed goals. A schedule ending requests wind-down; it does not force a human party to disappear.

## Economic settlement

A price quote includes item/quantity, available stock snapshot, native seller, currency amount, offer version and expiration. Acceptance does not claim stock ownership. Native execution revalidates goods, gold, fees, bag/delivery capacity, and participant consent atomically under game rules.

An applied receipt identifies the native transaction and final resource changes. If lost, reconcile the same effect ID. Refund/compensation is a separate, authorized, idempotent action after the original outcome is known. Unsafe transaction kinds remain disabled.

## Operator read models

Extend existing authenticated Inspector responses with sessions, commitments, run stages, relationship evidence, market receipts, budget priority/uncertainty, and capacity aggregates. Expose opaque soul/event/action/run IDs and sanitized summaries; omit credentials, raw prompts, hidden reasoning, and raw human GUIDs.

Views need fresh/stale timestamps, requested-versus-observed status, pending/failed/unknown states, filterable correlation IDs, and missing-evidence labels. Population counts come from aggregates/native telemetry, never a paginated character list. Existing bearer token remains in browser memory only; preserve CSP, escaping, and read-only rendering.

## Timeouts, retries, and overload

Bound work scans, mapping attempts, active requests, retries, and retained payloads independently. Retries use backoff/jitter and absolute deadlines; each consumes the same originating intent identity. Prefer draining accepted commitments and human interactions over starting background chatter. Repeated failure opens a per-capability circuit breaker with a visible reason.

An unavailable model returns deterministic action behavior and a truthful bounded reply/failure as appropriate. A lost native connection leaves observation stale, not offline/completed by assumption. Emergency operator pause stops new work while retaining receipts and recovery information for existing effects.
