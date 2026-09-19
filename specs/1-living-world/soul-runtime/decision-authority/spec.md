# Soul decision authority

Date: 2026-09-13 · Status: scoped, implementation and live acceptance pending.

## Goal

2026-09-18 scope extension: [Continuous soul lives](continuous-lives/spec.md)
is part of this specification. It makes motivations, relationships, attention,
and successive activity choices continuously revisable rather than treating a
stored objective as a lifelong instruction. Its lifecycle and acceptance gates
are required in addition to DA01–DA18; this is not a separate competing planner.

Each soul chooses its goals, commitments, and meaningful changes of plan.
Playerbots executes those choices using native movement, combat, inventory,
and game mechanics. One approved plan can govern many minutes of gameplay.
The body must never silently choose an unrelated goal or accept a social
commitment on the soul's behalf.

This is the controlling decision-authority specification for living-world
Playerbots. It supersedes mandatory unrestricted autonomy, command selection
by conversational keywords, canned semantic replies, and automatic social
acceptance in earlier scopes. Earlier implementations and their test results
remain historical evidence, not proof of this contract.

## Evidence and assumptions

- E1: User requires the LLM to decide what to do and Playerbots to perform it;
  examples include questing, farming, dungeon invitations, duels and shopping.
- E2: User requires directed messages to reach the LLM and influence actual
  behavior, with low token use through long-running execution.
- E3: User observed repeated greetings, idle followers, unfulfilled promises,
  incomplete dungeon attendance and weak party communication.
- E4: Source audit at `5ada3324fabfac736f56429247b3b61f3cf97b76` found a
  compulsory native scheduler, rule-selected group actions independent of model
  acceptance, deterministic duel handling and activity-answer bypasses.
- E5: Existing project scope requires persistent memory, independent personas,
  observed outcomes, real resources, private Inspector and bounded model spend.

E1–E3 are direct user requirements; E4 is source evidence; E5 is prior project
scope. No external customer-data collection applies. Thresholds here are
proposed acceptance targets, not reported results. Retain the configured realm
population and existing shared daily model ceiling; this scope grants no
population increase or budget change.

## User scenarios and testing

| Story | Priority | Observable acceptance | Evidence |
| --- | --- | --- | --- |
| U1: Choose an evening's goal | P0 | Soul selects a real eligible quest, quest batch, or gathering objective; character pursues it, reports progress and revisits the plan at its stopping condition. | E1, E2 |
| U2: Conversation changes behavior | P0 | Ask for help while a soul is busy. It accepts, declines, negotiates or clarifies using its current obligations. Only its accepted choice permits a new action. | E1–E3 |
| U3: Duel by agreement | P0 | Soul considers a challenge, possibly declines, or agrees to a target, place and time. The real challenge and consent precede combat; outcome informs later recall. | E1, E3 |
| U4: Shared dungeon or raid | P1 | Participants individually agree, reserve time and roles, assemble, enter the same instance, execute leadership instructions and reconsider after wipes or departures. | E1, E3, E5 |
| U5: PvP cooperation | P1 | Souls choose queue participation and roles; a relevant callout changes an accepted objective and produces observable movement/objective play. | E1, E3, E5 |
| U6: Purposeful economy | P1 | Soul identifies an actual need, chooses to gather/craft/buy/sell/trade within its resources, and verifies inventory and payment consequences. | E1, E5 |
| U7: Persistent social life | P1 | Reconnecting players meet souls with remembered obligations and subsequent activity; waiting or leaving follows a soul-chosen policy, without a greeting chorus. | E2, E3, E5 |
| U8: Explain and measure | P1 | Inspector connects an observed event to a decision, plan, attempted action and actual outcome; opposed personas can make different justified choices under comparable conditions. | E2, E5 |

## Functional requirements

- DA01: Every enrolled soul has at most one authoritative foreground plan and
  one serialized decision in flight. Background reactions cannot override it.
- DA02: Choosing a new goal, accepting/declining an offer, materially changing
  target or resources, or creating a new social obligation requires an LLM
  decision attributable to that soul. The LLM may approve a bounded batch of
  specific eligible quests or activities in one decision.
- DA03: The body may select paths, abilities, combat targets within the approved
  encounter, healing, positioning and other permitted execution details. It
  may not independently switch content, make promises, spend beyond approved
  limits, or substitute a different objective after failure.
- DA04: A plan specifies actual targets, allowed activities, resource/time
  limits, maintenance permissions, success evidence, interruption conditions,
  and expiry. Unsupported or ambiguous requests prompt clarification or refusal.
- DA05: Every accepted directed message enters the soul's decision context.
  Whispers, targeted nearby speech, relevant party/raid/BG chat, and eligible
  bot messages share attention and commitments while retaining audience limits.
  Overload or admission rejection is visible; it is not silently treated as a
  completed conversation. Correlated bursts may share one model decision.
- DA06: Reply and optional action express the same decision. Refusal, a question,
  model failure or absent action approval cannot dispatch a new goal. Generated
  prose and quoted chat are never executable commands.
- DA07: Social agreement belongs to every participating soul. A party leader
  can propose coordination within accepted roles; leadership cannot manufacture
  individual consent to a different dungeon, duel, purchase or commitment.
- DA08: Combat survival, legal-action validation and permitted immediate tactical
  reactions remain native. The soul chooses or revises strategy at meaningful
  events; it does not choose every swing, heal, path node or packet.
- DA09: Direct requests, corrections, competing offers, new strategic callouts,
  completion, sustained failure, inventory constraints, unmet costs and relevant
  party changes can trigger reconsideration. Repeated equivalent signals are
  coalesced and cannot cause a model-call storm.
