# Coherent soul runtime: first integrated slice

The full scope, delivery order and unfinished milestones are in
`specs/1-living-world/soul-runtime/`. This release is a guarded duel flow, not
the full OpenAGI memory/scrutiny/propagation system.

## Implemented behavior

- Explicit phrases such as `duel me here`, `duel me now`, and `can we duel?`
  use current native actors and location instead of persona-generated travel.
- Ambiguous or negative duel wording never dispatches a challenge; it explains
  how to make a direct request. It does not cancel a previously sent challenge.
- Party requests require a single bot target; ambiguous parties are directed
  to whisper. Party membership and actor sessions are rechecked after lookup.
- Native spell7266 requests consent; it cannot force acceptance. Native area
  rules and existing-duel restrictions remain authoritative. Cast return is
  not proof of delivery; events9/10/11 establish request/start/end separately.
- Per-soul serialization and persistent intent IDs prevent replay after a
  lost response/restart. A ten-minute deadline is indeterminate, never success.
- Receipt writes are ordered; on persistence failure later writes stop. Missing
  evidence remains unknown. Terminal observed outcomes project once to the
  existing private participant memory, without copying whisper text publicly.
- Directed interaction pauses public/say chatter and cancels conflicting public
  responses already being composed. The attention lease is short-lived; full
  restart-persistent attention and generic obligations remain unfinished.

## Enablement and verification

Keep `AI_MMO_SOUL_DUEL_ENABLED=0` until migration026 and compatible sidecar/Lua
are installed together. The gate must be1 in both containers for native dispatch.
With the gate off, recognized duel requests explain the limitation rather than
inventing cooperation. The new health contract requires migration026; use the
checked-in migration runner and coordinate the sidecar update. Do not apply
the general runtime setup script over tuned production configuration.

Verify on operator test host:

1. `bash scripts/verify-chat-repair.sh` and the sidecar test/typecheck suite.
2. Run `sidecar/scripts/test-soul-duel-db.ts` with an explicitly unique
   `SOUL_TEST_MYSQL_DATABASE=ai_mmo_duel_test_<digits>`. It creates and drops
   only its isolated fixture database; do not point it at a realm database.
3. In a consenting live test, confirm request UI, accepted start, native end,
   one terminal record and subsequent private recall. Also test blocked areas,
   pending-request decline, movement/disconnect during reservation, repeated
   commands and ambiguous party targets. No live acceptance is claimed yet.

The current deterministic acknowledgement lines are safety/status outputs, not
the final personality system. No LLM call is added by this slice. Full memory
promotion, protected belief corrections, scrutiny scoring, specialization,
Inspector UI and1000-identity load proof remain separate milestones.
