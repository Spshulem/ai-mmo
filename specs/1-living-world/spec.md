# Living world: seven connected player experiences

Date: 2026-09-04 · Branch: `codex/1-living-world` · Status: scoped; implementation and live acceptance pending.

## Goal

2026-09-13 architecture clarification: [Soul decision authority](soul-runtime/decision-authority/spec.md)
governs all new living-world work. Autonomous native execution is restricted to
approved plans; new goals and commitments require soul decisions. The existing
population and budget are unchanged by this scope.

Make AI MMO feel like a persistent community playing Wrath-era World of Warcraft: recognizable players with their own plans, relationships, progress, and reasons to return. Reliable game mechanics and occasional model-assisted judgment should produce observable consequences together.

The first cohesive milestone is **one convincing evening in Westfall and Deadmines, followed by a meaningful reunion the next day**. The eventual capacity target is 1,000 simultaneously active, embodied synthetic players on one realm. That is a capacity goal to validate, distinct from the existing ability to create 1,000 persistent identities.

## Evidence and assumptions

- E1 — User wants a thriving world after an overnight run, with general chat and players doing things.
- E2 — User wants varied, mostly player-like fictional personas, with smaller mixed/RP cohorts.
- E3 — User prioritizes persistent human memory, observation-based soul callbacks, natural-language groups, complete dungeons, opposite personas, and an explanatory Inspector.
- E4 — User approved all seven proposed features and asked to build and scope each one.
- E5 — User subsequently authorized 1,000 mapped souls and a shared $10 per UTC-day model ceiling. Hardware, electricity, and hosting are separate costs; lower historic estimates are not current ceilings.
- E6 — Existing source at the merged PR #4 baseline supplies profiles, memory, strategy compilation, limited group actions, population reporting, chat delivery, and a private Inspector. Source presence is not evidence of live completion.
- E7 — September 7: success means useful collaboration, independent goals/jobs, earned gear, professions/enchanting, demand-serving auctions, successful dungeons/raids and measured BG teamwork. Prefer native WoW/Playerbots capabilities. See [community outcomes](community-outcomes.md).

BuildBetter customer evidence is not applicable to this personal game project. E1–E5 and E7 are direct user requirements; numeric acceptance thresholds below are proposed engineering targets, not measured results. The game/content baseline remains 3.3.5a; this is a richer player community, not a port of modern retail systems or assets.

## User scenarios and testing

| Story | Priority | Player experience and independent acceptance | Evidence |
| --- | --- | --- | --- |
| US1 — [Actual play sessions](features/01-play-sessions.md) | P1 | A familiar player logs in, pursues a real goal, signs off, and resumes the same character and unfinished goal after a restart. | E1, E2, E6 |
| US2 — [Conversations causing actions](features/02-conversation-actions.md) | P1 | Asking for help creates an accepted commitment and visible action, or a truthful decline; whisper content stays private. | E1, E3 |
| US3 — [Friends and guilds](features/03-friends-guilds.md) | P2 | After playing together, the same souls recognize the human next session, prefer suitable previous companions, and maintain real guild membership. | E2, E3 |
| US4 — [Complete dungeon evenings](features/04-dungeon-evenings.md) | P1 | Recruit a five-person group, assemble, enter, recover from a wipe/disconnect, finish the final boss, distribute real loot, and decide what to do next. | E3, E4 |
| US5 — [Player-driven economy](features/05-player-economy.md) | P2 | A crafter gathers materials, makes useful goods, negotiates or lists them, and delivers the actual items for actual gold. | E1, E4 |
| US6 — [Believable population](features/06-population.md) | P1 | Encounter purposeful players across quest areas, roads, towns, and instances, with measured capacity and no eviction of ongoing human activities. | E1, E4, E5 |
| US7 — [Different ways of playing](features/07-playstyles.md) | P1 | Comparable characters make measurably different choices because one is social/helpful and another is competitive, cautious, or time-constrained. | E2, E3, E5 |

P1 stories ship incrementally; US1 supplies the first independently playable slice. A minimal persistent relationship callback from US3 is included in the evening milestone; complete guild life follows later. US7's shared behavior policy is an early dependency even though its full comparison experience is a separate story.

## Functional requirements

### Shared guarantees

- FR-01: Every action and memory must distinguish intention, acceptance, execution, and observed outcome; success requires game evidence. [E3]
- FR-02: Private messages and instance-/group-/guild-limited events reach only eligible observers. Actor claims cannot grant authority over another player. [E3]
- FR-03: A restart, repeated request, delayed response, or model outage must not duplicate a party commitment, economic transfer, or completed reward. Unknown outcomes remain unknown until reconciled. [E1, E5]
- FR-04: Characters continue valid approved plans without per-action model calls, protect human-interaction capacity, and stop authorizing new model spend at the configured daily ceiling. Without an approved plan they wait safely rather than choose unrelated native goals. Billing uncertainty must be visible. [E5; decision-authority DA15–DA16]
- FR-05: The private Inspector explains decisions through goals, relevant observations, accepted plans, and actual outcomes; it does not expose secrets, private messages to unrelated observers, or hidden reasoning. [E3]

### Story requirements

