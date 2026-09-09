# Shared commitment persistence

## Grey creature objectives

The pinned native grind selector rejects non-XP targets before checking quest
need. This prevents higher-level bots from completing low-level kill quests even
after successfully travelling to the objective. The owned-quest target patch
allows a creature only when its entry matches an outstanding kill counter in the
bot's current incomplete, attributed, non-revoked quest. It does not admit player
targets, completed objectives, unrelated creatures or item-only objectives, and
retains native line-of-sight, group-distance and combat safety filters.

Run `python3 scripts/test-owned-quest-target.py` for the compiled regression
fragment. A successful native build is additionally required. Neither establishes
gameplay completion: verify target selection, combat, real quest credit, each
participant's contribution and final fulfillment separately. Prior trials that
reached the objective but earned no credit remain unsuccessful evidence; never
relabel them after deploying a target-selection fix.

## Native objective read-back

The tracked `mod-playerbots-objective-snapshot.patch` adds the read-only
`objective` diagnostic to the existing native command surface. Snapshots are
captured on the AI update thread at most once per second, stored behind a mutex,
bounded to 4096 actors and removed when their AI is destroyed. Diagnostic readers
never traverse a live RPG variant or force an action/activity check.

The snapshot reports the selected quest, objective index, target availability and
distance, movement/combat, RPG/follow strategies, stuck attempts and native group
summoning policy. No names, chat, inventory, exact coordinates or new commands are
included. `parseNativeObjective` rejects malformed/duplicate/oversized responses
and cached state older than five seconds, including native clock wrap. A selected
quest is not proof of progress or completion. Integrating this into the live
commitment observer and Inspector still requires a verified native build.

## Same-map rendezvous trial

Native `AcceptInvitationAction` can teleport the invited bot when
`AiPlayerbot.SummonWhenGroup` is enabled. Setup now pins it to zero, Compose
overrides existing installations with `AC_AI_PLAYERBOT_SUMMON_WHEN_GROUP=0`, and
rendezvous selection refuses to run without that explicit environment override.
Restart the native process after changing this policy; a config file alone is
not evidence of the running setting. The first remote trial had auto-summoning
enabled and cannot certify normal travel, even though native grouping succeeded.
Retain its records as disqualified transport evidence, not successful rendezvous.

`LIVING_WORLD_QUEST_RENDEZVOUS_ENABLED=1` requires native evidence and quest-focus
mode on both services. It keeps the existing explicit cohort, reviewed quest-ID
list and consumed one-pair trial UUID. Discovery considers at most 50 enrolled
actors, with at most 32 candidates and 12 comparisons each tick. No population
expansion, teleport, quest grant, currency change or automatic trial rearming is
performed.

The durable terms explicitly record `rendezvous: quest_objective`; ordinary
agreements retain their proximity requirement. Remote participants must already
hold the common quest, be available bots of the same team/map/instance/phase, and
have a reviewed objective POI on that map. After both accept, the existing native
invitation and group observation precede normal Playerbot quest-focus commands.
Travel progress may be recorded while separated; group formation or movement is
not fulfillment. Fresh nearby native completion is still required, and the
observer keeps waiting if both receive credit while still apart.

This is a capped actuator trial, not general social planning or a successful
cooperative-run certificate. Native command acknowledgement, purposeful travel,
arrival, meaningful contribution and cross-session recall must be verified live.
Cross-map rendezvous, transport planning and focused-command cancellation remain
outside this first native path and are not silently emulated.

## Executable-quest selection and terminal credit

Quest-focus trials now require `LIVING_WORLD_QUEST_FOCUS_IDS`, an explicit list of
at most 16 individually reviewed quest IDs. Empty denies all focus commands.
The native catalog additionally rejects starter-item, item-collection, player-kill,
gameobject and malformed/empty objectives. This is a bounded first actuator path,
not a declaration that every creature-credit quest is combat: scripted rescues
can have creature credit too. Review native quest behavior before adding an ID.

When focus mode is enabled, pairing scans past unsupported shared quests instead
of consuming its one attempt on the first common quest. Execution rechecks the
catalog before sending commands. Observation-only recovery remains available for
older commitments and does not gain command authority from this list.

