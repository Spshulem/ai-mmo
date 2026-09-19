# Continuous soul lives

Date: 2026-09-18. Status: scoped, not implemented or live-certified.
Parent: [Soul decision authority](../spec.md). Branch: `codex/1-living-world`.

## Goal

Simulate persistent individuals who happen to play World of Warcraft. A soul
has a history, relationships, preferences, changing concerns and unfinished
business, not a permanent instruction to level or a weighted activity roulette.
Its actions emerge from interpreting events in that context. Finishing a quest,
meeting someone, discovering a need, losing a match or enjoying a dungeon may
change what it wants next. Continuing deliberately is as legitimate as changing.

World of Warcraft provides the rules, resources and physical execution. The
soul owns meaning, priorities, commitments and changes of direction. Being
unpredictable is not itself intelligence: gratuitous randomness, constant plan
switching and fabricated chatter are failures, not targets.

## Evidence and assumptions

- E6 — Direct user requirement: “stimulus comes in, decision comes out”; goals
  are dynamic, and community, friendship, dungeons, PvP and level-capped play
  are examples, not an exhaustive menu or mandatory outcomes.
- E7 — Source and live diagnostic, 2026-09-18: repeated PvP offers reached a few
  souls with safe-questing goals, including explicit PvP avoidance. Their
  supplied measurable-activity context was unavailable. Repetition was not
  evidence of many independent players rejecting invitations.
- E8 — Source: legacy interrupts are disabled; strategy compilation retains the
  native RPG scheduling baseline; party generated dialogue and keyword action
  handling are separate; the owned-auction path is a one-listing linen trial.
- E9 — Audit correction: persisted group totals and dungeon-map occupancy do
  not establish a shared dungeon session, completion, or a stuck party.

E6 is design authority; E7–E9 motivate replacement and are historical findings,
not assertions about a future deployment. No external customer data applies.
Preserve the existing approved population and shared model spending ceiling.
Scope does not authorize model changes, budget increases, resets or deployment.
Numerical gates below are proposed acceptance criteria, not observed results.

## User scenarios and testing

| Story | Experience to support | Observable acceptance | Evidence |
| --- | --- | --- | --- |
| CL-U1 | A quester enjoys a spontaneous group and changes the evening's plan | A real interaction changes a recorded motivation; the soul chooses and performs a different feasible activity, or deliberately retains its earlier plan with a grounded reason | E6–E8 |
| CL-U2 | A PvP enthusiast, crafter and level-capped character live differently | Each develops and revises its own goals; no universal level-80 objective or activity quota overrides it | E6–E7 |
| CL-U3 | A party completes a dungeon, wipes, or loses a member | Members consider the event, express relevant intentions, agree or disagree, and continue/recruit/leave/replan accordingly | E6,E8–E9 |
| CL-U4 | A new friend becomes a regular companion; conflict changes that relationship | Witnessed interactions and subsequent recall influence later invitations and participation without fabricated mutual consent | E6,E8 |
| CL-U5 | A character needs an upgrade and earns resources to obtain it | Real need leads to a chosen production/trade/market plan; both counterparties retain agency and settlement is observed | E6,E8 |
| CL-U6 | A character is interrupted while executing a self-chosen batch | The interruption is considered without losing the batch, producing duplicate effects or forcing a change | E6,E8 |
| CL-U7 | An observer asks what happened overnight | The report separates decisions, attempts, social exchanges and actual outcomes, including deferred attention and unsupported actions | E6–E9 |

## Functional requirements

- CL01: Separate relatively stable identity from revisable preferences, present
  concerns, aspirations, commitments and the current activity. None is an
  immutable destiny. An aspiration may be personal and open-ended rather than
  one of a fixed set of activity names. [U1,U2,U4]
- CL02: Each promoted soul has an attributable initial self-assessment, not a
  silently assigned default goal. Existing history and preferences are inputs;
  migration does not rewrite everyone into agreeable PvP players. [U1,U2]
- CL03: Relevant events may change motivations, beliefs or relationships as
  well as actions. Finishing each quest, finishing content, important loot,
  changing needs, meaningful messages, group changes and sustained failure
  must be available for reconsideration; no fixed quest batch silences them. [U1–U6]
- CL04: Continuing is an explicit valid outcome. Previously approved bounded
  attention and execution policies may handle routine repetitions. Every
  consequential new event is considered or visibly deferred, not silently
  discarded to meet a budget. [U6,U7]
- CL05: A new high-level direction, novel social obligation, changed priority
  or release of a commitment requires the owning soul's decision. Native
  mechanics and safety checks may constrain execution but cannot manufacture
  motivation, acceptance or another participant's consent. [U1–U6]
- CL06: A chosen activity persists through its legitimate steps. Selecting a
  match normally includes joining its queue and accepting the matching invite;
  selecting a dungeon includes agreed assembly, entry, role and completion
  handling. Changed scope or circumstances can cause reconsideration. [U3,U6]
