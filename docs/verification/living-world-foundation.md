# Living-world foundation implementation

Date: 2026-09-04. Built on scope commit `3c8d133` and merged PR #4.

Implemented for verification:

- Default-off, explicit-cohort read-only policy/schedule preview; native execution refuses enablement.
- Deterministic explicit-trait opportunity selection and timezone/DST/overnight schedule evaluation.
- Participant-only conversation persistence; native event-time witnesses replace saved-position observation inference. Legacy callers without witnesses notify nobody.
- Bounded asynchronous program requests with actor-generation checks, duplicate callback settlement, and independently limited mapping/report attempts.
- Additive migration 025 and a transactional action/receipt/outbox store; stale receipts, conflicting intents, and uncertain effects fail closed. No native action dispatch endpoint is exposed.
- Unit, isolated MySQL, and Lua transport test harnesses. Verification results are pending until recorded below.

## Runtime baseline

Read-only buildbot3 checks found the existing world/auth/database containers running and the sidecar healthy. The deployment checkout reports `5378485aca9c0e7c5883c3d0f0d8c377814bb5c3`; this is not the implementation revision and has not been overwritten.

Native core `3258e4c78284076445843fd85e21e506dc10dd38` and Playerbots `da3237fa78549685c2531a5723503883da1b45b1` match the lockfile. The pinned ALE source exposes `GetInstanceId`, `GetPhaseMask`, and `GetPlayersInRange`, required for native witness capture.

The host reported load around 155 during discovery. No full native build, population ramp, live migration, Lua reload, or service restart was started. Small isolated tests do not certify that the host can support more concurrent bots.

## Remaining boundaries

Durable sessions/admission actuation, audience-scoped social event delivery, native command receipts, priority/per-call budget integration, full dungeon/guild/market orchestration, Inspector expansions, client acceptance, and the final soak remain open. Existing historical memories are not deleted by this patch; previously inferred overheard memories require a separate audited quarantine/rebuild policy before broad social retrieval.

No claim of all seven features or 1,000 concurrent players being implemented or live is made.