The focus observer samples for up to 14 minutes within the original deadline.
When both quests show native completion, it takes a new snapshot after journaling
progress and submits a `fulfill` receipt. Changed actors/group/credit or a failed
request cannot fabricate success. This proves shared quest credit only; meaningful
individual contribution, command read-back and client-visible teamwork still need
separate live evidence before closing the community acceptance gate.

## Bounded overdue abandonment

`LIVING_WORLD_QUEST_ABANDON_TRIAL_ID` is empty by default. An explicit commitment
UUID enables only that overdue native quest reservation, with quest-focus mode
disabled. The native adapter requires the original two-bot group, current body
sessions, both quests incomplete, living noncombat actors, no pending invitation,
and confirmed absence of a persistent quest-focus claim. Filesystem uncertainty
does not count as absence. It never deletes or rearms existing trial claims.

Before leaving the group, it commits an `uncertain` event and claims one native
removal attempt. It then observes both actors ungrouped with no pending invites.
Only a dedicated `overdue_unfocused_group_released` receipt, matched to the prior
native start and prepared uncertainty journal, can transition to failed and free
reservations. This is failed cooperation, not failed/completed quests or credit.
No quest, inventory or currency is removed. Failure or ambiguity at any step
retains reservations; the trial will not replay removal after restart.

Run `lua5.2 lua/tests/quest_abandonment_test.lua`, the sidecar tests and isolated
commitment database harness before enabling it. Deploy compatible sidecar and
native scripts first; set the same exact UUID privately for both services. Check
the live group, focus claim and human sessions before a controlled native restart.
After the single trial, verify failed journal, two released reservations and
native ungrouped actors, then unset the trial UUID. This does not certify general
timeout recovery, focused-command cancellation or automatic replanning.

## Participant recall checkpoint

Directed Playerbot whispers now load up to three durable agreements shared with
the mapped whisper partner, requiring both participants' acceptance. The reader
validates proposal hashes and returns structured terms and dated record state,
not raw chat, other participants' memories, or the operator Inspector projection.
Public channels and nonparticipants receive none of this context. Records are
reloaded on each conversation rather than cached across restarts.

An executing or overdue record is explicitly not current gameplay evidence;
fulfillment is not individual contribution proof. Proposed work is not recalled
as collaboration. This does not yet provide human-facing self-activity recall,
native objective progress in conversation, certified failure/replanning, or full
three-tier memory. The shared quest, dungeon, raid, economy and 24-hour acceptance
gates in the community outcome scope remain open.

Tests: `bun test src/living-world/commitment-memory.test.ts` and the isolated
commitment database harness exercise malformed records, identity and acceptance
boundaries, timestamps, and unmapped whisper recipients.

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
relogin rejection using a synthetic producer. HTTP ingest and native session
tracking are described below. Offline expiry, certified failure reconciliation,
a quest-evidence emitter and measured group execution still need wiring.

## Native session and ingest integration

Migration `028_native_actor_sessions.sql` persists one runtime boot and per-soul
session generations/sequence numbers. The Lua `09_native_sessions.lua` reporter
uses a fresh runtime UUID, login/logout events and bounded cached-mapping samples.
It excludes humans and unenrolled actors, keeps at most 50 pending observations,
allows one HTTP request in flight, retains newer logout/relogin observations over
older callbacks, and uses bounded exponential backoff. Native Linux runtime UUID
support is required; missing UUID support leaves the reporter disabled.

Enable `LIVING_WORLD_NATIVE_EVIDENCE_ENABLED=1` only after deploying the compatible
sidecar, applying migrations through 028, and selecting an explicit 1–50 soul
`LIVING_WORLD_COHORT` with `LIVING_WORLD_ENABLED=1`. The overlay forwards the
evidence flag and cohort to both services. Execution remains off. Do not run the
runtime setup installer over a tuned deployment just to change these settings.

