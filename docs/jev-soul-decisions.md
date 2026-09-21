# Typed soul decisions

JEV selects bounded actions from current native opportunities. The soul retains
its persistent identity, motivations and relationships. The model can always
request reflection instead of accepting an offered action. Luna continues to
handle initial self-assessment, new ambitions, motivation/relationship revisions,
dialogue and uncertain decisions. Candidate availability never implies consent.

## Configuration and rollout

Provide `TYPESAFE_API_KEY` in the server's untracked environment or set
`TYPESAFE_API_KEY_FILE` to a mounted secret file readable by the sidecar.
`SOUL_JEV_MODE=off` preserves the existing model path. `shadow` samples native
decisions using `SOUL_JEV_SAMPLE_PERCENT` (10 by default). Luna remains the
decision owner and does not see the shadow answer. `hybrid` may select JEV only
for IDs in `SOUL_JEV_COHORT` (maximum 100 souls). Other souls retain shadow
sampling. An empty cohort grants no authority. Returning to `off` stops new
judgments; existing approved activities keep their original expiry.

Use shadow data to evaluate thresholds before promoting a small cohort. A JEV
candidate is eligible only when both choice confidence and chosen probability
meet `SOUL_JEV_MIN_CONFIDENCE` (default 0.9, minimum 0.8), and motivation revision
and reflection probabilities are each at most 0.1. These are conservative
initial gates, not calibrated claims about game accuracy. Selecting reflection,
invalid output, oversized state, errors or timeouts routes to the existing Luna
path. If Luna also fails or the budget is exhausted, existing degradation and
retry rules apply; failure never supplies action permission.

All questions receive the observed `context` and exact `offered_actions` in
shared state. Questions run independently: reflection must not depend on seeing
another question's action criteria or answer. This supplies the evidence needed
to assess candidate coverage without changing confidence or consent gates.

Continuous appraisals and activity/chat decisions also read saved gameplay
preferences from `soul_player_profile`: content interests, preferred roles,
skill, sociability, helpfulness and competitiveness. Both model paths receive
the same context. These are starting inclinations, not action assignments;
current motivations may evolve, and role preferences never grant capabilities.
Missing or invalid profiles remain unknown. No profile, motivation, refusal or
consent is rewritten by supplying this context to the next normal decision.

Whisper, say, party, raid, battleground and activity decisions all read the
same saved motivation, unexpired approved/active plan and bounded native
execution history, including when JEV is off. A plan is intent, not evidence
of successful gameplay. Expired plans are not described as current work.
This shared self-state does not copy pair transcripts across channels: private
memory remains limited to whispers with that same player. Reading the state
does not perform a second model call or create execution authority.

For an explicitly authorized live trial, set `SOUL_JEV_MODE=hybrid`, enroll up to
100 soul IDs in `SOUL_JEV_COHORT`, and set `SOUL_JEV_SAMPLE_PERCENT=0` to disable
shadow calls outside that cohort. Enrolled souls evaluate every eligible event
with JEV; a qualifying choice skips Luna entirely. Reflection and uncertain
choices still use Luna. Measure selected and committed decisions separately from
native execution leases and terminal receipts before expanding the cohort.

Temporary test spending can use `AI_MMO_MODEL_BUDGET_OVERRIDE_UTC_DAY=YYYY-MM-DD`
with `AI_MMO_MODEL_BUDGET_OVERRIDE_USD`. This changes only that UTC day's total
cap, not an additional allowance; it automatically reverts to
`AI_MMO_DAILY_MODEL_BUDGET_USD` on every other day without a restart. Apply a
configuration change by restarting only the sidecar so a budget-paused worker
wakes. Do not reset spending, reclaim uncertain reservations, or replay dead letters.

## Boundaries

Native login preserves an existing all-bot Dungeon Finder party only when
the core restored an accepted or finished dungeon and all 2-5 persisted members
belong to known random-bot accounts. An offline leader is not a new refusal.
This preserves prior membership, not a new model decision: it cannot create a
group, accept a queue proposal, grant control, or certify a dungeon completion.
Characters already stranded without a party require separate observed recovery.

The first implemented fast paths are current native solo quest events and
owner-scoped auction/Warsong opportunities. Quest targets include native titles
and objective descriptions. JEV selects the exact candidate; code copies its
scope, assigns IDs and citations, and preserves store validation, native boot
and generation checks, independent consent, expiry and outcome reconciliation.
Continuation does not extend a plan's expiry. A refusal does not fabricate
progress or grant execution. New quest plans have a five-minute maximum scope
and a one-minute review interval; these limits constrain authority, not desire.

Quest discovery also includes nearby creature-giver hints for souls with empty
logs. Hints alone grant nothing: the native observer checks the current giver,
visibility, prerequisites, reward history and log capacity before a snapshot
offers `available_to_accept`. JEV or Luna may select that exact quest or decline.
The claim carries a separate acquisition mode, checked again by Playerbots.
Only that quest may be accepted, once per lease; retries cannot renew this right.
Normal quest eligibility, load limits and the five-minute expiry still apply.
`quest.accepted` records the native pickup with its lease identity. Acceptance
is not completion; certification requires objective progress, persisted reward
and reassessment. Item/gameobject quest starters and remote discovery are not
covered by this nearby creature-giver path.

