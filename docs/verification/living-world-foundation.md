# Living-world foundation implementation

Date: 2026-09-04. Built on scope commit `3c8d133` and merged PR #4.

Implemented for verification:

- Default-off, explicit-cohort read-only policy/schedule preview; native execution refuses enablement.
- Deterministic explicit-trait opportunity selection and timezone/DST/overnight schedule evaluation.
- Participant-only conversation persistence; native event-time witnesses replace saved-position observation inference. Legacy callers without witnesses notify nobody.
- Bounded asynchronous program requests with actor-generation checks, duplicate callback settlement, and independently limited mapping/report attempts.
- Additive migration 025 and a transactional action/receipt/outbox store; stale receipts, conflicting intents, and uncertain effects fail closed. No native action dispatch endpoint is exposed.
- Unit, isolated MySQL, and executed Lua transport/program/perception test harnesses.

## Verification evidence

On operator test host, isolated source checkout `0cab87b` passed 158 Bun tests across 42 files (969 assertions), TypeScript checking, syntax checks for every checked-in runtime Lua script, and three executable Lua 5.2 harnesses. These exercise generation changes, duplicate callbacks, request bounds, per-command acknowledgement, already-applied programs, bounded retry/backoff, disable commands, self-target authority, event-time phase/instance/distance visibility, and private group exclusion. Subsequent documentation-only changes record the result and backlog status.

The isolated MySQL harness passed at `2fc5b4d` (database/store code unchanged at `8c1b157`): migration 025 replay, eight concurrent identical intents, conflicting terms, concurrent worker leases, stale generation rejection, late receipt reconciliation after process recreation, receipt deduplication, post-deadline retry, and transactional outbox counts. The harness created and removed only its own disposable test schema; the live schema was not migrated.

Reproduce on a test host with Bun, dependencies, and Lua 5.2:

```bash
bash scripts/verify-living-world-foundation.sh
```

Optional `BUN_BIN`, `LUA_BIN`, and `LUAC_BIN` select existing runtimes. Database integration runs only when an explicit `LIVING_WORLD_TEST_DB=ai_mmo_test_<unique_suffix>` and test-server `MYSQL_*` credentials are supplied. It refuses existing schemas and removes only the schema it created. A skipped database check is not a pass. Do not include credential values or private test data in evidence.

## Preview installation boundary

Apply additive migration 025 through the existing ordered migration runner before starting this sidecar version; its health endpoint requires revision 025. Keep `LIVING_WORLD_ENABLED=0` and `LIVING_WORLD_EXECUTION_ENABLED=0` for ordinary operation. To inspect synthetic schedule/policy previews only, explicitly set `LIVING_WORLD_ENABLED=1` with a `LIVING_WORLD_COHORT` of 1–50 soul IDs. Authenticated `GET /living-world/status` and `GET /living-world/souls/:id/preview` never log characters in or execute actions. Execution enablement intentionally fails startup until native action capabilities are certified.

## Runtime baseline

Read-only operator test host checks found the existing world/auth/database containers running and the sidecar healthy. The deployment checkout reports `5378485aca9c0e7c5883c3d0f0d8c377814bb5c3`; this is not the implementation revision and has not been overwritten.

Native core `3258e4c78284076445843fd85e21e506dc10dd38` and Playerbots `da3237fa78549685c2531a5723503883da1b45b1` match the lockfile. The pinned ALE source exposes `GetInstanceId`, `GetPhaseMask`, and `GetPlayersInRange`, required for native witness capture.

The host reported load around 155 during discovery. No full native build, population ramp, live migration, Lua reload, or service restart was started. Small isolated tests do not certify that the host can support more concurrent bots.

## Remaining boundaries

Durable sessions/admission actuation, audience-scoped social event delivery, native command receipts, priority/per-call budget integration, full dungeon/guild/market orchestration, Inspector expansions, client acceptance, and the final soak remain open. Existing historical memories are not deleted by this patch; previously inferred overheard memories require a separate audited quarantine/rebuild policy before broad social retrieval.

No claim of all seven features or 1,000 concurrent players being implemented or live is made.