Authenticated routes under `/living-world` now support `/native/boot`,
`/native/session`, `/native/quest-evidence`, `/commitments/propose`, and
`/commitments/transition`. These routes store observations/plans only; none issue
native commands. They have a separate default-off gate and 16-KiB body limit.
The authority adapter resolves current boot/generation from the stored native
registry. Session observations expire after 30 seconds; absence is unknown, not
proof of offline state or completed work. Retired boots and reordered observations
cannot restore old sessions. Confirmed database deadlocks retry at most twice;
uncertain commits or external effects are never automatically replayed.

Verification includes route/authentication tests, native-session transition tests,
the isolated database harness and `lua/tests/native_sessions_test.lua`. The
database harness exercises the actual ingest-to-commitment route with a synthetic
producer and verifies logout, relog, retired boots, duplicate samples, and old-
generation rejection. This is integration evidence, not live quest certification.

## Native shared-quest opportunities

With `LIVING_WORLD_QUEST_OPPORTUNITIES_ENABLED=1`, the additional Lua reporter
examines bounded cached mappings/nearby actors and reuses `quest_pairing` to find
two currently eligible enrolled bots with the same incomplete quest. It sends
at most one proposal per runtime boot, with at most three attempts sharing the
same ID, snapshot and deadline. Missing/uncertain responses do not mint another
proposal. It never records consent or sends a native invitation.

`POST /living-world/native/quest-opportunity` derives the exact proposal and term
hash, persists native evidence, and checks the current session registry before
creating the commitment. Invalid or stale actors cannot create a valid proposal.
The evidence insert and proposal creation are separate transactions; orphaned
evidence is possible on a failed authority check and is not reserved work.

Tests cover stable retry identity, no inferred consent, source-field restrictions,
Lua retry bounds, and authenticated/gated routes. The isolated database harness
verifies that a native opportunity becomes one durable proposed commitment with
zero accepted participants and zero reservations. Native consent, invitations,
observed group progress and outcomes are still separate unfinished steps.

## Private Inspector commitment projection

`GET /inspector/api/commitments?hours=24&limit=100` requires the private sidecar
token. It returns up to 500 recently updated commitments with their recorded
state, version, deadline, participant count, accepted count and reservations.
It does not return raw proposals, chat, body identifiers or native positions.
Responses disable caching. Missing storage returns 503 and `available: false`,
not a fabricated empty result. The `truncated` flag identifies capped samples.

This is an operator API and Inspector panel, not a soul memory input.
Its update-window sample is not a realm-wide completion denominator, and even
`fulfilled` does not independently certify contribution, loot or a dungeon clear.

## Invitation uncertainty barrier

After both explicit acceptances, a `dispatch` transition moves the commitment to
`indeterminate` and retains both actor reservations before any native invitation.
It requires fresh same-quest, nearby, ungrouped native evidence. A deadline or
cancellation cannot release that in-flight work; a new dispatch is rejected.
An exact retry returns `duplicate: true`, which must never authorize another send.
Native evidence of a shared group can subsequently record `start` (observation,
not another command). Failure reconciliation remains uncertified and fails closed.

The database tests cover lost acknowledgements, process restart, duplicate/new-ID
redispatch attempts, expired deadlines and retained reservations. This barrier is
not a dispatch worker: the native adapter must still enforce a persistent send-once
claim, revalidate actors immediately before sending, and reconcile native results.

## Bounded native cooperation adapter

`LIVING_WORLD_QUEST_COOPERATION_ENABLED=1` opts the existing native cohort into
the common-quest assistance policy. Both bots must already hold the same incomplete
quest, remain nearby, ungrouped and natively eligible, and keep their original
body/session generation. Each bot separately records acceptance of those exact
terms. This is deterministic policy consent, not LLM deliberation or human consent.

After both acceptances, the adapter persists `dispatch`, requires its fresh
nonduplicate acknowledgement, atomically claims a UUID-scoped directory on the
persistent logs mount, revalidates both actors, and calls `GroupInvite` once.
It does not force group acceptance, change a master, or issue follow commands.
Missing/ambiguous responses stop without retrying; reservations can remain held
until native reconciliation is implemented. A queued invitation is not a group,
progress or completion receipt. A bounded two-minute observer records `start`
only after the same two native bots share the actual two-member group, original
leader, nearby location, generations and incomplete quest. It reports unconfirmed
otherwise, without releasing uncertain reservations or sending another invitation.
The flag remains default-off and should not be enabled for unattended play yet.
Failure reconciliation and contribution tracking remain required before this
adapter is certified.

