# Ordered delivery backlog

Status: scope complete; implementation is in progress. All full task gates below
remain open. Partial T05/T06/T10/T12–T15 code and the native bypass findings are
tracked in [implementation-status.md](implementation-status.md); partial code
does not satisfy native enforcement or live acceptance.
Requirement IDs refer to [spec.md](spec.md); implementation gates to [plan.md](plan.md).
No task is completed by a plan, a script's existence, or a successful HTTP response.

2026-09-18: the [continuous-lives delivery stages](continuous-lives/plan.md#delivery-stages-and-dependency-mapping)
extend these tasks with dynamic motivations, relationship revisions, durable
stimuli, refusal reconsideration and next-activity ownership. C0–C6 map directly
to T01–T41. Minimal three-tier retrieval and motivational/social feedback move
into the foundation; completing isolated adapters cannot satisfy the full gates.
Use [SC-CL1–SC-CL7](continuous-lives/spec.md#success-criteria) alongside the parent
acceptance criteria. All implementation checkboxes retain their current status.

## M0 — Inventory (DA02–DA03, DA17–DA18)

- [ ] T01 Audit native RPG/travel/factory/reset/login/maintenance/queue/duel/group paths and every Lua/sidecar dispatch; identify the current decision maker, native preconditions and receipts.
- [ ] T02 Produce a capability matrix for exact quests/batches, farming, bag management, group travel, dungeon/raid routes, BG objectives, duels, purchases, auctions, crafting, trades and enchants; mark missing native adapters explicitly.
- [ ] T03 Instrument decision source and unauthorized high-level action attempts in shadow mode; sample the existing population without altering plans.

## M1 — Authority foundation (DA01–DA04, DA08–DA09, DA12, DA15–DA18)

- [ ] T04 Inspect existing schema/outbox/commitment ownership and design compatible additive migrations; preserve legacy records and reconcile existing active work.
- [ ] T05 Implement typed decisions/plans/leases and per-soul serialized inbox, version checks, cancellation, lifecycle and expiry.
- [ ] T06 Assemble minimum fresh awareness, eligible memory, current needs, capabilities and commitments for every decision.
- [ ] T07 Implement shared model admission, budget reservation/reconciliation, deadlines, fair queues and human priority; coalesce redundant events.
- [ ] T08 Enforce native plan scope on all T01 entry points; preserve combat/survival and constrain goal selection instead of blindly removing `new rpg`.
- [ ] T09 Replace unrestricted idle/reset fallback with approved-plan resumption or blocked-event escalation; test restart/model failure with no approved plan.
- [ ] T10 Add decision/plan/action/receipt links and a minimum authenticated Inspector trace.
- [ ] T11 Prove concurrent decisions, stale approvals, wrong generations, duplicate dispatch, cancellation and budget exhaustion; demonstrate one real solo task.

## M2 — Conversation and consent (DA05–DA07, DA11–DA13)

- [ ] T12 Route admitted whisper/say/party/raid/BG events through one soul decision path; remove activity-answer and duel semantic bypasses; preserve audience and ordered corrections.
- [ ] T13 Return structured choice plus reply from one decision; require explicit approved action before native dispatch. Test model refusal/error even when keyword rules would previously act.
- [ ] T14 Move duel choice/scheduling behind the soul; reuse durable claims and native consent/request/start/end receipts; add cancellation, reschedule and unavailable-target behavior.
- [ ] T15 Move group offers/acceptance/follow/leave behind soul agreement and current native authority; distinguish player conversation from explicit operator controls.
- [ ] T16 Replace fixed reconnect greetings/departures with soul-approved commitment policies and context-aware responses; test two humans, short reconnect and prolonged absence.
- [ ] T17 Complete the adversarial matrix (100+ cases) and 20 live directed conversations; certify one duel from agreement through observed end and recall.

## M3 — Purposeful solo work (DA02–DA04, DA09–DA10)

- [ ] T18 Discover eligible quests/items and bind approved quest batches or gathering targets to native execution; gate unrelated RPG choices.
- [ ] T19 Implement measurable progress, success, failure, stall and safe cancellation/resumption for these goals; movement alone is not progress.
- [ ] T20 Implement explicit maintenance policy for repairs, rest, travel, protected items and selling; ask the soul when bags/costs exceed approved scope.
- [ ] T21 Demonstrate real quest completion, gathering, full-bag reconsideration and failure-driven replan without operator rewards or teleports.

## M4 — Shared content (DA07–DA09, DA11–DA12)

- [ ] T22 Bind individual invitations/roles/time and leader delegation to shared commitments; acquire reservations without double booking.
- [ ] T23 Drive assembly, native queue/entry and agreed tank leadership; verify every member actually arrives and follows the agreed execution plan.
- [ ] T24 Convert party/raid/BG calls into independently observed decisions or accepted bounded tactical policies; delete fabricated consensus and keyword-only strategic authority.
- [ ] T25 Implement wipe/death, disconnected leader/member, unavailable role, completion, loot and next-activity decisions.
- [ ] T26 Complete one full five-member dungeon with actual coordinated play and a meaningful change of strategy.
- [ ] T27 Complete one BG with soul-chosen participation/roles and observed callout-to-objective behavior; no queue/entry-only pass.
- [ ] T28 Certify one explicitly supported raid with role/route/mechanic coverage and final-boss outcome; list unsupported raids/dungeons honestly.

## M5 — Economy (DA02–DA04, DA10, DA12–DA13)

- [ ] T29 Feed actual needs, skills, recipes, stock, funds and candidate demand into soul decisions; reserve resources shared with existing commitments.
- [ ] T30 Bind gather/craft/train/repair/buy/list/bid/trade/enchant adapters to exact approved targets, quantities and price ceilings; implement missing T02 adapters.
- [ ] T31 Reconcile listing fees, buyer custody, seller proceeds, expiry, mail, partial delivery and unknown effects without replay or invented settlement.
- [ ] T32 Complete the SC5 native economic chain and protected-item/funds-negative cases; distinguish external grants from earned value.

## M6 — Memory, scrutiny and visibility (DA13–DA14, DA17)

- [ ] T33 Complete three-tier retrieval/consolidation with audience, provenance, freshness, confidence, corrections and contradiction/supersession behavior.
- [ ] T34 Add bounded adaptive scrutiny and outcome evaluation; tie meaningful decisions to needs, preferences, obligations and observed results.
- [ ] T35 Add reusable specialist policies/tools with explicit owner approval, quota/reuse/retirement and shared budget; no autonomous uncontrolled delegation.
- [ ] T36 Complete Inspector views for event/decision/plan/native receipts, memory sources, authority coverage, costs, queues and blocked goals.
- [ ] T37 Run 20 restart/correction/privacy cases and paired persona comparisons; demonstrate next-session recall changing a real choice.

## M7 — Promotion and certification (DA15–DA18; SC1–SC9)

- [ ] T38 Validate migration/rollback with pending groups, trades and model requests; legacy provenance remains visible and no uncertain action replays.
- [ ] T39 Promote five → twenty → one hundred → remaining approved population using exact revision, cost, latency and action-authority evidence at each gate.
- [ ] T40 Run the 24-hour soak, report spending by trigger, blocked/stall recovery, message outcomes, content completions and economic settlement; iterate on failed gates.
- [ ] T41 Publish setup/migration/operator instructions, unsupported capabilities and evidence index; review code/security, push, verify exact-head CI and deployed revision.

## First buildable slice

T01–T17, with one narrow native quest adapter from T18, establishes the shared
contract and fixes the most direct violation: a model refusal or failure must
never produce an invite or duel. It must also prove an approved goal executes
without unrestricted native fallback. This slice is not the complete society;
T18–T41 remain explicit dependencies of full certification.
