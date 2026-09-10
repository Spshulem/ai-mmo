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

The on-demand Lua `meeting_permits.request` stage now resolves stored intent and
installs a native permit only after fresh body and bilateral-choice validation.
It retains references rather than Player objects across the HTTP callback,
limits concurrent requests to 20 and total attempts to 1,000 per script load,
and suppresses retries after duplicate or uncertain replies. Its callback returns
`permit_installed`, never movement authority or delivery success. It remains gated
by `AI_MMO_DYNAMIC_MEETINGS_ENABLED` and does not run an autonomous polling loop.
Lua doubles cover identity changes, refusal, expiry, disabled gates, request caps,
timeouts and uncertain native installation; live binding execution is unverified.

Still required: the rest of the per-operation Lua coordinator, observed arrival,
dynamic trade handoff and persisted recipient delivery. Keep
the route switch disabled until these are verified with the clean native build.
