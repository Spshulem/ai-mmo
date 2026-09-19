# Continuous soul runtime: implementation plan

Status: foundation implementation in progress. Extends the parent plan and T01–T41, not a parallel runtime.

Migration 040 and the `/soul/life` internal route now implement the first C1
foundation: durable deduplicated events, ordered per-soul inbox delivery,
server-owned attention priority, versioned motivation and directional
relationship revisions, stale-decision rejection, bounded activity records,
refusal-context suppression and a redacted authenticated Inspector projection.
This is persistence and appraisal authority, not native plan enforcement or
gameplay certification. The parent task gates remain open until their complete
native and live acceptance criteria pass.

## Technical context and design gates

Reuse the existing TypeScript/Bun sidecar, SQL persistence, Lua event bridge and
pinned C++ Playerbots/AzerothCore runtime. No new agent framework or one-process-
per-soul deployment. A logical soul is persistent state plus bounded access to
shared model workers. Exact migration numbers are assigned at implementation.
The standalone skill templates and a project constitution were not found at
their expected locations; use the parent scope's structure and DA01–DA18 as the
design gate. BuildBetter customer context is unrelated and was not queried.

Public documentation contains no live identifiers, hostnames, addresses or
secrets. The existing PR lineage and unrelated local work are preserved.

## Ownership model

The soul chooses **why, what, with whom, for how long, and when to reconsider**.
The body executes **movement, combat, legal interaction, and already-approved
protocol steps**. Deterministic mechanics are necessary; deterministic lifetime
motivation is not. A model call for every swing or queue packet would add cost
and latency without supplying agency.

Native safety may stop an unsafe action, never choose an unrelated career or
social promise. Tool schemas constrain lawful execution, not the soul's universe
of aspirations. Free-form intentions must be grounded into supported primitives
before effects occur. Unsupported proposals produce discovery, an alternative,
a negotiated limitation or an explicit capability gap—not invented commands.

## One ongoing loop

```text
world events + social events + own outcomes + self-chosen review points
              ↓
durable per-soul inbox → fresh observations + three-tier memory
              ↓
LLM appraisal: what matters now? what changed? what do I want?
              ↓
motivation / relationship revisions + continue / inquire / propose / revise
              ↓
validated activity + agreements + bounded native execution authority
              ↓
actual execution and independently observed outcomes ──────→ inbox
```

The plan is not a timer that runs forever. A soul may choose “finish these five
quests,” but each completion remains an event and relevant new information can
interrupt. Conversely, continuing after each event does not require inventing a
new goal. Self-chosen review points can prompt reflection with no external event;
the soul can defer but cannot suppress required terminal/failure notifications.

## Motivation and appraisal

Replace a single authoritative `goal_text` with revisioned state: stable identity,
contextual preferences, open aspirations, active concerns, relationships,
commitments and current activity. Text goal fields become compatibility views.
Do not normalize everyone toward safety, leveling or the same play schedule.
Initial self-assessment uses existing persona/history and actual affordances;
each migration decision is recorded. Legacy goals are evidence to reconsider,
not instructions to obey permanently or erase blindly.

Appraisal can retain, add, revise, suspend or abandon aspirations and explain
which observed facts motivated that change. “Want better gear” can lead to
researching drops, finding friends, earning money, practicing PvP or doing
something enjoyable first. No global utility weights choose that path. Native
discovery supplies reachable facts, not a hidden activity director. Candidate
pages expose omissions and allow further discovery so a top-five list cannot
silently eliminate a soul's preferred approach.

Track uncertainty and conflicting evidence. A stale goal, absent program or
unknown current task must appear as such; combine durable plan state and current
native state rather than substituting “no measurable goal” for an existing plan.
Metaphorical emotions are revisable model state, not claims of consciousness.

## Attention and token control

All meaningful events enter an ordered durable inbox. Mechanics such as every
damage tick become summaries; semantic messages, corrections, promises, deaths,
terminal outcomes and changed parties retain identity and causality. Filtering
deduplicates facts; it does not decide what a soul wants.

One appraisal may consume a causally ordered burst. The soul may approve a
short-lived attention policy, e.g. summarize routine kills while doing the
accepted quest, but wake on a friend's message, completion or travel failure.
Mandatory terminal, cancellation and contradictory-outcome signals cannot be
muted. Bound policy lifetime, review deadlines and inbox age. Expiry schedules
appraisal, not an automatic new activity. Maintain a low-frequency fairness
sweep that detects forgotten events, missing plans and overdue reflection;
it enqueues attention without selecting behavior.