- CL07: Every activity has observable progress, completion, blockage, expiry,
  cancellation and recovery. Completion leads back to appraisal, not permanent
  idle, an automatic repeat, or an unrelated native objective. [U1,U3,U5,U6]
- CL08: Souls may observe, ask, discover opportunities, propose new plans,
  negotiate or wait, rather than only accept/refuse a periodic activity offer.
  Unsupported ambitions remain distinguishable from executable commitments. [U1,U2,U5]
- CL09: Relationships are directional and evidence-based. One soul's affection,
  frustration, trust or offer does not define another's. New experiences can
  change future choices without forcing reciprocal friendship or hostility. [U4]
- CL10: Shared plans require actual agreement and attributable responsibilities.
  Conversation, role changes and situational observations can alter the plan;
  generated speech is neither execution nor authority over other souls. [U3,U4]
- CL11: Souls perceive only available world facts and eligible communications.
  Working awareness, episodes and learned beliefs preserve provenance, privacy,
  uncertainty, correction and supersession. Rumors do not become observations. [U4,U7]
- CL12: A refusal has context and reconsideration conditions. Unchanged rejected
  offers do not repeatedly spend model calls; a friend's offer, new incentive,
  failed alternative or soul-chosen review point may merit a new decision. [U2,U6]
- CL13: Economic behavior depends on actual needs, skills, goods, affordability,
  market observations and obligations. No synthetic stock, forced buyer,
  predetermined trade partner, universal price target or guaranteed sale. [U5]
- CL14: Population-wide personality/activity quotas, random switching and forced
  acceptances cannot substitute for individual motivation. Diagnostics measure
  diversity and stagnation without silently steering souls toward a KPI. [U2,U7]
- CL15: Reconnect/restart preserves lived history and unfinished obligations.
  Uncertain actions are reconciled before retry. Budget/provider outages retain
  only valid approved execution; degradation is visible. [U6,U7]
- CL16: Operators can inspect why an event mattered, what changed, what was
  chosen, whose agreement exists, and what actually happened, using concise
  evidence-based explanations rather than hidden reasoning transcripts. [U7]

## Success criteria

- SC-CL1: In 30 reviewed multi-episode scenarios, each soul performs at least
  three causally connected activities over time, including a meaningful plan
  change and a justified decision to continue. Each transition links to a real
  event and the soul's own choice; no imposed sequence or random switching.
- SC-CL2: Twenty contrasting-context evaluations include friendship, conflict,
  scarce money, failed work and successful content. Choices are coherent with
  known facts and identity; reviewers assess explanations and conduct, not a
  prescribed acceptance rate or exact wording. Publish the rubric and failures.
- SC-CL3: Every consequential event in a 100-case replay is considered, pending
  within a documented deadline, or explicitly degraded. Zero duplicate economic
  effects, unauthorized new goals, fabricated agreements or privacy leaks.
- SC-CL4: Three full five-member runs of one declared supported dungeon and
  three full matches of one supported battleground, over at least two sessions,
  show individual participation choices, real coordination, native completion
  and subsequent reassessment. Include a disagreement and a recoverable failure.
  A separate supported raid requires its own role/mechanic/completion gate.
- SC-CL5: Ten earned, settled sales involving at least three sellers and three
  buyers across at least three item categories, plus an independently chosen
  craft/trade chain. Show demand, custody and proceeds; include expiry and
  unaffordability without forced settlement. Empty markets remain valid facts.
- SC-CL6: Twenty restart/social-recall tests preserve relationships and obligations
  and influence a later real decision. Corrected beliefs cannot silently return.
- SC-CL7: Two 24-hour soaks at each promotion tier stay within the configured
  budget and show event-to-decision age, blocked work, chatter-to-action linkage,
  lifecycle transitions and verified outcomes. Every promoted soul has a current
  self-assessment and either an approved activity, chosen waiting, or visible
  decision deferral. All coverage denominators are published.

## Key entities

Identity; motivation revision; aspiration; relationship; observation; belief;
attention policy; decision; activity; accepted delegation; shared commitment;
native receipt; reflection; memory episode; specialist knowledge; budget ledger.

## Scope boundaries

This extends the existing authority work across player social life, solo play,
groups, dungeons/raids, PvP, professions and earned economy. It is not a new
combat engine, population increase, stock generator, universal-content claim,
NPC shopkeeper simulation or RTS expansion. Autonomous actions remain within
game rules and bounded user-authorized resources. Exact initial content support
is established by the native capability audit, not by this document.

## Implementation references

[Plan](plan.md) · [Research decisions](research.md) · [State model](data-model.md)
· [Contracts](contracts/runtime.md) · [Verification protocol](quickstart.md)
· [Scope quality](checklists/requirements.md).