Activation also requires an operator-selected `LIVING_WORLD_QUEST_TRIAL_ID` UUID.
Its persistent marker is consumed before the first acceptance and caps the whole
trial across server restarts. Missing, invalid or consumed IDs fail closed. Never
remove that marker to replay an uncertain run; inspect/reconcile its commitment.

## First native group trial: execution boundary

The first capped trial produced a native two-member group and a durable
`executing` commitment (version 4), with two accepted participants and two held
reservations. Native logs separately recorded the proposal, queued invitation and
observed group; the operator Inspector API agreed with the persistent journal.
This verifies proposal → policy acceptance → native invitation → group formation.

The selected quest was 12512, *Leave No One Behind*. Subsequent saved character
records showed both participants still incomplete with zero objective counters.
Saved records can lag the live world; they do not certify continuous inactivity.
They also provide no basis for claiming completion or shared contribution.

Inspection of the pinned native implementation found `StartRpgDoQuestAction`
sets `rpgInfo.ChangeToDoQuest`, while `NewRpgDoQuestAction::DoIncompleteQuest`
travels to quest POIs and relies on grinding/looting for credit. Those handlers do
not by themselves establish support for the rescue interactions in this quest.
The trial's adapter revision sent neither this quest-focus command nor a shared
execution plan. Group formation alone did not direct the participants' work.

Remaining execution work:

- Bind each accepted quest to a supported native objective/action and read back
  the actual active objective. Do not treat a parsed command as completion.
- Record baseline and subsequent quest-objective credit, native group identity,
  actor generations and contribution evidence; distinguish saved from live data.
- Detect unsupported interactions, stalled progress and changed groups. Reconcile
  held reservations before abandoning/replanning; do not rearm consumed trials.
- Record participant-safe outcome memory and expose progress/failure in Inspector.

No quest-completion, dungeon, economy or overall community acceptance gate was
closed by this trial.

## Quest-focus and credit-observation extension

The separate default-off `LIVING_WORLD_QUEST_EXECUTION_TRIAL_ENABLED` gate enables
a one-shot quest-focus adapter after the durable shared-group acknowledgement.
It resolves native creature/gameobject objective entries, verifies the original
actors and group, and persists a baseline `progress` event before sending fixed
self-directed `nc +new rpg` and `rpg do quest <numeric-id>` commands. A persistent
commitment-specific marker prevents replay across boots. No model text is executed.

The adapter observes at most ten further samples, thirty seconds apart, checking
session generation, group membership, proximity and deadline each time. These are
native creature/gameobject quest-credit counts; item-only objectives are not yet
supported. Progress stays `executing`, including when both quest states become
complete. Neither native quest credit nor a self-whisper proves individual
contribution, command acknowledgement or successful gameplay certification.

This extension is not enabled for the original consumed live trial. Safe resumption
of existing commitments, native focus read-back, stalled-action reconciliation,
participant contribution and memory projection remain unfinished. No trial marker
should be deleted to run this code against an old invitation again.

## Observation-only recovery after a native restart

Production policy disables automatic Lua reload. ALE reload erases every timed
event and rebuilds in-memory soul caches and session registration. Copying a Lua
file into a mounted directory is therefore not a verified deployment, and repeated
hot reloads can interrupt recovery before it produces a terminal observation.
Apply Lua releases with an explicit controlled worldserver restart, preserving
operator overlays and consumed command claims. Verify fresh native session
registration and durable recovery receipts afterward. Do not redeploy Lua during
an observation window merely to poll or add instrumentation. Existing running
containers require a controlled recreation to adopt the no-auto-reload policy;
updating the policy file alone does not change their environment.

