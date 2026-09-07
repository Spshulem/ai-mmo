# Living-world implementation backlog

September 7 scope update: [community outcomes](community-outcomes.md) extends the
backlog with T088–T095. Earlier status paragraphs below describe historical
foundation snapshots; the current realm has 1000 mapped souls under a $10/day
cap. Group/auction observer slices exist, but full gameplay gates remain open.

Historical foundation status, before subsequent runtime slices: T004, T005, and T011 were implemented and verified in isolation; no new native automation was deployed at that checkpoint. See [foundation evidence](../../docs/verification/living-world-foundation.md). Unchecked tasks may contain partial code, but remain open until their full acceptance conditions pass.

Partial work: T003 synthetic fixtures; T006 durable action/lease/receipt/outbox store and isolated recovery tests; T008 async program transport and bounded mapping/report dispatch; T009 strict audience event contract; T010 participant-only conversations and native witness capture; T017/T020 deterministic timezone/DST schedule evaluation. Native action effects, complete event ingest, historical-memory quarantine, persistent sessions, and per-call budget integration are still missing. These partial foundations are not complete gameplay stories.

T022/T056 now also have an offline, dry-run-first native binding adapter in `sidecar/scripts/link-native-souls.ts`, deliberately avoiding the legacy bare-row character creator. Native persistence protection and the 300-soul rollout are still awaiting native build and live verification; see [cohort evidence](../../docs/verification/soul-cohort-300.md).

Read [spec.md](spec.md), [plan.md](plan.md), [data-model.md](data-model.md), [contracts](contracts/living-world.md), [research](research.md), and [acceptance protocol](quickstart.md) first. Paths below are repository-relative for portable installation; proposed paths are created by their tasks. Recheck migration numbering before writing. Test tasks are explicitly required by the specification.

## Phase 1 — Setup and capability evidence

## Current repair slice — conversational continuity

The operator requested these four repairs in order; this slice does not close the broader dungeon, market, or durable-session roadmap.

- [x] C001 Add executable stale-userdata, logout/relogin, queue, timeout and delivery-outcome tests; fix directed whisper callbacks with fresh session-checked actors.
- [x] C002 Add bounded audience-checked General context and expiring delivered group offers; contextual acceptance must revalidate native eligibility and retain existing ownership checks.
- [x] C003 Add at most two synthetic replies per conversation, global/per-actor cooldowns, and no private-to-public history propagation; replace disconnected canned advertisements in the deployed cohort.
- [x] C004 Apply ordinary player-style voice and capability grounding, remove invented loot/portal offers, and test profile precedence and context boundaries.
- [x] C005 Verify the exact committed slice on operator test host, publish to the existing PR, and record native versus client verification separately. Preserve 300 souls and the $10 daily cap.

Evidence and remaining human-client acceptance: [conversational repair deployment](../../docs/verification/chat-repair.md). These checks certify this bounded repair slice, not the broader gameplay stories below.

- [ ] T001 Record the exact integration SHA, runtime pins, effective feature flags, current mappings, and baseline evidence in `docs/verification/living-world-baseline.md`; source and deployment status must be separate.
- [ ] T002 Build the S1–S5 capability matrix in `docs/verification/living-world-capabilities.md` using `runtime/playerbots.lock` and bounded operator test host spikes; record unsupported operations and required native patches.
- [ ] T003 [P] Define isolated deterministic actors, goals, persona pairs, clocks, and adversarial event fixtures in `sidecar/src/living-world/fixtures.ts`; no real human data or game assets.
- [x] T004 [P] Add default-off living-world feature/cohort/limit configuration to `.env.example`, `sidecar/src/env.ts`, and `runtime/docker-compose.override.yml`; validate incompatible enablement and document safe defaults.

## Phase 2 — Shared foundation

Required before automation is enabled. Keep the existing world and manual group path functional with every new flag off.

