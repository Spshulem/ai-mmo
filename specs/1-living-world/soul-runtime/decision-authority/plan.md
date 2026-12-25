# Architecture and migration plan

Status: proposed implementation; no new runtime behavior is delivered by this document.

The [continuous-lives extension](continuous-lives/plan.md) refines this plan's
motivation, event appraisal, social negotiation and next-activity ownership.
Its delivery stages integrate the existing T01–T41 backlog; full motivation and
relationship feedback are foundation work, not a post-rollout embellishment.

## Current audit and replacements

Paths below are repository-relative; source baseline is the SHA in the spec.

| Current path | Authority gap | Required change |
| --- | --- | --- |
| `sidecar/src/playerbot-strategy.ts`, `routes/soul-program.ts` | Forces `new rpg`; objective is mostly text plus strategy preferences | Compile a typed plan and gate native goal selection to its capabilities; do not simply remove the engine baseline |
| `lua/scripts/playerbot_program.lua` | Idle recovery reapplies autonomous behavior | Resume only current approved execution; otherwise emit blocked event for soul reconsideration |
| `lua/scripts/playerbot_bridge.lua`, `playerbot_group.lua` | Activity/duel bypasses; rule-selected group action can dispatch independently of model acceptance | Common decision envelope and explicit action approval; preserve native validation and observed acknowledgements |
| `lua/scripts/06_playerbot_coordination.lua` | Keywords/nominal votes select actions | Treat lines as events/proposals; individual soul decisions or previously accepted exact tactical policies govern execution |
| `lua/scripts/05_soul_duel.lua`, `sidecar/src/soul-runtime/duel.ts` | Durable claim is conflated with choosing to duel | Keep receipt/idempotency mechanics behind explicit soul choice and human native consent |
| `runtime/patches/mod-playerbots-party-absence.patch` | Fixed social departure policy | Execute the accepted commitment's absence policy; retain safety and native leave semantics |
| Native `NewRpgInfo`, RPG actions, travel selectors, `AiFactory` and `RandomPlayerbotMgr` | Multiple places select/reset goals, queue content or perform maintenance | Inventory and gate every originating scheduler and factory/reset/login path; instrument unauthorized attempts |
| Quest, meeting, supply, profession and economic adapters in `lua/scripts` and `sidecar/src/living-world` | Separate planners, preferences and trial gates are not a universal soul authority | Candidate discovery remains native; action approval and resources bind to shared soul plan/commitment |
| `lua/scripts/soul_decide.lua` | Legacy nearby creature-soul loop differs from mapped Playerbots | Keep creature/NPC scope explicit; do not count this loop as Playerbot decision coverage |

## Control flow

1. Native event ingestion resolves the soul and its real audience. Assign a
   deduplication key, boot/generation and occurrence time before admission.
2. A bounded per-soul inbox coalesces redundant progress signals. Direct messages
   and corrections retain their identity. Reserve model budget before dispatch.
3. Assemble fresh awareness: active plan, native state, capabilities, commitments,
   needs/preferences and audience-eligible memory. Discovery can enumerate and
   rank feasible options, but cannot authorize a new choice.
4. One model decision produces `continue | propose | accept | decline | clarify |
   replan | cancel`, reply/audience, referenced facts and an optional typed plan.
5. Validate against current state, participant authority, resources, action
   capabilities and expected plan version. Commit decision, plan/reservations
   and dispatch outbox atomically. No regex extraction from the reply.
6. Dispatch with current fencing identity and verify native preconditions again.
   Receipt evidence advances action state; speech reports only that state.
7. Progress updates the projection. Completion, expiry or meaningful blockage
   wakes the soul. Native execution continues without per-tick inference.

Uncertainty after a native dispatch is reconciled, never blindly replayed.
Reply delivery and action dispatch have independent receipts. A delayed reply
must not report a superseded acceptance or completed action without evidence.

## Persistent contracts

Reuse existing `soul_program`, `soul_goal`, `soul_action`, commitment/outbox,
memory and activity infrastructure where semantics match. Audit current schema
before assigning migration numbers; add compatible migrations, not replacements.

| Record | Required fields and invariants |
| --- | --- |
| Decision | ID, soul, trigger/event IDs, expected plan version, observation version/time, model/prompt version, decision kind, typed proposal, reply/audience, concise evidence-based explanation, usage reservation, status |
| Plan | ID/version, owner soul, session, real target IDs, approved objective/batch, scope/capabilities, maintenance/survival policy, resource/time limits, progress/stall/expiry conditions, commitment refs, approving decision ID |
| Execution lease | Plan/version, boot, actor generation, adapter, dispatch nonce, expiry, cancellation generation; no model-supplied actor identity is trusted |
| Event | Native identity, dedupe key, occurrence/receipt time, kind, actor/target, audience, snapshot provenance, processing status |
| Receipt | Action/plan/decision refs, native requested/started/completed/rejected/unknown evidence, observation generation and time; transport success is not completion |
| Budget | Realm UTC day, estimate reservation, actual usage reconciliation, outstanding/unknown cost; all inference paths use it |

Lifecycle: proposed → approved → active → completed/failed/cancelled/expired.
`blocked` and `suspended` retain plan identity but prohibit incompatible work;
replan creates a new version, never overwrites causal history. Approval is not
execution. Per-soul compare-and-swap rejects stale model responses; exact
resource reservations and native validation prevent double promises/spending.

## Native enforcement