The authenticated `GET /living-world/native/quest-recovery` endpoint accepts the
current native `boot_id` and an enrolled `soul_id`. It returns at most one existing
executing commitment whose two accepted reservations, original body mappings,
native group receipt and fresh current sessions still agree. The receipt hash is
checked. Missing/stale authority returns a conflict, not a guessed recovery plan.
Responses are private and non-cacheable; `command_authorized` is always false.

The native recovery adapter observes one prior-boot commitment, using the exact
original group ID, leader, members and current session generations. It does not
race a current-boot execution adapter. An overdue deadline is reported and may
still be observed; it is never extended into new command authority. Recovery
records a new baseline and a bounded five-minute credit window, without invoking
invitations, quest-focus commands or persistent command-claim creation. Lost or
changed groups fail closed with reservations retained pending reconciliation.

At the end of the bounded recovery window, a freshly revalidated original pair
that has not fulfilled the agreement is transitioned to `indeterminate`. Both
the ten-sample cap and a five-minute wall-clock deadline bound the window; a
delayed game timer closes it on the next valid callback, not ten callbacks later.
This is not a guarantee of timely execution while the native event loop is stalled.

The observation-only adapter claims its per-boot slot only after validating a
fresh actor/group baseline, immediately before the first asynchronous evidence
write. Failed preflight may be observed again without commands or writes. Once
dispatch begins, failures retain the claim to avoid duplicate journal work.
Command-mode attempts retain their original one-shot behavior. This fixes a
startup mismatch permanently consuming observation capacity; it does not prove
successful recovery or relax identity and group checks.

If fresh native observation finds an original participant's quest absent,
observation-only recovery records `uncertain` rather than claiming progress or
completion. This applies at baseline or during monitoring and still requires
the original group, current actor identities and session generations. It retains
reservations and never grants, accepts, abandons or replays a quest. Command-mode
execution continues to reject an absent quest. Persisted database quest status
alone is diagnostic, not sufficient evidence for this transition.

Both reservations remain held for reconciliation. The transition does not renew the
execution lease, extend the deadline, release the group or replay commands. If
identity/group validation or persistence fails, no settlement is claimed. The
Inspector and participant commitment recall can then distinguish uncertain work
from an agreement that is still executing.

This recovers observation, not successful execution, failure settlement or full
memory integration. It does not certify progress that happened while observation
was down.

## Inspector progress panel

### Native bot-only party leader trial

The quest-progress-window patch corrects the native five-minute POI stall check:
credit must increase relative to arrival, not merely be nonzero. Each new visit
captures a fresh baseline for kill/gameobject and item counters. Unchanged or
decreased credit follows the existing low-priority/idle path; it does not release
shared reservations or certify failure settlement. The patch requires a native
rebuild. `scripts/test-quest-progress-window.py` compiles the actual patch fragments
and tests counter changes, revisits and invalid indices with sanitizers. These
synthetic checks do not certify a live cooperative quest.

The pinned master-selection code prefers humans and otherwise returns no master
for ordinary bot-only parties. The optional bot-party-leader patch permits one
exact `AI_MMO_BOT_PARTY_LEADER_GUID` supplied in the worldserver environment.
Unset or nonmatching values preserve upstream behavior. No public example embeds
an operator's character identity. Configure this only through a private overlay.

The trial applies only to fully online, bot-only parties of two to five members,
excluding raids, LFG and battlegrounds. The leader never follows itself, and human
master selection remains ahead of this fallback. Changing the selected GUID
requires a worldserver restart. This is native leadership support, not consent,
quest dispatch, cancellation, dungeon certification or proof of collaboration.
No existing consumed quest trial is rearmed by installing the patch.

Followers revalidate trial-owned leadership before each group update. A lost,
dead, offline or ineligible leader releases that ownership and follow strategy;
an unchanged valid leader does not repeatedly reset strategies or send greetings.

When a native trial leader is configured, the Lua quest-pair selector requires
that same body to initiate the invitation. Reverse pairs and malformed leader
configuration are rejected, so discovery order cannot silently choose a different
leader. With no leader opt-in, existing read-only pair discovery is unchanged.
External master assignments relinquish trial ownership. Run
`python3 scripts/test-bot-party-leader.py` to compile and exercise the patch
fragments against disabled, exact-identity, membership and lifecycle fixtures.
These tests are not native gameplay certification.