- [x] T005 Add migration `sql/ai_mmo/025_living_world_work.sql` for durable events/actions/receipts/outbox and per-call model reservations; register and test migrations in the existing migration runner.
- [ ] T006 Implement action state transitions, leases/fencing, transactional outbox, deduplication, deadlines, and indeterminate reconciliation in `sidecar/src/living-world/actions.ts` and `actions.test.ts` in the same directory.
- [ ] T007 Add typed native action dispatch/receipt support in `runtime/patches/mod-ale-living-world-actions.patch` and reconstruct it through `scripts/setup-playerbots-runtime.sh`; certify actor ownership, generations, and unsupported-action rejection.
- [ ] T008 Implement bounded async transport in `lua/scripts/living_world.lua` and convert remaining synchronous paths in `lua/scripts/playerbot_program.lua`; independently cap scans, mapping attempts, requests, retries, and queues.
- [ ] T009 Implement audience-validated event ingest and native snapshots in `sidecar/src/living-world/events.ts`, `sidecar/src/routes/living-world.ts`, and `lua/scripts/living_world.lua`; require authenticated realm, instance/phase, scope, and freshness.
- [ ] T010 Correct private-message eavesdropping and stale/map-only observation handling in `sidecar/src/conversation.ts` and `sidecar/src/routes/soul-observe.ts`; add executable whisper, cross-instance, and expired-membership tests in `sidecar/src/living-world/perception.test.ts`.
- [x] T011 Implement the shared normalized profile policy in `sidecar/src/living-world/policy.ts`; tests are grouped in `foundation.test.ts` in the same directory. Derive behavior from explicit traits, preserve synthetic disclosure and mandatory native autonomy. Integration into all planning consumers remains T045.
- [ ] T012 Persist/reconcile individual model-call reservations in `sidecar/src/model-budget.ts` and `sidecar/src/llm.ts`; test crash, provider timeout, parse failure, missing usage, duplicate settlement, and UTC rollover in `sidecar/src/living-world/budget-recovery.test.ts`.
- [ ] T013 Add priority admission and protected human capacity in `sidecar/src/living-world/budget-priority.ts`; keep every model consumer, embedding, and optional RTS call inside the one global ledger with no-model fallback tests.
- [ ] T014 Extend `sidecar/src/activity.ts` and `sidecar/src/routes/inspector.ts` with sanitized action/evidence projections and explicit stale/unknown states; prove projection failure cannot lose authoritative work or expose private text.
- [ ] T015 Exercise reordered events, duplicate dispatch, stale leases, native restart, and lost acknowledgements in `sidecar/src/living-world/recovery.test.ts`; require persistent native deduplication before enabling irreversible action kinds.
- [ ] T016 Verify the foundation on operator test host at an exact committed SHA and record async/audience/action/budget evidence in `docs/verification/living-world-foundation.md`; leave uncertified capability flags off.

## Phase 3 — US1: Actual play sessions (P1)

Independent test: the same character starts a real goal, makes progress, survives restart, resumes correctly, and signs off safely without any model access.

- [ ] T017 [P] [US1] Add timezone/DST/jitter/overnight/conflicting-schedule tests in `sidecar/src/living-world/sessions.test.ts` using controlled clocks.
- [ ] T018 [P] [US1] Add target eligibility, native progress, stall/retry, and no-invented-reward tests in `sidecar/src/living-world/goals.test.ts`.
- [ ] T019 [US1] Add `sql/ai_mmo/026_living_world_sessions.sql` for unique active sessions, goal evidence, and desired-presence requests; preserve existing `soul_goal` references.
- [ ] T020 [US1] Implement session planning, wind-down, recovery checkpoints, and time commitments in `sidecar/src/living-world/sessions.ts` using the shared profile policy.
- [ ] T021 [US1] Implement a certified quest/travel goal subset in `sidecar/src/living-world/goals.ts` and `runtime/patches/mod-ale-living-world-goals.patch`; require native eligibility and completion events before advancing objectives.
- [ ] T022 [US1] Connect dry-run identity promotion and stable native mappings in `sidecar/scripts/materialize-adventurers.ts` and `sidecar/scripts/scale-living-population.ts`; gate any provisioning/maintenance changes on S1 ownership and progression proof.
- [ ] T023 [US1] Implement small-cohort desired-versus-observed login/logout actuation in `sidecar/src/living-world/admission.ts` and `lua/scripts/living_population.lua`; reconcile with the native random-bot manager and protect committed activity.
- [ ] T024 [US1] Add the session acceptance scenario to `scripts/verify-living-world.sh` and record ten fixtures plus a native restart/rejoin at 5–10 bodies in `docs/verification/living-world-sessions.md`.