Pickup receipts receive the same current-boot, mapped-body quest-log hydration
as progress snapshots. Both models can assess the accepted quest with its known
stage and counters. If persistence has not caught up, the pickup alone does not
invent a held quest or authorize another acquisition. JEV may continue an
existing activity without changing its scope, lease or expiry; a duplicate
pickup cannot become a terminal receipt or a second execution.

While an attributed quest owns the native executor, proactive grinding may
select only an unfinished kill objective or a source of an item that quest
still requires. XP value alone does not authorize another target. The native
lease, revocation and ordinary target safety checks still apply; the separate
attacker/self-defense path remains intact. Ready-for-turn-in quests do not grant
unrelated farming authority. Collection matching reads each candidate's native
loot template directly, without allocating or destroying shared AI contexts or
building a per-soul global drop index. Multiple creatures can qualify for the
same required item. This path currently covers direct, non-reference loot entries.

Human whispers, selected say, party messages, and group events use the existing
generative paths. No template dialogue is emitted for a JEV activity choice.
Broader group/raid/trade plans need their existing exact agreements and native
adapters; JEV cannot make those adapters exist or certify their outcomes.
Playerbots continue to execute pathfinding/combat and report native outcomes.

## Cost, performance and evidence

Quest deadline feedback distinguishes a matching native admission that later
retired (`native_lease_retired`) from one never observed in the current body's
native ledger (`native_admission_unobserved`). The latter is not proof of an
explicit rejection: dispatch loss or admission refusal can both produce it.
The read checks the exact lease, quest, group, expiry, acquisition mode and login
generation. It does not renew authority, replay commands or claim quest progress.
If that native reader is unavailable, the reason remains `lease_expired` with
unknown admission. The existing outcome inbox and execution history carry these
reasons to both models for reassessment. Outbox backpressure retains the frozen
terminal receipt for retry, without repeating gameplay or rewriting the reason
after the executor is fenced.

Pin `jev-1.13.0`, priced at $0.042 per million input tokens; outputs are free.
Every request reserves capacity in the same `model_budget_daily` ledger used by
Luna and embeddings. Shadow requests are additional spending. Input size is
bounded to 24 KB and requests time out after 2.5 seconds with no automatic
retries. Transport uncertainty retains its reservation; responses lacking usage
consume the conservative reservation. A model outage cannot silently free
capacity for unlimited retries. Neither rollout mode raises population or budget.
When the daily budget cannot admit an appraisal, the durable inbox defers that
event until the next UTC day and refunds the claim's failure-attempt count. The
background appraisal worker also waits for that reset. Capacity limits do not
exhaust model-failure retries or create gameplay permission; normal failures
still use bounded retries, and previously abandoned events are not replayed.

Authenticated `GET /inspector/api/judgments` exposes 24-hour counts, latency,
estimated JEV cost, model agreement and eligibility by path/mode/status.
`judgment.evaluated` activity records correlate to the decision ID and exclude
state, raw responses, chat, memories, names and credentials. Failed observations
are best effort and must never replay gameplay. Agreement measures compatibility
with Luna's choice, not objective correctness. Judgment counts, queue attempts
and accepted choices do not certify completed quests, dungeons, matches or sales.

Shadow rollout acceptance requires native-event samples, usable latency and cost,
reviewed disagreement cases, and outage/refusal/restart tests. Hybrid promotion
also requires native execution and completion receipts attributable to the exact
JEV decision. Do not infer completion from the comparison dashboard.

## Model-owned instance recovery

Native snapshots expose map, instance, grouping, home bind, both login generations,
and whether the character's existing hearthstone can currently be used safely.
An ungrouped instance occupant may be offered `return_home`. JEV uses the existing
hybrid cohort and confidence gates; Luna handles initial motivation and escalation.
Wait and reflection remain possible. Observation does not choose a goal.

The approved scope contains one exact instance and one use of item 6948. A durable
lease lasts at most 60 seconds. Before execution the native adapter rechecks the
body, location, grouping, human control, competing activity, cooldown and load.
It persists consumption before using the real item through the normal opcode;
neither a reload nor an uncertain response authorizes replay. No administrator
teleport, item creation, cooldown reset, forced consent or fabricated completion
is involved. Arrival at the home bind produces `recovery.completed`, which returns
to the durable inbox for reassessment. Dispatch alone is not arrival, and recovery
is never counted as a dungeon completion. Native state changes or an unobserved
arrival produce failure or an indeterminate/expired lease.

Quest capabilities are withheld while a native snapshot says the actor is grouped
or inside a dungeon, matching the current solo quest executor's admission rules.
This does not certify dungeon runs, battlegrounds, or auction transactions.

