# Discovered meeting transport

`LIVING_WORLD_MEETING_RENDEZVOUS_ENABLED=1` exposes the authenticated
`/living-world/native/meeting-rendezvous/` routes for evidence, proposal,
acceptance, decline, expiry, result, failure and dispatch. It defaults to zero
and requires native evidence plus an explicit cohort of at least two souls.
It does not enable native movement or certify this experiment for deployment.

Requests use the existing rendezvous contracts. The server resolves the exact
actors, boot and destination from `soul_meeting_plan` using the commitment ID;
there is no fallback to caller-provided scope or the configured legacy trial.
Proposal, acceptance and dispatch require a current plan and both independent
meet decisions under the existing native authority transaction. Dispatch repeats
the plan/choice gate before returning its one-shot authorization. A lost response
remains indeterminate; retries do not authorize another send.

Expired plans remain readable for result, failure and expiry reconciliation.
Those paths retain the existing native evidence, state/version and reservation
checks. Expiry never proves that native travel stopped or that an item moved.

Route tests cover authentication, size/schema limits, the disabled gate and
missing-plan rejection. Isolated database tests cover dynamic proposal,
acceptance, concurrent exactly-once dispatch, failure and handoff reconciliation.
These tests do not execute native movement or transfer inventory in the game.

Still required: the per-operation Lua coordinator, native permit installation,
observed arrival, dynamic trade handoff and persisted recipient delivery. Keep
the route switch disabled until these are verified with the clean native build.