### Cancellation boundary (settlement not yet wired)

The optional quest-ownership native patch accepts a suffix
`rpg do quest <quest-id> @<commitment-uuid>` only from the bot itself. It stores
attribution in that particular native quest objective, not in a separate sticky
bot field. Replacing the objective, including selecting the same quest through
an ordinary command, clears attribution. Malformed or externally supplied tags
are rejected before mutation. Existing untagged dispatch is unchanged.

Native objective inspection distinguishes an older runtime with unavailable
ownership from an observed unowned objective. Upgrade the sidecar parser before
the native producer: older strict parsers reject the additional snapshot field.
The Lua execution trial now sends tagged commands for newly authorized work;
existing consumed claims are not replayed. Attribution does not
acknowledge cancellation, drain queued commands or release reservations. Legacy
untagged work cannot be retrospectively assigned to a commitment. Run
`python3 scripts/test-quest-ownership.py` for parsing/replacement boundary tests.

The cancellation validator in `sidecar/src/living-world/quest-cancellation.ts`
requires an exact cancellation/commitment/version/boot/body/generation/quest/group
match, a request lifetime of at most 30 seconds and a native acknowledgement at
most five seconds old. A successful acknowledgement requires zero selected quest
and either zero pending focus commands or native revocation of all tagged focus
execution for that commitment. Protected actors, changed objectives/groups,
chat prose and stale acknowledgements fail closed.

The native cancellation patch adds a self-directed action under the existing
`rpg do quest` command. Its parameter is `cancel`, followed by cancellation UUID,
commitment UUID, boot UUID, expected version, soul ID, body GUID, generation,
quest ID, group ID, issued milliseconds and expiry milliseconds. This internal
protocol is for a trusted bridge, not a public player command. It validates the
native body/group and protected state before clearing only the owned objective.
It does not abandon a quest, change credit, reset the AI or remove group members.

An AI-lifetime ledger retains up to 128 immutable operations and never evicts
revoked commitment IDs. Repeated operations cannot mutate twice; changed reuse
is rejected. Delayed tagged focus checks revocation before execution. Ordinary
RPG resets preserve this ledger; a new AI lifetime has no prior queued events.
Capacity exhaustion fails closed. The fixed read-only `questcancellation` verb
returns an immutable AI-thread snapshot; the transport shares the objective
reader's four-request, one-second, 1,024-byte limits. Reading again does not refresh
the acknowledgement timestamp or establish durable settlement.

Run `python3 scripts/test-native-quest-cancellation.py` for parser, ownership,
replay and capacity faults. Remote Lua tests cover tagged dispatch without
replaying consumed claims; sidecar tests cover acknowledgement identity, expiry
and bounded transport. These are not live cancellation certification.

Durable intent issuance is available through the authenticated native route
`POST /living-world/native/quest-cancellation-intent`, gated by an exact
`LIVING_WORLD_QUEST_CANCELLATION_TRIAL_ID` (empty by default). The request contains
cancellation UUID, commitment UUID, boot UUID, soul ID and expected version.
Issuance requires overdue indeterminate work, fresh observed native ownership,
unchanged terms, both current sessions and held reservations. It journals the
30-second intent before returning command authority. Duplicate IDs return the
original intent without renewed command authority, and a distinct ID cannot
create another lease for the same actor/version. Issuance never releases a group
or reservation and never transmits a native command.

`sidecar/scripts/test-quest-cancellation-db.ts` runs only in an explicitly named
isolated schema. It covers concurrent duplicates, competing IDs, changed versions,
unowned objectives, restart/expiry and retained reservations with synthetic native
fixtures. It is not live native cancellation evidence.

The same exact opt-in also enables `15_quest_cancellation.lua`. For one two-bot
commitment it claims a persistent marker, requests a durable intent, validates the
returned identity/lease, sends one self-directed cancellation and requests capture
of its native acknowledgement. Participants are processed sequentially, with fresh
session/group checks and bounded acknowledgement polling. Unknown sends are never
resent and consumed claims are never removed. Empty configuration registers no
work. Do not combine this with the separate unfocused abandonment trial.

