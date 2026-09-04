# US2 — Conversations causing actions

Priority: P1 · Requirements: FR-20, FR-21 · Evidence: E1, E3.

## Experience

“Anyone doing Deadmines?” reaches people who could actually join. One offers to tank, one says they have only 20 minutes, and another agrees to finish a nearby quest first. Accepted promises become plans the player can watch happen.

## Included

- Audience-correct say, whisper, party, guild, and channel observations, with instance, phase, membership, distance, and freshness checks appropriate to each medium.
- Bounded opportunities: help, quest/travel, grouping, and later trade. Resolve ambiguity such as “DM” from context or ask a short clarification.
- Capability- and schedule-grounded proposals, negotiated terms, explicit accept/decline, expiration, cancellation, and conflict resolution.
- A durable commitment connects source observation, consent, chosen action, progress, and result. Failed actions produce truthful follow-up.
- Human messages receive priority; synthetic conversation chains have participant/turn limits and cooldowns.

## Existing foundation and build boundary

Reuse conversation memory, native delivery acknowledgements, public-chat throttles, and bounded human-to-bot group intents. Add perception envelopes and semantic intent handling above validated actions. Correct directed-message eavesdropping before enabling broader callbacks; a prompt instruction is not an audience boundary.

## Acceptance

1. Twenty requests include valid help, ambiguity, wrong faction/level/role, unavailable time, concurrent invitations, and absent targets. At least 18 receive an honest agreement or useful decline within 30 seconds under the declared test load.
2. Accepting one of two competing invitations reserves the actor once; repeated acceptance never creates a second commitment.
3. A private whisper never reaches a nearby soul's memory. Different instances of the same map and former group members receive no unauthorized observations.
4. An actor with no offered item or valid travel/group capability cannot promise it as already done. Lost acknowledgements remain pending/unknown until reconciled.

## Dependencies and limits

Build on sessions and the shared event/action contracts. Existing direct human commands retain their ownership checks. Autonomous bot-to-bot orchestration is a separately authorized adapter; it cannot impersonate a human commander. Trade commitments stay disabled until US5 settles real goods safely.