- FR-10: Sessions honor persistent availability, timezone, and time budget; finish or renegotiate commitments before ordinary sign-off. [US1; E1, E2]
- FR-11: Supported goals have observable progress and stopping conditions, including interrupted/resumed goals and explicit failure. No unplayed offline rewards are invented. [US1; E3]
- FR-20: Speech can propose help, grouping, travel, or trade using actual capabilities; agreement creates a bounded, cancellable commitment. [US2; E3]
- FR-21: Actors can decline, negotiate scope, or clarify ambiguous requests; promises never exceed available time, roles, money, items, or permissions. [US2; E2, E3]
- FR-30: Relationships persist from attributable shared events; repeated invitations, refusals, and observation-based callbacks respect audience and cooldowns. [US3; E3]
- FR-31: Guild membership, invitations, departures, and permissions match the game; social affinity alone cannot create membership or control. [US3; E4]
- FR-40: Dungeon groups reserve eligible roles and time, assemble, enter, recover, complete, and conclude using independently verifiable run states. [US4; E3]
- FR-41: Human-led and bot-led runs have explicit authority; a human's character is never auto-controlled, queued, removed, or committed without appropriate consent. [US4; E3]
- FR-50: Gathering, crafting, purchases, sales, and deliveries use real character resources and game rules, with auditable sources, sinks, fees, and settlement. [US5; E4]
- FR-51: Economic choices reflect needs and preferences; concurrent buyers, cancelled listings, stale offers, and lost responses cannot mint goods or money. [US5; E4]
- FR-60: Population management turns desired schedules into actual logins, activity, and safe sign-offs, while preserving stable identities and character progress. [US6; E1]
- FR-61: Report identities, mapped characters, online characters, active sessions, progressing characters, and active model interactions separately; ramp concurrency only after measured gates pass. [US6; E4, E5]
- FR-70: Personas affect content, willingness, pace, spending, sociability, and safe strategy choices across conversations and play. [US7; E2, E3]
- FR-71: Fictional lives remain consistent and disclosed as synthetic; variation must not depend on harassment, deception about being human, or deliberate sabotage of human parties. [US7; E2]
- FR-80: Audit collaboration as audience-correct conversation episodes linked to accepted commitments, native outcomes and participant memory; report coverage and actual denominators. [E7]
- FR-81: Native professions, skills, recipes, stock and funds constrain persistent job goals; useful trades, enchants, earned gear and AH fulfillment require recipient-need and settlement evidence. [E7]
- FR-82: Extend certified dungeon behavior to one supported raid; evaluate PvP objectives and cohort-adjusted outcomes instead of aggregate realm win/loss. [E7]

## Success criteria

These are release targets, with repeatable fixtures and human evidence defined in [quickstart.md](quickstart.md). None is currently certified by this scope.

- SC-01: Ten scheduled test sessions, including restart and daylight-saving cases, resume the correct identity and unfinished goal with zero invented progress.
- SC-02: In 20 eligible help/group requests, at least 18 reach an honest agreement or actionable decline within 30 seconds; acceptance leads to observed action or an explicit timeout explanation. Zero cross-audience disclosures in adversarial tests.
- SC-03: Ten cross-session encounters retrieve the correct shared experience and use it appropriately; an unrelated soul cannot recall a private encounter. Repeat preference and guild membership survive restart.
- SC-04: Complete three Deadmines runs with final-boss and loot evidence: one human-led, one bot-led with an opted-in human, and one with a planned wipe and disconnect/recovery. Also certify actual Dungeon Finder submission/proposal/entry separately from party filling.
- SC-05: Complete 20 real gather/craft/sell/deliver transactions and 100 adversarial duplicate/concurrency/restart cases with zero duplicate delivery, negative balance, or unexplained gold/item creation.
- SC-06: At each promoted population tier, fewer than 5% of eligible active characters remain unintentionally stuck for over five minutes; planned rest, queue waits, and travel are classified separately. Certify a final 24-hour run at the highest passed tier.
- SC-07: In 20 comparable opportunities per paired persona, choices differ in the intended direction for at least 70% of fixtures while class constraints and safety remain intact. A human can see both the behavior and its supporting evidence.
- SC-08: A final 24-hour run, spanning a UTC-day boundary and a service restart, stays within each day's configured model ceiling, preserves deterministic play during a forced no-model period, and produces a reconciled overnight report. Unverified provider charges prevent cost certification.
- SC-09: The complete evening and next-session callback can be demonstrated without operator teleporting, spawning rewards, manually repairing the party, or scripting the souls' dialogue during the measured run.

## Key entities

Persistent player identity and character; play session and goal; observation and audience; opportunity and commitment; action and receipt; relationship and guild; dungeon run and role reservation; market offer and settlement; desired/observed presence; model reservation and activity evidence.

## Edge cases

Conflicting invitations; a healer who is unavailable or wrongly equipped; instance lockouts; exhausted model budget; ambiguous billable timeouts; midnight rollover; sidecar/world restart; stale positions; souls sharing map IDs in separate instances; a human leaving mid-run; depleted inventory after an offer; cancelled auctions; unexpected native randomization; queue starvation; prolonged AFK; duplicate acknowledgements; and DST/overnight sessions are explicit test cases.

## Scope boundaries and dependencies

Included: seven stories, shared safety/recovery work, private Inspector extensions, installation/migration/rollback instructions, exact-version runtime capability verification, and progressive operator test host acceptance.

The [community outcome extension](community-outcomes.md) adds bounded chat auditing,
profession/service collaboration, useful gear progression, one certified raid and
PvP teamwork experiments across those stories. Its acceptance gates are tracked as
T088–T095. Autonomous bot-only completion does not require a human participant.

Deferred: autonomous NPC shopkeepers/property economy, fully simulated offline item/XP production, new modern-retail mechanics, all-dungeon/all-raid certification, public spectator dashboards, voice chat, and automatic hardware procurement. RTS remains an optional existing encore and shares the model ceiling if enabled.

The detailed [implementation plan](plan.md) identifies code dependencies, native capability spikes, release slices, and rollback. The [task list](tasks.md) tracks implementation separately from this approved scope.