`POST /living-world/native/quest-cancellation-ack` accepts the original request plus
an acknowledgement UUID, not a client-supplied receipt. It reads the fixed native
snapshot, validates it against the immutable issued intent, rechecks current
terms/session/reservation/version and journals the acknowledgement. Duplicate
responses retain their original observation timestamp and never grant group or
reservation release. Tests exercise 20 concurrent intent duplicates and 20
acknowledgement duplicates, remapping during observation, refusals and stale reuse.
`lua/tests/quest_cancellation_test.lua` covers command ordering, expiry, identity
changes, bounded polling and unchanged groups. These are synthetic boundary tests,
not a certified live cancellation run.

Controlled reservation settlement is implemented behind the separate default-off
`LIVING_WORLD_QUEST_RELEASE_TRIAL_ENABLED=0` flag. It requires the exact cancellation
trial UUID and both distinct journaled acknowledgements. The bridge persists
preparation evidence before one group-removal attempt, then observes both actors
ungrouped. The backend checks participant coverage, immutable receipts, fresh native
revocation state, current sessions and version before atomically failing the
commitment and releasing reservations. Uncertain effects are never replayed.

Both runtime Compose templates forward these settings to the bridge and sidecar.
Keep release disabled until a capped, genuinely tagged native trial is ready;
installing the Lua file requires an operator-controlled worldserver restart when
hot reload is disabled. Preserve existing private overlays and consumed claims.
Never infer cancellation from an unrelated idle snapshot or rearm an old focus
claim. Cancellation is not task completion. The Lua and isolated database tests
use synthetic native evidence; live cancellation and group release are not certified.

The private Inspector now displays shared commitment state, acceptances, held
reservations, overdue work and the latest journal-linked native credit observation.
It verifies the source receipt's hash before projecting quest status and objective
counts; raw bodies, sessions, positions and chat are not returned. Missing or invalid
progress is shown as unavailable, not as zero credit or successful completion.
Samples retain their observation timestamp and explicitly disclaim contribution
certification. The update-window result is capped and is not a realm-wide success rate.

Pair-scoped whisper recall now includes the soul's own last journal-linked native
quest credit. It checks both journal and evidence hashes, matching terms, versions,
participants and observation time. Partner counters, body/session IDs and raw
operator evidence are excluded. Missing or invalid evidence stays unknown while
the dated agreement remains available. This uses durable records across sessions;
it is not a full three-tier memory implementation or proof of natural in-game recall.

Unit/DOM-renderer tests, isolated database projection tests and a synthetic browser
check cover the panel. Browser fixtures are not evidence of live quest outcomes.

### Restart resumption (default off)

Native registration can request `/living-world/native/cohort?boot_id=...` for
bounded mapping hints from the authenticated sidecar. Hints include only configured
cohort bodies and are tied to the current boot. They prioritize at most two
concurrent lookups without registering a session or granting command authority.
The reporter still verifies a live bot and resolves its mapping before reporting
it. Hints refresh after a minute; unavailable hints fall back to bounded scanning.

`LIVING_WORLD_QUEST_RESUME_TRIAL_ID` selects one exact, unexpired commitment for
restart recovery. The recovery read remains observation-only. A separate `resume`
transition must journal new authority under the commitment lock before the Lua
bridge sends quest focus. It requires a prior native start in a different runtime,
the same two accepted bodies and group, current sessions and incomplete quest
credit. Terminal or unstarted work cannot reopen. One resume is allowed per
commitment/runtime; duplicate operations never authorize another send. Original
focus claims remain untouched; a new runtime-specific claim protects the sender.

Resumption cannot extend the original deadline or run alongside cancellation or
abandonment trials. Native identity, protection and group checks run again before
sending. A recorded resume is intent, not acknowledgement or completion. An
unknown send retains reservations; it must not be retried in the same runtime.
Focused Lua/TypeScript and isolated database tests cover this contract, including
20 concurrent duplicate requests. This does not certify live restart recovery.

