# Meeting decisions: explicit refusal

The native offer bridge can publish `meet` or `decline` for its own actor.
The authenticated rendezvous evidence route records either decision against the
configured exact trial, native session, peer and immutable proposal terms.
Publishing evidence is not acceptance, reservation release or movement.

`POST /living-world/native/rendezvous/decline` takes the existing commitment
operation contract with `action: "decline"`. The operation references a fresh,
independently recorded refusal from that actor. The commitment store allows this
transition only while proposed, journals it and releases that proposal's reserved
participants atomically. Accepted, executing and indeterminate agreements cannot
be cancelled by this endpoint. Their existing recovery requirements still apply.

A refusal need not prove travel eligibility. A positive offer still must, and
all acceptance and dispatch verifiers default to requiring `meet`. Neither an
old refusal retry nor a model-supplied boolean renews consent or authorizes work.
The refusal bridge samples the actor's native position getters directly and
reports `eligible: false`; it does not call the movement-readiness helper. This
allows refusal during protected work or from another map. The proposal's meeting
coordinates remain terms, not an assertion that the actor can reach that spawn.

Coverage: native evidence and authority tests check stale evidence, wrong actor,
meet/decline substitution and acknowledgement-only retries. Transport tests check
authentication, exact scope and routing to the mandatory durable verifier. Lua
tests check actor-scoped publication, unavailable actors and positive-offer
rejection. These are test-double checks, not a live refused meeting.

The game-side `rendezvous_agreement.decline(player, peer, expected, version,
callback)` publishes the actor's refusal, rechecks native identity and then
requests that exact proposal revision's decline. It reports success only from
the durable store's matching declined revision. Duplicate callbacks, timeout,
changed actors and uncertain replies do not dispatch or infer cancellation.

Remaining: autonomous per-actor choice and proposal discovery must call this
controller; this change does not invent either actor's decision. The configured
positive-only trial runner remains unchanged; this module does not enable trials.

## Registration prerequisite

An online character is not sufficient meeting authority: both actors must have
fresh acknowledged sessions for the current native boot. The native reporter's
minute summary exposes bounded counts for registration, local backpressure,
timeouts and other transport failures, without raw response bodies or identities.
When native evidence is enabled, ordinary background work leaves two transport
slots available for boot/session requests and serial meeting/trade continuations.
Meeting offers are sent sequentially, so their acknowledgements can advance the
agreement while a heartbeat remains in flight. Two additional slots remain
reserved for directed chat, within the unchanged eight-request total cap. This is not a
guaranteed latency bound under sustained directed traffic; inspect actual freshness.

Run `lua5.2 lua/tests/heartbeat_transport_test.lua` and
`lua5.2 lua/tests/native_sessions_test.lua` from the repository root. These cover
capacity isolation, duplicate callbacks, freshness and failure classification.
They do not certify a live meeting or delivery. After a runtime restart, check
`sidecar/scripts/audit-supply.ts` and current-boot actor freshness before issuing
any trial manifest. Never bypass stale observations to make a trial proceed.
Unconfirmed agreement requests log only their fixed phase, numeric status and
bounded failure category, never response bodies or private terms. The composed
agreement test exercises the real HTTP serializer and slot accounting under
background-plus-heartbeat load; it remains a test double for native movement.

Exact agreement terms also require lossless JSON number encoding. Lua 5.2's
default `tostring` rounds some native coordinates; the transport uses 17
significant digits so double values survive the round trip. Nonfinite values
are rejected before acquiring an HTTP slot. Keep exact server-side term checks;
do not add coordinate tolerances to compensate for serialization loss.
`lua/tests/json_number_roundtrip_test.lua` exercises the actual encoder and HTTP
path, including meeting coordinates, large safe integers and invalid numbers.

Recipe-demand scheduling reserves at most one of every four available
observation turns for items tied to produced, undelivered obligations. The
private `/living-world/native/owed-demand-hints` endpoint supplies only bounded,
boot-bound soul/item hints; stale demand is never promoted into authority.
The native scheduler must still find a fresh enrolled bot, read a learned recipe
and its required skill, and publish actual owned stock through the normal
versioned demand protocol. Missing recipes, expired hints and changed boots
fall back to ordinary observation. Other recipe needs retain round-robin turns.
This prioritizes observation of owed work, not acceptance, travel or delivery.

## Meeting outcome recall

### Independent model-choice evaluator