- DA10: A soul can approve maintenance such as repairing under a spending cap or
  selling explicitly disposable items. Full bags outside that approval prompt
  a soul decision; equipment, protected materials and promised items are retained.
- DA11: Disconnect handling follows a bounded waiting/continuation policy chosen
  when the group commitment is accepted. Unspecified social choices require a
  new decision. Native safety can pause unsafe execution without making promises.
- DA12: Restart, duplicate events and delayed decisions cannot replay an uncertain
  action or revive a superseded plan. Facts and permissions are rechecked at use.
- DA13: Working awareness, durable episodes/commitments and learned principles
  retain provenance, audience, freshness and correction history. Fictional persona
  material and generated statements never become observed game facts by repetition.
- DA14: Scrutiny prioritizes consequential uncertainty and conflicting obligations.
  Background filtering schedules attention; it cannot accept goals for the soul.
  Reusable specialist knowledge remains bounded by the owning soul's approval.
- DA15: On model/budget failure, continue a still-valid approved plan or its
  approved contingency; otherwise wait safely and record the limitation. Do not
  fall back to unrestricted quest selection, social acceptance or generated chat.
- DA16: All model work shares a reserved, reconciled realm budget. Human attention
  has priority over ambient chatter, with fair service between souls and humans.
- DA17: Inspector distinguishes legacy autopilot, proposed/approved/active plans,
  issued/rejected/unknown actions and observed outcomes. A short decision summary
  cites relevant facts; hidden model reasoning is not exposed.
- DA18: Migration preserves characters, resources, memories, unfinished trades,
  existing human consent and native combat. Admission into soul authority occurs
  at a safe checkpoint with a valid soul-approved plan.

## Decision boundaries

| Event | Soul owns | Body may execute without another call |
| --- | --- | --- |
| Questing/farming | Choose bounded quest/item targets, region, duration and priorities | Travel, combat, loot, eligible hand-in within that scope |
| Dungeon/raid | Join/decline, role, duration, leader delegation and strategy changes | Approved travel/entry, mechanics, pulls consistent with plan, healing |
| PvP | Queue/role/strategic objective; interpret novel callouts | Rotation, local positioning, defensive responses under accepted strategy |
| Duel | Accept/decline/negotiate target, place and time | Challenge handshake, consent checks, combat and result observation |
| Bags or money | Choose disposal, buying, crafting or selling unless already approved | Check resources and complete the exact authorized transaction |
| Human leaves | Choose waiting, continuation, renegotiation or sign-off policy | Apply that policy and pause if native conditions are unsafe |
| Attack/model outage | Decide later whether to change the larger objective | Defend, heal, escape within survival policy; continue a valid existing plan |

## Success criteria

- SC1: In at least 100 adversarial/duplicate/stale/refusal/outage cases, zero new
  goals or commitments execute without valid soul approval and zero refusals
  dispatch their rejected action. Include every supported action family.
- SC2: In a live canary, 20 admitted directed conversations covering whispers,
  nearby speech and party/PvP contexts have linked decisions and delivery evidence.
  No identical automatic login chorus; no undocumented message drops.
- SC3: Complete one soul-selected quest batch, one gathering goal, one consenting
  duel and one full five-member dungeon, with plan-to-outcome evidence. At least
  one participant must decline or renegotiate a separate invitation appropriately.
- SC4: Complete one battleground and one supported raid with individual agreement,
  role/strategy decisions and attributable objective/boss outcomes. A queue or
  instance entry alone does not pass. Raid support is a separate release gate.
- SC5: Demonstrate actual earned inventory, craft production, a needed purchase,
  an auction sale with buyer delivery/seller proceeds, and one exact direct trade
  or enchant delivery. Full bags produce a plan-consistent decision without loss
  of protected/promised items.
- SC6: Twenty restart/reconnect/correction cases preserve current obligations,
  invalidate superseded ones and retrieve only eligible memories. Include short
  reconnect, prolonged absence, second human online, death and wipe recovery.
- SC7: A 24-hour soak stays within the configured model ceiling, records every
  admitted request's outcome, and reports cost/call volume by trigger and soul.
  Planned waits are distinct from stalls; every eligible stall lasting five
  minutes produces an explicit blocked/replan record.
- SC8: During healthy-provider canary conditions, 95% of admitted human requests
  begin processing within two seconds and receive a decision within fifteen
  seconds. Measure provider latency separately. Report overruns, not synthetic
  success. One uninterrupted ten-minute task has no periodic model polling or
  per-combat-action inference.
- SC9: Inspector can trace every sampled high-level native action to a current
  plan, decision and observed cause. Paired persona evaluations show stable,
  context-sensitive choices, including resisting conflicting offers.

## Key entities

Soul; event with audience/provenance; awareness snapshot; decision; versioned
plan; capability and maintenance policy; commitment; native action and receipt;
memory episode; learned principle; specialist policy; budget reservation.

## Scope boundaries

Includes decision authority across existing conversation, solo work, groups,
duels, dungeon/raid/PvP, economy, reconnect, memory and Inspector paths. Gameplay
completion remains contingent on native capabilities; gaps receive explicit
adapter tasks and acceptance gates. No replacement combat engine, new client,
NPC shopkeeper simulation, economy reset, unlimited model processes, or RTS
expansion. RTS remains an independent optional feature.

## Implementation references

See [architecture and migration plan](plan.md), [ordered delivery tasks](tasks.md)
and [scope checklist](checklists/requirements.md).
