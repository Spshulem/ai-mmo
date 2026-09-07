# Shared commitment persistence

Implemented domain storage, not a certified native group or market actuator.
Migration `027_living_world_commitments.sql` is additive and discovered by the
existing migration runner. Health accepts both the prior schema and this additive
revision during rollout; no new writer route is enabled by applying the schema.

`CommitmentStore` requires explicit bounded quest/dungeon/raid/service terms,
2–40 distinct participants, a source event and a deadline. Acceptance reserves
the entire actor conservatively: incompatible concurrent work cannot steal it.
Acceptance by all participants changes the state to accepted, not executing.
Only a separate native-evidence-backed start and outcome can advance execution.
Uncertain execution holds reservations; it cannot be cancelled or expired into
an unsafe retry. Resolution must identify the real native outcome.

Every transition has an operation identity, expected version, participant and
evidence reference. Identical retries return the durable original result even
after restart/deadline. Conflicting payloads or stale versions fail. State,
reservations and the event journal update in one transaction. No chat transcript,
inventory mutation, currency grant, model call or game command is stored/executed.

The mandatory authority callback is an internal adapter boundary, not proof that
authority integration already exists. Production must check authenticated native
ownership, audience, exact consent and action-specific effects using persisted
evidence. A model/body-supplied boolean must never satisfy that check. The database
harness uses explicit synthetic fixture authority and cannot certify gameplay.

## Verification

- `bun test src/living-world/commitments.test.ts src/health.test.ts`
- `bun run typecheck`
- `LIVING_WORLD_TEST_DB=ai_mmo_commitment_test_unique_fixture bun scripts/test-commitments-db.ts`

Run the database test only on a test host with an account allowed to create/drop
its uniquely named isolated fixture schema. It refuses existing databases and
drops only the schema it created. It never accesses live character or memory data.
Tests cover migration replay, duplicate proposals/acceptances, concurrent competing
reservations, unverified evidence, stale versions, cancellation, unknown effects,
deadline handling, restart retries and terminal reservation release.

Still required: native evidence adapter/ingest, enrolled-bot group execution,
shared quest progress, resource/role-aware reservations, participant-scoped memory
projection and private Inspector integration. No live completion gate is closed
by these storage tests. Deploy the compatible sidecar before applying migration
027; older sidecars with an exact-026 health check reject the newer revision.

## Quest evidence authority

`quest-evidence.ts` adds an internal structured-evidence recorder and authority
adapter for two-soul shared quests. Persisted event hashes, exact plan/version,
current boot and actor generations, stable body mappings, enrollment, location,
explicit native consent and both quest outcomes are checked before a transition.
Completion requires observed group membership and both quests complete/rewarded;
this still does not establish causality or each actor's meaningful contribution.
No generated dialogue or generic success boolean substitutes for those facts.

The current-session resolver is mandatory and must read authoritative native
state, never echo the submitted event. The extended isolated database test proves
event collision rejection, evidence lookup, changed-map binding rejection and
relogin rejection using a synthetic producer. HTTP ingest, a native session
registry/emitter, offline expiry, certified failure reconciliation and measured
group execution still need wiring. No writer route is exposed by this module.