Persist refusals against opportunity + motivation revision + relevant evidence.
After declining an unchanged invitation, suppress periodic re-asking. Changed
goals, relevant social offers, meaningful new opportunity facts or an explicit
review deadline invalidate the refusal cache. Changing UUID or session alone
does not invent new information. Report suppressed and starved events separately.

Reserve shared model budget for human/social obligations and lifecycle recovery
before optional ambient speech/consolidation; reserve is capacity, not permission
to fabricate answers. At exhaustion, continue valid approved scope or wait safely,
record degraded responsiveness, and do not silently restore native autonomy.

Capacity must be measured, not promised. With 3,000 concurrently active souls,
one appraisal per soul per hour is 72,000 calls/day; one per ten minutes is
432,000. A $10/day ceiling allows at most $0.000139 or $0.000023 per call,
respectively, **before** chat, reflection, retries or discovery. These are budget
divisions, not provider price quotes. Measure input/output/cache tokens, actual
cost, review latency and active duty cycle before population promotion. Preserve
the cap; report an infeasible fidelity target rather than silently starving minds.
Never use involuntary sleep schedules to disguise a lower effective population.

## Execution and lifecycle

One foreground activity owner per soul; compatible background work needs explicit
resource/attention reservations. Approval is versioned and compiled into native
leases with allowed targets, transitions, expiry, cancellation and money/item
limits. Carry decision identity through delayed packets and callbacks. Reject
stale goal/motivation/plan versions and re-appraise changed facts.

For a selected match: eligibility → queue request → queue membership → invitation
→ entry → objectives → native end → result/reward reconciliation → reflection.
The accepted policy normally covers taking the corresponding queue pop; it does
not grant indefinite requeue. Different content, timeout, lost role, cancellation
or human request is an event. Reconcile unresolved attempts on startup before
retry; no permanent silent lock and no blind resend.

For group content: propose → independent member decisions → roles/time agreement
→ assembly → same-instance entry → execution → completion/failure → each member's
next choice. A shared activity has its own ID, not just a persistent group ID.
Social friendship may outlive the party; party membership is not a forever plan.
Staying, leaving, recruiting or running again requires individual decisions or
an already accepted finite commitment. Withdrawals cancel future permissions
at safe points and notify affected members without forcing social acceptance.

For quests: actual eligible targets, coherent batches, loot and reward evidence,
intermediate progress events, protected promises, and stopping/review conditions.
Native selection cannot substitute an unrelated quest when the target fails.
For twink play: a soul-selected level ceiling must cover XP sources and an
available XP-lock mechanism; if native support is unavailable, block the promise
rather than leveling accidentally or inventing an XP exemption.

## Genuine social coordination

Replace semantic regex-to-command authority with message events and typed
proposals. Separate speech delivery from proposal receipt and acceptance. Each
soul evaluates proposals with its own private history and obligations. The
coordinator records actual choices, never generates other souls' votes.

Maintain a scoped shared situation: visible targets, roles, health/resources,
known objectives and recent eligible callouts. Visibility derives from native
perception/group rules, not all-knowing database access or screenshot narration.
Leadership is limited by accepted delegation; a leader can direct an agreed pull
but cannot commit everyone to an unrelated raid or sale. Novel strategy changes
go through appraisal; approved immediate tactics execute natively.

Generate natural speech when information, coordination or relationship intent
warrants it. No chatter quota and no requirement to verbally narrate every move.
The same decision links a useful callout/proposal, its actual audience, accepted
assignments and action outcomes. Lack of a reply is not consent. Typed actions
remain separate from untrusted prose to preserve prompt-injection defenses.

## Memory, scrutiny and propagation

Working memory: current facts, activity, attention, recent conversation and shared
situation. Episodic memory: what happened, who witnessed it, commitments, decisions
and results. Long-term memory: provisional relationship beliefs, preferences,
skills and lessons with evidence and confidence. Retrieve all relevant layers
before appraisal; commit observed outcomes before reflecting.

Model scrutiny addresses conflict, high consequence and unfamiliar situations;
cheap native checks handle legality, freshness, duplicates and execution scope.
Consolidation cannot turn a desire, imagined dialogue or rumor into an event.
Corrections invalidate dependent beliefs and alert affected plans. Bound retained
raw content by privacy policy without deleting active financial/consent evidence.