## Phase 4 — US2: Conversations causing actions (P1)

Partial implementation: [shared commitment storage](../../docs/verification/shared-commitments.md)
adds migration 027, versioned participant reservations, evidence-gated transitions
and isolated concurrency/restart tests. T025–T027 remain open for native authority,
role/resource terms and integration; persistence alone is not useful cooperation.

Independent test: a human request becomes one grounded commitment and an observed result, or an honest refusal, with audience isolation intact.

- [ ] T025 [US2] Add consent, ambiguity, conflicting-invite, impossible-offer, cancellation, and duplicate tests in `sidecar/src/living-world/commitments.test.ts` before enabling execution.
- [ ] T026 [US2] Add `sql/ai_mmo/027_living_world_commitments.sql` with participant authority, agreed terms, deadlines, and serialized incompatible reservations.
- [ ] T027 [US2] Implement propose/accept/decline/cancel/advance in `sidecar/src/living-world/commitments.ts`; link each state to its event, session, action, and outcome.
- [ ] T028 [US2] Add grounded intent interpretation to `sidecar/src/routes/playerbot.ts` and `sidecar/src/playerbot-group.ts`; use deterministic handling where clear and budgeted model clarification only when needed.
- [ ] T029 [US2] Add enrolled-bot orchestration to `lua/scripts/playerbot_group.lua` through the authenticated action contract; retain current human-command ownership checks and prohibit control of human characters.
- [ ] T030 [US2] Drive bounded public/group opportunities from eligible observations in `lua/scripts/bot_alive_chat.lua` and `sidecar/src/living-world/commitments.ts`; retain delivery acknowledgements, deduplication, cooldowns, and chain limits.
- [ ] T031 [US2] Ground social offers in fresh roles/items/time in `lua/scripts/bot_social.lua` and `sidecar/src/routes/soul-interaction.ts`; apply player-soul disclosure/profile policy without changing optional NPC roleplay globally.
- [ ] T032 [US2] Persist outcome-based conversational follow-up in `sidecar/src/conversation.ts` and `sidecar/src/living-world/events.ts`; only eligible source evidence may enter memory or a destination channel.
- [ ] T033 [US2] Run the 20-request client scenario and adversarial audience cases through `scripts/verify-living-world.sh`; record actual decisions/delivery/action evidence in `docs/verification/living-world-conversations.md`.

## Phase 5 — US4: Complete dungeon evenings (P1)

Independent test: complete Deadmines with actual final-boss/loot proof and recover from a planned wipe/disconnect; test true LFG submission separately.

- [ ] T034 [US4] Add run lifecycle, role eligibility, double booking, leader consent, wipe, replacement, and reconnect tests in `sidecar/src/living-world/dungeons.test.ts`.
- [ ] T035 [US4] Add `sql/ai_mmo/028_living_world_dungeons.sql` for durable run stages, memberships, role/time reservations, timers, and native instance evidence.
- [ ] T036 [US4] Implement the run state machine and explicit failed/abandoned outcomes in `sidecar/src/living-world/dungeons.ts`.
- [ ] T037 [US4] Extend `sidecar/src/playerbot-group.ts` and `lua/scripts/playerbot_group.lua` for capability-backed role-balanced recruitment, preparation, readiness, and human/bot leader boundaries.
- [ ] T038 [US4] Implement certified travel, specific Dungeon Finder submission, proposal, and entry hooks in `runtime/patches/mod-ale-living-world-dungeons.patch`; distinguish party filling, physical entrance, and queued entry.
- [ ] T039 [US4] Add instance-scoped encounter, boss, death/wipe, and loot observation hooks in `lua/scripts/living_world.lua`; correlate only eligible members with the correct native run.
- [ ] T040 [US4] Implement AFK/reconnect grace, compatible replacement, lockout rechecks, and bounded regrouping in `sidecar/src/living-world/dungeons.ts` and `lua/scripts/playerbot_group.lua`.
- [ ] T041 [US4] Require actual final-boss and loot receipts before run completion or celebratory summaries in `sidecar/src/living-world/dungeons.ts`; add lost/duplicate/out-of-order outcome tests.
- [ ] T042 [US4] Add run stages, roles, participant readiness, and missing-evidence states to `sidecar/src/inspector/app.js`, `index.html`, and `styles.css` in the same directory.
- [ ] T043 [US4] Extend `scripts/verify-playerbot-group-dungeon.sh` and `scripts/verify-living-world.sh` for three real runs and the distinct LFG gate; record results in `docs/verification/living-world-dungeons.md` without claiming uncertified content.

