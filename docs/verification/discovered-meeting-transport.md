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

The next on-demand stages are also implemented behind the same disabled switch:

- `meeting_agreement.start` obtains a fresh native readiness offer from each
  current body, writes the proposal, accepts once for each participant, and only
  then delegates the accepted plan for dispatch. It freezes the stored intent,
  re-resolves both actors between asynchronous steps, caps concurrency and total
  attempts, and never retries an uncertain request.
- `meeting_dispatch.start` submits the exact version-2 dispatch operation to the
  dynamic route, re-resolves both bodies after authorization, and hands the
  server response to `rendezvous_send.sendDiscovered` in the owning game callback.
- The discovered sender checks the complete stored scope, current native session,
  both body generations and expiry before creating a persistent per-operation
  claim. It allows one command attempt per plan, including after script restart;
  a partial or uncertain native send is reported as indeterminate and is never
  replayed.
- The ready-plan endpoint returns at most two advisory plans whose two stored
  model choices currently say `meet`. It reuses the full intent reader for each
  candidate and grants no authority. The Lua scheduler fetches that list, resolves
  the exact current bodies, and passes one plan through permit, agreement and
  dispatch. A plan is attempted once per script load and every downstream stage
  re-reads or revalidates its own durable scope.
- `meeting_watch` observes each dispatched plan independently through the dynamic
  result route. It emits arrival evidence once, keeps reservations held until a
  verified handoff, and may reconcile only a terminal paired-leg failure. Expiry
  installs the native cancellation tombstone once; neither cancellation nor
  observation is treated as delivery.

Remote Lua 5.2 doubles cover both legacy and discovered offers/sends plus the
agreement and dispatch stages. A clean one-CPU native rebuild was also exercised
against an isolated cloned database: 1,000 Playerbots came online, the server
remained running with zero restarts and no new core dump, and a balanced 10v10
Warsong Gulch instance formed. This proves the clean rebuild removed the prior
mixed-object-layout crash; it does not certify live meeting delivery.

Still required: connect a verified dynamic arrival to the atomic trade handoff
and prove persisted recipient delivery. Keep the route switch disabled until that
path passes one capped live trial with preserved-state checks.