Add a per-enrolled-bot authority mode: `legacy`, `shadow`, `soul`. Shadow records
what would be blocked without changing gameplay. Soul mode requires a valid
execution lease before new RPG targets, queue entry, invitations, duels, planned
spending or other commitments. Native movement/combat remain enabled.

Audit all paths including login, strategy reset, stall recovery, corpse return,
LFG callbacks, automatic duel acceptance, vendor/mail/AH routines and follow
master changes. Native feasibility checks always outrank an approved plan.
Unenrolled legacy bots must not be reported as soul-directed coverage.

Validate approved quest/item/dungeon identifiers against native candidates and
eligibility. A batch may delegate ordering among an explicit bounded set, but
must not authorize unlimited unrelated native quest selection. Maintenance can
only operate on exact categories/limits already approved by the soul.

Cancellation fences future work, stops at safe native checkpoints and reconciles
effects already issued. It cannot undo damage, completed trades or loot through
synthetic compensation. Disconnect or model failure does not restore legacy
autopilot for enrolled bots.

## Conversation, coordination and leadership

Keep a single decision entry point for semantic requests across whisper, say,
party, raid and BG. Admission policy bounds large channels and bot chatter;
only actual eligible listeners acquire context. Every participating soul has
its own decision identity and memory. One agent cannot fabricate another's vote.

Separate administrator/native command syntax from ordinary conversation;
explicit operator overrides are authenticated, logged and excluded from soul
certification. Ordinary player chat cannot inherit that control path.

Existing leaders retain native group permissions. Souls may pre-approve bounded
tactical delegation: focus a marked enemy, heal a role, defend an identified BG
objective. Novel strategic instructions and new obligations go to the LLM;
deterministic triggers may execute only a specifically accepted policy. Native
role formation, entry and route coverage must pass before claiming a dungeon
or raid is supported. Never promise all dungeons from one successful run.

## Memory, scrutiny and specialization

- Working: fresh facts, recent eligible messages, active plan and obligations.
- Episodes: durable decisions/outcomes, promises, relationships, corrections.
- Principles: evidence-supported preferences/lessons with provenance, confidence,
  contradiction and supersession links; no private-to-public promotion.

Retrieve before deciding, then record outcomes after execution. Consolidation
is incremental, budgeted and cannot invent experiences. Deterministic scrutiny
filters duplicate/irrelevant events; the model decides consequential tradeoffs.
Specialists are bounded reusable planning tools/templates; their proposals
require the owning soul's approval, share the same budgets and permissions,
and cannot spawn unbounded agents or disclose another soul's private memory.

## Cost, latency and overload

Reserve estimated tokens/cost centrally; reconcile actual/unknown usage. Use
bounded per-soul work, realm concurrency, deadlines, fair queues and a reserved
human-interaction share. Coalesce corrections only without losing ordering or
supersession semantics. Debounce repeated failures and prioritize urgent group
events over ambient chatter. Do not run periodic model calls on every bot.

Measure cost per accepted decision and plan minute at each population tier.
Capacity calculation: daily model calls = active souls × decisions per active
hour × active hours, plus dialogue/consolidation. Use measured token distributions
and configured provider prices; no claim that thousands fit the daily ceiling
until the soak demonstrates it. Exhaustion defers new decisions visibly.

## Delivery order and release gates

| Milestone | Deliverable | Exit gate |
| --- | --- | --- |
| M0 | Complete authority/capability inventory and shadow instrumentation | Every high-level entry point classified; no unaccounted automatic dispatch in samples |
| M1 | Persistent decision owner, plan/lease contracts and native enforcement | Refusal/outage/stale/replay suite passes; no fallback autonomy; one approved solo task executes |
| M2 | Unified message decisions and guarded group/duel choice | Accepted/declined/clarified requests match behavior; same decision drives reply/action; SC1–SC2 and live duel |
| M3 | Quest/farm/maintenance and failure/replan cycle | Live quest batch, gathering and bag-full branch; progress/blocked evidence, no unrelated goals |
| M4 | Shared sessions, tank leadership, dungeons, PvP and supported raids | Independent agreement, coordinated actions, disconnect/wipe recovery and separate SC3/SC4 content gates |
| M5 | Real economic needs, crafting/trading/AH | SC5 settlement and protected-item cases; no seeded purchases counted as earned economy |
| M6 | Full memory consolidation, adaptive scrutiny, specialist tools and Inspector | SC6/SC9; action causality and memory privacy verified; persona comparisons |
| M7 | Incremental population promotion and 24-hour certification | SC7–SC8 and all earlier supported-content gates; exact deployed revision and evidence archive |

Minimal awareness, durable obligations and Inspector traces belong in M1/M2;
M6 completes the broader memory/specialization experience. M3/M4/M5 build on
the same authority contract, not separate competing planners.

Roll out shadow → five souls → twenty → one hundred → remaining approved
population only as gates pass. Preserve active human groups and uncertain
economic transactions during transitions. Rollback freezes new decisions and
reconciles in-flight actions; legacy mode is an explicit operator transition
at a safe checkpoint, never an invisible fallback. Maintain compatibility with
old records while making their legacy provenance visible.

## Verification and evidence

Use focused unit/contract tests locally; native builds, database concurrency
tests, isolated integration runs and load replay belong on the configured remote
test host. No hostnames, personal directories, credentials or live data belong
in public documentation. Record revision, config/capability versions, cohort,
clock interval, request/plan/receipt chains and observed native results.

Deterministic tests can prove boundaries; a client session proves delivered
chat and actual gameplay. Unit tests, CI, deployed binaries and live acceptance
are separately reported. The full scope is done only when every supported
milestone passes, with unsupported content listed explicitly.
