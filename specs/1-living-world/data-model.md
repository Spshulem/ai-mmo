# Living-world state and ownership

All tables below are proposed extensions. Reuse `soul`, player profiles, native mappings, `soul_goal`, communities/relationships/memory, model daily budgets, and the existing activity projection. Migration numbering starts after current `024`; recheck immediately before implementation to avoid collisions.

## Authority and relationship map

```text
soul --1:N--> play_session --1:N--> session_goal
  |               |                    |
  +--> profile    +--> commitment ------+--> action --> native receipt
  |                       ^                            |
  +--> relationship       |                     observed world event
  |                       |                            |
  +--> desired presence   +------ dungeon / market -----+
  +--> stable native character (game-owned progress)
```

Native character gold, items, quests, skills, guild/group membership, location, and encounters are authoritative. Sidecar rows hold plans and explicitly dated projections. No cross-database sidecar write pretends to be a native game transaction.

## Proposed records

| Migration / record | Essential fields and constraints |
| --- | --- |
| `025_living_world_work.sql`: `soul_world_event` | Event ID, authenticated realm/boot/sequence, native actor reference, event kind/version, occurrence and receipt timestamps, map/instance/phase, audience scope and internal recipient references, bounded payload. Unique native event identity; retention independent of unfinished work. |
| `025`: `soul_action` | Action ID, soul/session/commitment references, type/version, typed target/preconditions, actor generation, lease/fencing version, deadline, state, dispatch attempts, last receipt. Unique originating intent/action key. |
| `025`: `soul_action_receipt` / `soul_work_outbox` | Unique native effect/receipt ID, action ID, applied/rejected/unknown status, result references; transactional outbox delivery state, lease, attempts, next retry, deadline. Action transition and event enqueue commit together. |
| `025`: `model_call_reservation` | Reservation/request ID, priority, model and pricing version, UTC attribution day, maximum reserved cost, actual usage/cost if known, provider response ID if available, uncertain/settled state. Link to daily ledger; never release simply because the process restarted. |
| `026_living_world_sessions.sql`: `soul_play_session` | Soul ID, schedule/profile version, planned start/end, actual start/end, timezone-derived UTC window, objective, state, owner/lease expiry, row version. Enforce at most one nonterminal session per soul transactionally. |
| `026`: `soul_session_goal` / `soul_presence_request` | Goal references existing goal identity plus typed target, capability version, progress evidence, deadline/stall reason; desired presence references session, priority/protection reason, generation, requested/observed times. Unique active desired-presence owner per soul. |
| `027_living_world_commitments.sql`: `soul_commitment` | Opportunity/source-event ID, participants and authority references, type, agreed terms, role/time/resource reservation, expires-at, state/version, consent evidence. One active incompatible booking per actor; competing acceptances serialize. |
| `028_living_world_dungeons.sql`: `soul_dungeon_run` / `soul_dungeon_member` | Run ID, dungeon/difficulty, native group/instance IDs, leader and control scope, stage/version, checkpoint evidence, timers; member roles/readiness/reservations/grace deadlines and consent. Native eligibility rechecked before entry. |
| `029_living_world_social.sql`: relationship extensions / `soul_social_evidence` / `soul_guild_binding` | Extend directional existing edges with bounded affinity/reliability/version and evidence links. Bind existing community to unique realm/native guild ID; membership is a reconciled native projection with source receipt. No fabricated guild roster. |
| `030_living_world_market.sql`: `soul_market_offer` / `soul_market_order` | Seller, actual item/recipe identifiers and quantities, snapshot version, price limits, listing/native auction ID and expiry; buyer/order ID, agreed terms, reserved capacity, effect IDs, settlement/reconciliation state. Unique settlement per native transaction; all native balances remain outside sidecar authority. |

Do not add a new personality store: use existing `soul_player_profile`, versioned normalized policy, and optional bounded policy provenance on session/action records. Do not migrate legacy NPC property balances into player wallets.

## State transitions

- Session: `planned → admitted → active → winding_down → completed`; `paused`, `failed`, or `cancelled` carry a reason and resumable checkpoint. Recovery reconciles body state before new dispatch.
- Goal: `planned → running → succeeded | failed | cancelled`; stalled/blocked are explainable running substates, not automatic success.
- Commitment: `proposed → accepted → executing → fulfilled`; `declined`, `expired`, `cancelled`, and `failed` release only reservations proven safe to release.
- Action: `queued → dispatched → applied | rejected`; `expired`, `cancelled`, or `indeterminate` require outcome-aware reconciliation. A receipt can settle an indeterminate action later; stale acknowledgements cannot reopen terminal work.
- Dungeon: `recruiting → assembling → preparing → travelling_or_queueing → inside → completing → returning → completed`; recovery/replacement/wipe substates retain the same run ID. `abandoned`/`failed` are explicit outcomes.
- Market: `offered → accepted → submitting → settling → settled`; `cancelled`, `expired`, `rejected`, `indeterminate` and `needs_operator_review` preserve the native transaction reference. Never auto-refund an unknown effect.

## Correctness and lifecycle

- Enforce uniqueness, version checks, leases, and event/outbox insertion in transactions. A lease expiry grants a new worker a higher fence; it does not authorize replaying uncertain native effects.
- References to records introduced in later migrations are nullable logical IDs initially; install their foreign keys only after the target tables exist. Register the additive dungeon schema before deploying social migration `029`, even if the reunion code is developed ahead of full dungeon orchestration.
- Use at-least-once event delivery with deduplication and effectively-once effects where proven. Do not claim network-wide exactly-once delivery. Idempotent native resource mutations require a persistent consumed-action record in the same native transaction, or equivalent proven reconciliation before enabling that action kind.
- Native runtime boot ID changes on restart; persistent soul mapping survives. Re-resolve fresh actor handles and eligibility before action execution. Ignore stale generations, positions, memberships, or receipts for superseded versions.
- A native effect and sidecar receipt cannot be committed atomically together. If the native side applies an effect and the callback is lost, retain `indeterminate`, query the effect record, and settle. Do not compensate blindly across that boundary.
- Inspector activity may be dropped without losing work. Preserve minimal evidence references until linked commitments/orders settle; unfinished work is never removed by the existing activity purge.
- Use existing 30-day activity retention as the initial display default. Bound event payloads; retain structured relationship facts as long as relevant; support deleting human-derived memory and associated private text. Never put raw prompts, secrets, or private player identifiers in public artifacts.
- Model accounting persists across restart and midnight. Request admission, per-call reservation, settlement, and priority totals update atomically; unresolved potentially billable calls stay conservatively charged. Provider billing date discrepancies are reconciliation exceptions, not free budget.