`bun run scripts/decide-meeting.ts --preview SOUL_ID` loads one participant's
preferences and own meeting history with a verified produced-but-undelivered
obligation. It requires a private current rendezvous scope, current native actors,
no participant reservations, and no already-proposed or consumed commitment.
Preview does not call a model. `--evaluate` explicitly makes one budgeted model
request using the configured DM model, a 600-token ceiling and a 15-second abort.
Migration `035_meeting_choice.sql` adds a separate model-intent journal. Evaluation
claims one exact meeting/participant before inference; matching retries reuse the
result or report pending, never make another model request. Pending claims survive
crashes without automatic replay. Choices expire after 60 seconds without renewal.
Changed scope or input context is rejected, and post-inference invalidation is
stored as a defer. The journal stores context hashes and bounded result enums,
not raw prompts, private chats or native execution receipts.

The evaluator chooses only for that participant. It returns meet, decline or
defer with bounded reason codes; no invented travel time or free-time estimate is
supplied. Post-inference revalidation rejects changed actors, obligations or
reservations. Errors and budget denials defer without leaking provider output.
Neither output nor historical memory is native consent. Fresh native readiness,
bilateral offer publication and durable agreement checks still gate execution.

This executable evaluator is not yet a fully autonomous meeting loop: automatic
promotion of discovered opportunities into native-authorized trips remains open. No
live model-choice or native follow-through certification is claimed by its tests.

### Discovering outstanding deliveries

The authenticated `GET /living-world/native/delivery-opportunities?boot_id=UUID`
discovers produced, undelivered obligations for the explicitly enrolled cohort.
It samples at most 20 oldest candidate dispatches and reruns the actual production
receipt/settlement verifier, current native boot/body/session checks, current
recipient demand and participant reservation checks. Corrupt, stale, protected,
already-bound or delivered candidates cannot become opportunities. Database
unavailability is not returned as an empty successful result. Sample caps,
rejections and candidates that aged out during the scan are reported separately.

Each result contains exact actor/session identity and the item obligation, but no
new meeting ID or destination. Revalidation is mandatory before planning or work;
the result is not consent, current stock, earned input provenance or a delivery
receipt. Discovery writes no rows, creates no resources and invokes no provider.
The current native adapter still authorizes one configured operation per actor
lifetime: durable opportunity promotion and
repeat-trip native authorization must be implemented before this becomes a
continuous multi-actor delivery service. Old consumed operations stay consumed.

### Selecting an observed site

`AI_MMO.meeting_sites.choose(first, second)` inspects up to 32 nearby creatures per
actor within 100 yards, deduplicates database spawn IDs, and validates at most
eight ranked sites through `ReadMeetingSite`. It prefers the lowest maximum
straight-line distance for the two actors, with stable spawn-ID tie breaking.
This is a bounded local sample, not a global optimal route search.

The read-only native binding checks current co-map bot bodies, an overworld map,
real spawn data, neutral-or-better faction compatibility for each actor, shared
phase visibility, finite coordinates and a 5000-yard bound for both legs. It
does not depend on or create a trial authorization. Lua rechecks current enrolled
sessions, result identity and freshness, and fails closed if the binding is absent.
The selector itself installs no timer, provider call, publication or movement.
The output explicitly does not certify a navigable path or authorize commands.

The new binding requires native compilation and registration via runtime setup.
Geometry and selector tests plus a pinned-header native syntax check do not prove
live destination choice, pathing or delivery.

### Recording discovered destinations

Set `AI_MMO_MEETING_SITE_DISCOVERY_ENABLED=1` on the worldserver, with native
evidence enabled, to opt into a once-per-minute observation loop. It requests
current delivery opportunities, rotates through at most 20 candidates, resolves
the selected pair within a bounded 1200-player scan, and publishes one native
site observation. Both current sessions and the outstanding obligation are
revalidated. Missing bindings, absent actors and transport failures fail closed.
The default is disabled; this flag does not enable model choices or travel.

`POST /living-world/native/meeting-sites` journals exact coordinates and an
immutable event identity. It requires native authentication, current enrolled
actors, observations no older than five seconds, an outstanding produced item,
and no protected participant reservations. New observations are rate-limited
per supplier. Duplicate acknowledgement never renews freshness. Historical reads
check the stored hash and actor identity; they are not current execution authority.
The journal stores bounded structured facts, not private chats or prompts.

