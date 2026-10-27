# Runtime contracts (proposed)

These are logical interfaces to integrate into existing internal routes, not
new public endpoints or an assertion that bindings exist today.

## Perception → inbox

`SoulEvent`: event ID, source identity/boot, actor generation, kind, occurrence
and observation times, world/entity refs, payload version, audience and fact
provenance. Recipient resolution is server-owned. Return durable acknowledgement
and per-recipient status; replaying the same event never duplicates its effect.
Native events, player claims and model interpretations have different trust levels.

## Inbox → appraisal

`AppraisalInput`: owner soul; ordered trigger refs; expected motivation/activity
versions; fresh known state; active obligations; eligible working/episodic/long-
term memories; known capabilities and discovery cursors; relevant opportunities;
explicit unavailable/stale fields; token/time budget.

No omniscient roster of other souls' private goals. A proposed dungeon or price
comes with eligibility/provenance, not a directive to accept. The model can ask
for bounded additional discovery; those tool calls count toward the budget.

## Appraisal → decision validator

`SoulDecision`: retain/revise motivation with cited evidence; optional relationship
or belief revisions; disposition `continue | investigate | propose | commit |
renegotiate | suspend | cancel | wait`; optional typed activity and/or shared
proposal; optional natural speech with audience; attention/review policy;
short factual rationale. These are lifecycle verbs, not a closed taxonomy of
what the soul is allowed to want. The model may compose supported steps toward
a novel aspiration, but not emit arbitrary server commands or database writes.

Validator checks ownership, current versions, fresh prerequisites, real targets,
resources, consent, native legality and bounded scope. Invalid plans have no side
effects; feed rejection facts into bounded reconsideration. Never silently replace
an unsupported plan with a preferred activity. Escalate repeated invalid outputs
as a visible capability/model failure, not an infinite repair loop.

## Decision → body

`ExecutionLease`: owner, decision/activity/version, valid actor generation, permitted
adapter transitions, targets, resource bounds, finite expiry, cancellation fence
and idempotency scope. Queue invitations must match the approved queue/content;
completion or withdrawal revokes continuation authority. Approved maintenance and
survival are subordinate to the plan, not alternative unrestricted schedulers.

## Body → receipts → reflection

Each receipt includes native action identity, activity/decision refs, phase,
authoritative event time, actual outcome, error classification and evidence refs.
An invitation is not entry; entry is not a win; a listed auction is not a sale.
Unknown outcome yields reconciliation, not redispatch. Terminal and material
failure receipts enqueue appraisal even when a routine-event policy is active.

## Soul ↔ soul / human communication

Messages have sender identity, actual delivery audience, conversation/thread ID
and optional typed proposal reference. A delivered proposal is pending, not
accepted. Acceptances carry each soul's decision and permitted role/scope.
Leader changes do not transfer unlimited authority. A generated natural-language
line cannot bypass this contract through native command or regex interpretation.

## Inspector contract

Authenticated operator views show motivation/relationship revision timelines,
event inbox state and age, current activity, shared agreements, action receipts,
memory provenance, refused-opportunity suppression and cost. Provide both an
individual “why this next?” timeline and a population coverage view.

The overnight report separates:

- Chatter from delivered proposals, agreements and actual cooperative outcomes.
- Online characters from promoted soul-directed actors with serviced attention.
- Queue requests, queue membership, invitations, entries and completed matches.
- Persistent groups from shared dungeon sessions and completed encounters.
- Listings from independently motivated purchases and settled transactions.
- Chosen inactivity from stalled, unsupported or budget-blocked execution.

No private messages or hidden model reasoning in unauthenticated logs/public
artifacts. Evidence access follows the original audience and operator permissions.