## Phase 6 — US7: Different ways of playing (P1)

Independent test: matched actors make intended, measurably different safe choices across 20 comparable opportunities per persona, including a no-model run.

- [ ] T044 [US7] Add paired helpful/competitive and cautious/eager fixtures with declared expected choices in `sidecar/src/living-world/playstyles.test.ts`; hold native capability and opportunity comparable.
- [ ] T045 [US7] Apply the shared profile policy consistently in `sidecar/src/routes/soul-program.ts`, `sidecar/src/routes/soul-interaction.ts`, `sidecar/src/conversation.ts`, and `sidecar/src/living-world/sessions.ts`.
- [ ] T046 [US7] Bind supported pace/preparation/risk choices to safe native strategies in `sidecar/src/playerbot-strategy.ts` and `lua/scripts/playerbot_program.lua`; preserve mandatory baseline and avoid fabricated class roles.
- [ ] T047 [US7] Implement deterministic comparison runs with behavior/outcome evidence in `sidecar/scripts/compare-living-playstyles.ts`; no model-written pass/fail judgments.
- [ ] T048 [US7] Extend the paired-persona Inspector in `sidecar/src/inspector/app.js`, `index.html`, and `styles.css` with policy, opportunity, chosen action, and observed result.
- [ ] T049 [US7] Verify restart consistency, contextual preference changes, synthetic disclosure, and no-model behavioral variation in `sidecar/src/living-world/playstyles.test.ts` and the comparison harness.
- [ ] T050 [US7] Record visible client comparisons and the 70% directional-choice threshold in `docs/verification/living-world-playstyles.md`; failures remain open rather than rewriting expected choices after the run.

## Phase 7 — US6: Believable population (P1)

Independent test: desired schedules cause real, stable online bodies and purposeful distribution, while overload never evicts protected human activity. High-tier certification waits for final cross-feature release gates.

- [ ] T051 [US6] Add fairness, protection, hysteresis, starvation, stale observation, and overload tests in `sidecar/src/living-world/admission.test.ts`.
- [ ] T052 [US6] Extend the admission controller in `sidecar/src/living-world/admission.ts` and `lua/scripts/living_population.lua` with separate bounds on scanned actors, mapping attempts, reports, and in-flight operations.
- [ ] T053 [US6] Add goal/level/faction/schedule/social-demand distribution policy to `sidecar/src/living-world/admission.ts`; use certified travel goals and preserve actual character positions instead of unexplained teleports.
- [ ] T054 [US6] Expose native aggregate online/mapped/progress counts and world-tick timing through `lua/scripts/living_world.lua`, required native patches, and `sidecar/src/routes/population.ts`.
- [ ] T055 [US6] Classify planned rest, queue/assembly/travel, useful progress, and unintended stalls in `sidecar/src/living-world/events.ts`; make recovery bounded and observable.
- [ ] T056 [US6] Add staged provisioning/cohort previews to `sidecar/scripts/scale-living-population.ts` and `sidecar/scripts/materialize-adventurers.ts`; prevent duplicate bodies and distinguish identity count from target concurrency.
- [ ] T057 [US6] Replace paginated-list online inference and enrich `sidecar/scripts/population-soak.ts` with native counts, queue age, progress, idle categories, accepted/completed work, delivered chat, and per-day cost uncertainty.
- [ ] T058 [US6] Implement a bounded operator test host load scenario driver in `scripts/verify-living-world.sh` with warm-up/sample windows and the plan's stop gates; never auto-increase beyond a failing tier.
- [ ] T059 [US6] Add requested/actual presence, region/activity counts, queue/load trends, and certified-tier labels to `sidecar/src/inspector/app.js`, `index.html`, and `styles.css`.
- [ ] T060 [US6] Verify control/distribution/protected-party behavior at the initial 50-body tier and record the baseline in `docs/verification/living-world-population.md`; reserve larger-scale and 24-hour claims for T082–T083.