Publisher and discovery tests cover opt-in behavior, changed boots, exact actor
resolution, duplicate/late callbacks and timeouts. Isolated database tests cover
concurrent deduplication, fractional-coordinate preservation, rate limits and
immutable historical retry. These tests do not certify live movement or transfer.
After a site acknowledgement, the observer requests
`POST /living-world/native/meeting-plans` with only its event ID. Migration
`036_meeting_plan.sql` stores an immutable scope reconstructed from that event,
with a 60-second planning lifetime and one active plan per produced obligation.
Concurrent requests reuse the same plan; retries never renew its clock. A fresh
site may replace an expired draft only if no agreement was started. Historical
plans remain stored, and started agreements require explicit reconciliation.
The endpoint rechecks current actors, owed output, demand and reservations.
Plans are not participant reservations or native consent. Their `current` state
describes planning lifetime only, not fresh path or actor readiness.

Set `LIVING_WORLD_MEETING_CHOICES_SOURCE=discovered` with the existing enable flag
and bounded deadline to evaluate discovered plans instead of a configured trial.
Each serialized 15-second tick samples at most 20 eligible plans and evaluates at
most two participant decisions. Already claimed decisions, including uncertain
pending calls, are not rescheduled. Expired, superseded, protected or stale plans
fail revalidation before and after inference. Both actors remain independent;
the shared budget, 600-token ceiling and 15-second model timeout still apply.
Default mode remains `configured`, and the worker remains disabled by default.
This creates model intent only: dynamic native agreement/trip authorization and
repeat-trip execution remain unfinished.

The coordinator reads `POST /living-world/native/meeting-plans/intent` with only
`commitment_id`. The endpoint reconstructs scope from the immutable plan rather
than accepting caller-provided actors or coordinates, and reuses the full choice
reader's current session, obligation, reservation, context and integrity checks.
It returns both independent decisions and an expiry capped by both the plan and
the decisions. `both_chose_meet` reports intention only; `command_authorized` stays
false and fresh native offers are still required. Missing, stale, foreign-cohort
or corrupted plans/decisions cannot supply an executable scope. This read makes
no provider calls and does not claim a native permit or send commands.

### Native per-meeting capabilities

`InstallRendezvousPermit(peer, operation_id, spawn_id, expires_ms)` is an internal
server-Lua binding, disabled unless `AI_MMO_DYNAMIC_MEETINGS_ENABLED=1` and native
evidence is enabled. The trusted coordinator must verify the durable plan, current
enrolled sessions, independent model choices and released prior obligations before
calling it. It is not a client command or a model-callable tool. Keep this flag off
until that coordinator is integrated and verified.

The binding checks both current player objects, same-map/faction-compatible site,
native availability and the load gate. It grants a fixed capability for at most
five minutes; it does not move either player, bypass native offers or transfer
items. A new grant claims `ai-mmo-meeting-permit-<UUID>.once` before changing scope.
Never delete these markers: a restart cannot re-grant an uncertain operation.
Exact in-process retries do not renew expiry or reset cancellation. Active scopes
cannot be replaced; expired scopes can be replaced only when neither actor still
has a rendezvous target and native eligibility passes. The registry is bounded to
2000 actor entries and retains expired scope for terminal observation/cancellation.

After a new grant, older dynamic and configured commands no longer match that
actor's scope. Expiry or disabling the dynamic gate blocks execution, while terminal
observation remains possible. Parser/lifecycle tests cover exact body identity,
duplicate requests, changed terms, expiry, failed durable claims and restart fencing.
They do not certify native movement, server-Lua coordinator authorization or delivery.

### Scheduling the configured opportunity

The sidecar can schedule both independent evaluations automatically for one exact
scope. A discovered plan and its independently journaled choices retain a bounded
five-minute execution window, matching the native travel lease; expiry still
revokes the permit and never implies arrival. Set `LIVING_WORLD_MEETING_CHOICES_ENABLED=1` and
`LIVING_WORLD_MEETING_CHOICES_DEADLINE_UNIX` to a future Unix-seconds deadline no
more than one hour away. The default is disabled. The worker runs a serialized
tick every 15 seconds, rechecking current eligibility before each evaluation.
Complete, pending and expired durable claims are never reevaluated by that worker;
database claims also prevent duplicate inference across process restarts and
overlapping workers. It stops after handling both actors or reaching the deadline.
Each model call retains the existing shared budget, 600-token limit and 15-second
timeout. Deadline expiry during inference defers instead of authorizing work.
No raw prompts or errors are logged. This schedules choices only: it neither
discovers a meeting nor creates a manifest, reservation, resource or native offer.

After both native targets install atomically, the pair installer clears only
those two actors' pre-existing AI delays. This is targeted session hydration:
it does not accelerate the remaining population, bypass activity/load gates,
force movement, or treat a fresh diagnostic snapshot as gameplay progress.