Characters without a usable hearthstone may instead choose `leave_instance`.
The observation offers an exact native doorway with a terrain-path segment;
the model may choose it, wait, or reflect. The scope fixes the source instance
and trigger ID. Native execution follows path segments for at most five minutes,
stops on changed control, danger, or stalled movement, and calls the normal area
trigger handler only inside the real doorway radius. No terrain shortcut or
direct relocation is permitted. The native lease is enforced in the Playerbot
update loop even if Lua reloads. A matching one-shot doorway receipt followed by
the expected outdoor map transition is required for completion; movement or an
unrelated teleport is insufficient. The result returns to the soul inbox and is
reassessed, never recorded as a successful dungeon run.

Both decision models receive a compact `execution_experience` projection of the
individual's latest six native execution attempts. Each attempt separates the
lease state from its correlated native outcome and compares matching quest
objective counters when both observations exist. Missing observations remain
unknown; expiry alone is not failure evidence about progress or proof of reward.
The projection survives process/session restarts, labels historical sessions,
and is also available through Inspector. It excludes private chat, model prose,
and full quest descriptions. Models may use this history to retry productive
work or reconsider repeated non-progress; no target is automatically blacklisted
and no confidence, scope or consent gate is relaxed. Live retry improvement must
be measured after deployment, not inferred from the presence of history.

For an exact quest that was reward-ready both before and after an execution,
history also compares persisted reward-POI distance lower bounds on the same
map. This exposes possible travel progress even when objective credit is
unchanged. Missing distances, changed maps, non-reward stages and uncorrelated
receipts produce no comparison. A decrease does not prove a navigable path,
arrival or reward; even a zero distance certifies none of those. Both models
may use the observation to reconsider their plans through existing authority
checks. It never extends a lease or automatically retries an activity.

For an approved collection quest, native travel first looks for nearby,
same-map, phase-compatible gameobject spawns whose direct loot includes an
unfinished required item. It retains their real altitude instead of projecting
a 2D quest marker onto a roof or upper floor. The chosen item slot remains part
of the exact quest scope; existing native pathfinding, object interaction and
looting must still succeed. A spawn record is a travel hint, not proof that an
object is currently spawned, accessible or looted. If no matching source is
known, the existing quest-POI path remains available. This does not implement
general spell/healing, escort or other scripted quest mechanics or certify a reward.

The survivor-rescue adapter handles the native `Rescue the Survivors!` quest
under an exact active quest lease. It finds an injured, friendly, same-phase
survivor and uses an active, known helpful spell with the Gift of the Naaru
family flag consumed by the realm's survivor script. Normal spell checks retain
cooldown, range, line-of-sight and resource requirements. Already-rescuing NPCs
are excluded; the native script alone grants credit after its normal delay.
Missing abilities or unusable casts grant neither progress nor a replacement
goal. Other spell and scripted quest mechanics are not implied by this adapter.

## Group tactical consent

When continuous soul execution is enabled, recognized party, raid and
battleground callouts are candidate proposals, not direct Playerbots commands.
Each selected soul asks the existing authority model independently and must
receive and claim an exact `coordinate` approval before one native attempt.
The snapshot binds participants, leadership, map/instance, target selection,
quest eligibility where relevant and the closed native proposal. Changed state,
refusal, model failure, expiry or duplicate callbacks cannot dispatch it. The
model cannot supply arbitrary commands or coordinates. Tank leadership transfer
also requires the selected tank's consent and the existing native party checks.

Only one designated soul's model response is emitted to avoid a reply chorus;
other participants still decide separately. Speech is not completion evidence.
JEV's bounded activity routing is unchanged; conversational consent uses Luna.
The legacy phrase-driven path remains available only when continuous soul
execution is not enabled. This does not certify a dungeon or battleground win,
implement general free-form tactical planning, or feed chat into the life inbox.

## Shared budget and interactive headroom

`AI_MMO_INTERACTIVE_MODEL_RESERVE_FRACTION` defaults to `0.10` (range 0–0.5;
zero disables protection). Background JEV judgments, life appraisals, proactive
speech, reflection and embeddings cannot reserve beyond 90% of the same daily
cap. Reactive conversation and non-activity authority responses may reserve up
to the full cap. This is response priority, not proof that every sender is human.
For a $10 cap the admission limits are $9 and $10, not an additional $1 budget.
Interactive spending counts against both limits; concurrent reservations remain
atomic. Dated trial overrides apply to both limits and expire automatically.
No spending or outstanding reservations are reset or reclaimed. Deploying after
exhaustion does not restore capacity, and replies can still exhaust the full cap.
Conversation can use recent memory when a background embedding is unavailable.

## Battleground attempt recovery

An issued queue packet is not proof of queue admission or match entry. Old
unresolved attempts can end as `ended_unverified` only after the authenticated
native producer observes a fresh eligible outdoor actor with no battleground,
no queue and no pending session packets. The sidecar validates the current boot,
observation age, actor identity and a grace period after the dispatch deadline.
Time alone never retires an attempt. Reconciliation survives Lua restart, keeps
the old decision and one-shot native marker, and fences late progress/claim
callbacks. It does not certify completion, replay a packet or choose another
match. A subsequent model decision sees the recent attempt outcomes and must
independently consent through the normal admission, claim and native checks.