## Phase 8 — US3: Friends and guilds (P2; reunion subset is MVP)

Independent test: ten next-session encounters recall correctly observed shared events; guild acceptance persists and matches the native roster. T061–T065 may be developed after Phase 4 and belong in the evening MVP before full guild work. Their live deployment also requires the additive dungeon schema from T035 to preserve migration order; it does not require full dungeon orchestration to be enabled.

- [ ] T061 [US3] Add directional-relationship, private-event, repeat-invitation, decline-cooldown, and next-session retrieval tests in `sidecar/src/living-world/social.test.ts`.
- [ ] T062 [US3] Add `sql/ai_mmo/029_living_world_social.sql` extending existing relationships/communities with attributable event evidence and native guild bindings; do not create a second social graph.
- [ ] T063 [US3] Implement event-backed affinity/reliability and bounded repeat-companion selection in `sidecar/src/living-world/social.ts` using existing relationship identities.
- [ ] T064 [US3] Add audience-safe shared-history retrieval and human-memory deletion handling in `sidecar/src/conversation.ts`, `sidecar/src/routes/soul-interaction.ts`, and `sidecar/src/living-world/social.ts`.
- [ ] T065 [US3] Add ten next-session reunion and observer/non-observer callback cases to `scripts/verify-living-world.sh`; record minimal social-MVP evidence in `docs/verification/living-world-social.md`.
- [ ] T066 [US3] Implement S4-certified guild create/invite/accept/leave and permission/roster acknowledgements in `runtime/patches/mod-ale-living-world-guilds.patch`; unsupported operations remain off.
- [ ] T067 [US3] Add native membership reconciliation, recruitment preferences, newcomer access, and scheduled guild activities to `sidecar/src/living-world/social.ts` using session/commitment contracts.
- [ ] T068 [US3] Add private relationship/guild views with evidence, directional preference, and invitation cooldown state to `sidecar/src/inspector/app.js`, `index.html`, and `styles.css`.
- [ ] T069 [US3] Verify guild lifecycle, permissions, declines, and restart continuity through `scripts/verify-living-world.sh`; extend `docs/verification/living-world-social.md` with native roster proof.

## Phase 9 — US5: Player-driven economy (P2)

Independent test: 20 native gather/craft/sell/deliver loops reconcile, and 100 concurrency/retry/crash cases create no duplicate items, negative balances, or unexplained currency.