For a **new** scoped trial, the native controller supports
`AI_MMO_RENDEZVOUS_DECISION_SOURCE=model` with `decision_source: "model"` in its
private manifest. This mode ignores operator-written decision booleans and reads
both independently journaled choices through the authenticated, read-only
`POST /living-world/native/rendezvous/choices` route, sending the exact configured
scope. Use the opt-in worker or evaluate each participant with the CLI above
before the choices expire.
The reader rechecks scope, input-context hash, result integrity, current sessions,
outstanding obligation and absence of reservations or an existing proposal.
It does not invoke a provider, renew choices, reserve actors or issue commands.

Only two fresh `meet` choices advance to the existing native readiness and
bilateral offer/acceptance flow. Decline/defer stops this trial without claiming
an execution marker. Missing choices wait until the trial deadline; duplicate
callbacks cannot dispatch twice. Cached responses are bound to the exact manifest
text and their original expiry. Both actors are re-resolved before native work.
Leave this mode unset for existing explicit operator trials; do not modify or
rearm consumed manifests or markers. Server and Lua tests use doubles and do not
certify travel or real delivery. Live activation requires deploying both sides.

The authenticated Inspector's per-soul **Inspect meeting choices** control reads
at most three recent journal records. It distinguishes pending, complete and
expired intent, checks result hashes and timestamps, and reports rejected records
separately. Unavailable storage is not presented as no activity. It exposes only
bounded decisions and dates, not prompts, context hashes or private terms. This
operator view is not soul memory, native consent, travel or delivery evidence.

### Live travel capacity gate

The first lossless live trial reached bilateral acceptance and native dispatch,
then recorded both legs stalled without meaningful travel. The observed world
tick maximum was 344 ms, above the existing 200 ms meeting-activity guard. Native
failure receipts reconciled the meeting to failed; the crafted-item obligation
remained produced and undelivered. This is verified failure handling, not a
successful meeting or delivery, and the sampled load is not proof of every
possible movement failure cause.

Readiness now shares execution's load policy: a nonzero tick sample no greater
than 200 ms is required before offering or installing a meeting target. Under
load the controller waits without claiming its one-shot attempt. Execution still
rechecks capacity; a later load spike may stall an admitted leg. No old operation
is rearmed, no inventory is injected and no load threshold is raised. The native
header change requires a rebuilt runtime; parser tests alone do not deploy it.

### Lossless persisted offers

Migration `033_rendezvous_lossless_evidence.sql` adds an exact-text companion to
the queryable native event JSON. New rendezvous offers hash and persist the same
serialized payload; their authoritative reader uses that text and retains all
identity, timestamp and hash checks. MySQL JSON rendering can round native double
coordinates even after correct transport serialization. Historical rows are not
backfilled: already-rounded evidence must continue to fail closed, not gain new
authority. Apply the migration before deploying the updated reader.

The isolated rendezvous database test includes a fractional-coordinate offer
round trip and duplicate acknowledgement. This is not a completed live agreement.
Migration `034_lossless_commitment_terms.sql` preserves proposal text too. Native
meeting results use the exact event-text column, including duplicate, failure,
handoff and historical memory reads. Operation journals contain integer IDs and
versions, not meeting coordinates. Existing records are not rewritten and an
invalid historical hash remains a rejection, never an excuse to replay work.

The isolated database suite now uses fractional coordinates throughout proposal,
bilateral acceptance, concurrent dispatch, results, handoff, downstream trade
issuance and historical meeting recall. Its separate failure/restart branch
verifies terminal-only reservation release and preservation of the undelivered
craft obligation. Both branches passed, including 20-way duplicate races. These
are synthetic database fixtures, not native travel or item-transfer proof. The
updated typecheck and 200 community/health/migration tests also passed.

Directed whispers also load pair-scoped, historical meeting observations after a
verified reservation handoff. The reader checks the proposal, dispatch, handoff
and native-result hashes and links, both accepted participants, current partner
mapping, and the native co-presence result at the historical handoff time. A
restart does not erase a valid dated experience. Missing, corrupt or mismatched
evidence produces no memory.

The prompt receives only the dated meeting and proposed item/quantity. It does
not receive coordinates, operation IDs, private reserves or another soul's
thoughts. It explicitly separates meeting from delivery, payment and current
activity. No public-chat path consumes these private records.

`sidecar/src/living-world/meeting-outcome-memory.test.ts` covers historical recall,
foreign participants, hash/link corruption, nonconsent, future/stale receipts,
actors not actually meeting, missing records and deduplication. These tests do
not certify live conversational recall or a completed trade.