### Read-only native objective endpoint details

`GET /inspector/api/native-objective/:soulId` requires the Inspector's existing
authentication. It resolves only an online, durably mapped body and sends the fixed
`objective` diagnostic verb. Caller-supplied commands, hosts and body IDs are not
forwarded. Responses omit body IDs and return sanitized failures without connection
details. Transport is capped at four concurrent reads, one second and 1,024 bytes.

Install the native snapshot patch and rebuild the worldserver before setting
`NATIVE_OBJECTIVE_ENABLED=1` in the sidecar environment. Keep the native command
server on the internal container network; never publish its unauthenticated port.
Host and port are operator configuration, not HTTP parameters. Existing installed
Compose overlays need these variables added explicitly; changing the template alone
does not update an installed runtime. Do not rerun full setup to update a live realm.

Each selected soul in the Inspector persona comparison has an explicit native
objective inspection button. It shows point-in-time quest/target/strategy facts,
sample age and a warning when group auto-summoning invalidates normal-travel
evidence. It does not poll every soul or certify task completion. Disabled,
unavailable and stale samples must not be interpreted as inactivity or success.

### Scheduler gates and cooperative stalls

`GET /inspector/api/native-activity/:soulId` uses the same authentication,
mapping and bounded internal transport, with only the fixed `activity` verb.
It requires the native activity diagnostics patch. It reports cached general,
party, travel and detailed-movement gates as allowed, blocked or unknown.
The existing native protocol has no capture timestamp, so freshness is explicitly
unknown. An allowed cached gate does not prove that an action ran. Unknown gates
do not mean blocked. This read neither changes scheduling nor authorizes commands.

The cooperative quest trial exposed owned objectives with no selected target or
movement while general activity was blocked. The pinned native scheduler can
throttle bot-only overworld parties and propagate a leader's inactivity to its
followers. This is a candidate execution blocker, not proof of the sole cause.
The next execution slice needs bounded, expiring activity admission tied to
validated commitment ownership, with load limits and revocation on settlement.
Do not globally force every bot active or extend a trial deadline to conceal it.
Shared quest completion, profession jobs, earned transactions, dungeon/raid
certification and full memory integration remain open acceptance gates.

### Bounded cooperative activity admission (not live certified)

The native quest-activity patch provides an opt-in two-body scheduling lease.
Configure `AI_MMO_QUEST_ACTIVITY_GUIDS` privately as exactly two distinct body IDs
separated by a comma, and set `LIVING_WORLD_QUEST_ACTIVITY_TRIAL_ID` to the exact
operator trial marker in `LIVING_WORLD_QUEST_TRIAL_ID` in the Lua runtime, not
the subsequently generated commitment ID. Admission is not sent during restart
resumption. Both settings are disabled when absent. Apply the patch
through the pinned runtime setup and rebuild before enabling a fresh trial;
never rerun setup or replay focus against an executing live trial.

After the existing durable execution transition and one-shot focus claim, Lua
sends one self-directed combined focus/admission command with the original
quest, group and deadline. Separate commands using the same native chat trigger
overwrite its single pending parameter before action execution. The atomic patch
therefore validates admission before selecting the owned objective, refuses to
displace another commitment and preserves objective progress on duplicates.
Native admission requires matching objective ownership, an incomplete quest and
the configured bot-only pair, no human master or protected content, and at most
15 minutes remaining. Duplicate requests cannot renew or resurrect admission.
Changing ownership/group, cancellation, completion, death or expiry revokes it
at the next native gate evaluation; normal gate caching can delay evaluation by
approximately five seconds. This is not a new permission to act after expiry.
Load above a 200 ms native update sample suppresses the override and retains
normal activity policy. Only general, party, RPG, travel and detailed movement
gates are overridden, never packet safety. No global population setting changes.

Header fault tests and Lua dispatch tests pass; patch application is checked
against the installed pinned source. A full integrated native build and fresh
live trial are still required. An accepted lease is not task progress or proof
of contribution, and cannot certify the remaining community scope.