- [ ] T070 [US5] Add stale-quote, missing-goods, concurrent-buyer, duplicate-effect, full-bag, insufficient-gold, cancellation, and uncertain-delivery tests in `sidecar/src/living-world/market.test.ts`.
- [ ] T071 [US5] Add `sql/ai_mmo/030_living_world_market.sql` for offers/orders/reconciliation references and the native durable effect journal via `runtime/patches/mod-ale-living-world-market.patch`; prove the native transaction boundary before enabling writes.
- [ ] T072 [US5] Expose fresh native gold/inventory/profession/recipe/listing snapshots through `lua/scripts/living_world.lua` and `sidecar/src/living-world/market.ts`; keep legacy property balances separate.
- [ ] T073 [US5] Implement a small S5-certified gather/craft catalog and goal adapters in `sidecar/src/living-world/market.ts` and `runtime/patches/mod-ale-living-world-market.patch`; validate materials, skills, and actual outputs.
- [ ] T074 [US5] Implement native idempotent direct sale/trade with consent and authoritative receipts in `runtime/patches/mod-ale-living-world-market.patch`; reject unsupported atomicity instead of optimistic debit/refund.
- [ ] T075 [US5] Connect bounded offers, need-based purchases, negotiation, and policy spending limits to `sidecar/src/living-world/market.ts` and `sidecar/src/living-world/commitments.ts`.
- [ ] T076 [US5] Implement certified Auction House listing, cancellation, purchase, expiry, and fee reconciliation in `sidecar/src/living-world/market.ts`; explicitly tag/configure AH-bot bootstrap supply in runtime setup documentation.
- [ ] T077 [US5] Reconcile actual trade/mail/AH delivery and full-inventory outcomes in `sidecar/src/living-world/market.ts` and native market hooks; uncertain effects cannot be replayed or refunded blindly.
- [ ] T078 [US5] Add native-to-order reconciliation, source/sink accounting, and operator quarantine for unresolved mismatches in `sidecar/src/living-world/market.ts` and `sidecar/scripts/reconcile-living-market.ts`.
- [ ] T079 [US5] Add offers, actual stock, settlement/effect evidence, fees, and uncertainty to `sidecar/src/inspector/app.js`, `index.html`, and `styles.css`.
- [ ] T080 [US5] Run the 20-loop/100-fault native market suite through `scripts/verify-living-world.sh`; record balanced resource evidence in `docs/verification/living-world-market.md` with legacy economy disabled.

## Phase 10 — Cross-feature release and operations

- [ ] T081 Run the Westfall evening and next-session reunion protocol in `specs/1-living-world/quickstart.md`; record integrated source/native/client evidence in `docs/verification/living-world-evening.md` before extending the demo claims.
- [ ] T082 Run 50/100/250/500/1,000 concurrent-body gates on operator test host through `scripts/verify-living-world.sh`; record each tier's actual count, content mix, tick percentiles, player latency, and failure reasons in `docs/verification/living-world-capacity.md`.
- [ ] T083 Complete the final 24-hour highest-passed-tier soak via `sidecar/scripts/population-soak.ts`, spanning midnight/restart/no-model tests; reconcile provider spending and produce the Inspector overnight report and `docs/verification/living-world-soak.md`.
- [ ] T084 Update `docs/INSTALL.md`, runtime setup scripts, `.env.example`, and `specs/1-living-world/quickstart.md` with implemented migrations/flags, first-cohort setup, client acceptance, and exact supported capabilities; remove any future-only invocation examples as they become real.
- [ ] T085 Verify feature-off rollback, in-flight reconciliation, safe drain, and old/new-version compatibility on the test cohort; write `docs/living-world-runbook.md` without deleting state or dropping active human parties.
- [ ] T086 Run focused/full appropriate remote tests, publication/secret scans, and code review at the release SHA; record evidence in `docs/verification/living-world-release.md` and resolve actionable findings before promotion.
- [ ] T087 Update `README.md`, this `tasks.md`, and `docs/living-world-runbook.md` with only verified capabilities, highest certified concurrency, actual daily cost, and remaining gates; promote the integrated release to `main` through a reviewed PR.

## Dependency and parallel-work guide

```text
setup → foundation (including early profile policy)
                    ↓
             US1 + basic admission
                    ↓
             US2 commitments ─────→ US3 reunion → full guilds
                    ↓
             US4 dungeons ────────→ evening + next-day demo
                    ↓
             US7 full comparisons

foundation + US1 → US6 distribution/load tooling
foundation + US1 + US2 → US5 player market
all enabled stories → final capacity gates → 24-hour certification → release
```

Numeric phase order groups tasks by story and urgency; the dependency graph governs which independent work may advance. T081 runs as soon as the MVP dependencies pass; it need not wait for the full market or high-capacity certification. Social migration `029` may be authored early but must not be deployed ahead of the prior registered migrations.