Propagation is communication of scoped knowledge, not cloning minds. A shared
route, market observation or specialist suggestion carries provenance, audience,
age and uncertainty. Recipients decide whether to trust/use it. Reusable planning
skills/templates do not share private autobiographical memory, overwrite
personality or hold independent resource authority. Shared inference caches may
reuse immutable world facts, never impersonate independent soul decisions.

## Economy as ordinary life, not a separate population script

Use actual inventory, protected reagents, recipes, progression needs, affordability,
fees, reachable merchants/auctioneers, observed prices and posted requests.
The soul decides whether to gather, craft, consume, save, give, negotiate, vendor,
list or buy, and revisits that choice when supply, demand or its interests change.
Production and gathering need native receipts; listing needs custody, deposit
and price bounds; purchasing needs own demand, funds and delivery evidence.
Auction expiry and unsold stock prompt appraisal, not automatic relisting forever.
Counterparties choose independently; transaction idempotency and resource
reservations remain deterministic safeguards. No reset of existing market data.

## Delivery stages and dependency mapping

| Stage | Work and replacement | Parent tasks | Gate |
| --- | --- | --- | --- |
| C0 | Inventory every autonomous choice, event source and adapter; instrument ownership and absent transitions; baseline replay | T01–T04 | Action/event coverage matrix; no hidden native high-level paths in certified subset |
| C1 | Durable inbox, motivation/relationship versions, three-tier retrieval, appraisal, refusal reconsideration, budget and minimal Inspector | T05–T07,T10,T33–T34 | Identical stale offers coalesce; relevant changes wake; private memory stays scoped |
| C2 | Native activity leases, cancellation, restart reconciliation, discovery, exact quest execution and event-driven next choice | T08–T11,T18–T21 | First complete multi-episode solo/social slice below; no autonomous goal fallback |
| C3 | Unified conversation, proposals, real individual agreement, delegation, party lifecycle, duel and PvP cycle | T12–T17,T22–T27 | Real social plan change, three dungeons and three BGs with coordinated actions and aftermath |
| C4 | General earned economy, resource ownership, professions, auction travel/list/buy/mail and failed-sale reconsideration | T29–T32 | SC-CL5 plus trade/craft/negative cases; no one-shot trial counted as general support |
| C5 | Supported raid, specialist knowledge, full social/memory reflection, Inspector and overnight evidence | T28,T35–T37 | Raid gate, cross-session relationship changes and no privacy/identity leakage |
| C6 | Compatible migration, documented install/rollback, cost and population promotion | T38–T41 | Two 24-hour soaks per tier and all declared content gates |

Minimum perception, relationship and motivation feedback ship in C1/C2. They
cannot be postponed until C5 while reporting independent souls. Each later
adapter joins the same lifecycle; no new parallel activity director.

First vertical slice: a soul assesses itself, chooses a real quest, acts, receives
an authentic social invitation mid-plan, decides with memory/obligations, executes
its chosen response, finishes or explicitly abandons the prior task, reflects,
and chooses a next activity. A second soul must independently participate or
decline. Repeat across restart and model outage. This proves ongoing agency, not
just a new database table or a one-shot successful command.

## Migration and rollout

Inventory → replay/shadow → five → twenty → one hundred → remaining approved
population. Do not enroll during combat, pending trade or unacknowledged queue
transition. Import history with provenance; ask the soul to reassess legacy goals.
Require complete goal, attention and activity ownership for promoted actors.
Mixed legacy/soul populations remain explicitly labeled in every report.

Reuse existing action/commitment/outbox and receipt contracts where valid;
deprecate isolated decision producers only after their events and effects route
through the shared owner. Leave the disabled legacy interrupt prototype disabled;
do not revive a path that persists intent without executing it. Replace the
mandatory unrestricted RPG baseline with gated selection, retaining native
combat/route execution. Retire narrow economic trials only after reconciling
their one-shot effects. Shadow mode never dispatches a second action.

Rollback stops new authority, preserves the inbox and accepted commitments,
and reconciles native effects. Any return to legacy autonomy is explicit and
safe-checkpointed, not a model-failure fallback. Release reports distinguish
scoped, implemented, tested, pushed, deployed and live-certified status.

## Verification and post-design gate

See [quickstart](quickstart.md) for staged verification and [contracts](contracts/runtime.md)
for executable-test targets. Heavy builds, integration databases and soaks run
on the configured remote test host. Full supported-content coverage, safety,
budget and privacy gates are mandatory; a promising demo cannot waive them.
Design conforms to parent DA01–DA18; templates/constitution absence is recorded,
not treated as evidence of runtime correctness. No implementation estimate is
asserted until C0 establishes native coverage and the first slice is measured.