- Setup: T003 and T004 can run independently after baseline/capability inventory.
- US1: T017/T018 are independent test designs; session scheduling and native goal work can proceed separately after the shared schema/contracts land.
- US2: intent interpretation and native orchestration are separate work packages after commitment contracts; serialize edits to shared group/conversation files.
- US4: native queue/encounter adapters and Inspector run display can progress independently once the run contract is stable; final acceptance waits for both.
- US7: policy-to-strategy tests and comparison UI can proceed independently against fixed fixtures; merge shared policy edits in sequence.
- US6: native telemetry/load driver and population UI can progress independently against the aggregate contract; no parallel load ramps on the live realm.
- US3: relationship memory and guild-native capability work can proceed independently after schema/contracts; union their evidence before acceptance.
- US5: snapshots/gathering and read-only market UI can proceed independently; no trade/AH writes before native settlement tests pass.

Only tasks explicitly marked `[P]` have no additional incomplete dependencies within their immediate phase. Later parallel opportunities above require their stated contracts and separate files/worktrees; no automatic delegation or production concurrency is implied.

## Coverage and completion rules

| Requirements | Implement/test tasks |
| --- | --- |
| FR-01–05 | T005–T016, T081–T086 |
| FR-10–11 / SC-01 | T017–T024 |
| FR-20–21 / SC-02 | T025–T033 |
| FR-30–31 / SC-03 | T061–T069 |
| FR-40–41 / SC-04 | T034–T043 |
| FR-50–51 / SC-05 | T070–T080 |
| FR-60–61 / SC-06 | T051–T060, T082–T083 |
| FR-70–71 / SC-07 | T011, T044–T050 |
| SC-08 / SC-09 | T012–T013, T065, T081–T083 |
| FR-80–82 / community extension | T088–T095, extending US1–US7 |

Original backlog: 87 tasks; September 7 extension adds eight, for 95 total. A checked implementation task needs linked evidence appropriate to its risk. A running soak, open PR, passing unit test, or source-only patch does not close client/native acceptance tasks.

## September 7 — community outcome extension (FR-80–82)

All remain open. See [acceptance and evidence definitions](community-outcomes.md).
Reuse/extend the original tasks; these add missing outcomes, not duplicate runtimes.

- [ ] T088 Extend T009/T010/T032: bounded private synthetic-public episode capture with native delivery, audience/reply/commitment IDs, redaction, retention, cap/drop counters and a stratified semantic audit. Hashes/depth alone cannot certify relevance. Verify mixed-human exclusion and restart evidence.
- [ ] T089 Extend T016/T023/T058: fair budget-aware recovery for 1000 souls, queue age and reasons for protection/deferral; measurable max-level goals. Compare recovery success and goal throughput to the six-per-hour global baseline under the same cap.
- [ ] T090 Extend T021/T072/T073: persistent job preferences and independent goals from native skills, learned recipes, reserves and unmet demand; verify no invented skill/materials and no forced identical specialization.
- [ ] T091 Extend T034–T043: autonomous shared quest and three bot-only dungeon runs with role/contribution, wipe recovery, final boss, real loot/equipping and next-session participant recall. Preserve separate human-consent acceptance.
- [ ] T092 Extend T074–T080: useful-item gifts/trades, requested enchanting, profession advancement, demand-serving AH and recipient gear use. Trace native input/output/fees/provenance; retain 20-loop/100-fault gates and exclude circular trades/GM grants from productivity.
- [ ] T093 Extend S3 and run orchestration after T091: select one pinned-supported level-80 raid and certify three clears with real roles, boss/wipe/lockout, loot and recovery evidence; no all-content completion claim.
- [ ] T094 Add PvP outcome receipts and matched-cohort analysis: queue/entry/objectives/AFK/leavers/results, faction/bracket/gear controls and uncertainty. Compare at least 20 completed authorized trials before claiming policy improvement; aggregate realm wins/losses is not a target.
- [ ] T095 Extend T065/T079/T083: Inspector outcome dashboard and retained hourly audit artifacts with denominators, provenance and unknowns. Evaluate deterministic-only versus soul-enabled cohorts, then a 24-hour restart-aware community soak; summarize the top three confirmed deficits.
