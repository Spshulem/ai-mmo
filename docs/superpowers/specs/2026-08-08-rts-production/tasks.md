# AI MMO Integrated Demo — Implementation Tasks

**Input:** RTS production specification plus the Souls-on-Playerbots integration plan and the verified demo-host defects from 2026-08-14.

## Phase 1 — Setup and release baseline

- [x] T001 Record the canonical branch, dirty paths, deployed revision, database revision, container health, and rollback commands in `docs/demo-release-evidence.md`
- [x] T002 Verify and minimally complete repository ignore rules for Bun, Docker, addon packages, test artifacts, runtime data, and secrets in `.gitignore` and `.dockerignore`
- [x] T003 Add executable sidecar scripts for typecheck and the RTS unit, integration, concurrency, recovery, addon, and adapter suites in `sidecar/package.json`
- [x] T004 Add an ordered checksummed AI MMO migration ledger and fail-fast migration runner in `scripts/apply-ai-mmo-migrations.sh` and `sql/ai_mmo/018_schema_migrations.sql`
- [x] T005 Preserve the deployed Warden compatibility setting and document its Wine-only rationale in `runtime/docker-compose.override.yml` and `docs/playerbots-consolidation-runbook.md`

## Phase 2 — Foundational acceptance harnesses

- [x] T006 [P] Add regression tests for canonical Playerbot names and collision-safe 12-character materialization in `sidecar/src/playerbot-name.test.ts`
- [x] T007 [P] Add regression tests proving the deterministic Playerbot baseline cannot lose autonomous scheduling and that translated strategies are acknowledged in `sidecar/src/soul-program.test.ts`
- [x] T008 [P] Add directed Playerbot conversation tests for two-turn memory, reflection enqueueing, and character-position gossip in `sidecar/src/playerbot-conversation.test.ts`
- [x] T009 [P] Add a non-destructive Playerbot party/LFG/dungeon acceptance probe with structured evidence in `scripts/verify-playerbot-group-dungeon.sh`
- [x] T010 [P] Add deterministic RTS fixtures and clock/RNG helpers in `sidecar/src/rts/testing.ts` and `sidecar/src/rts/fixtures.ts`
- [x] T011 [P] Add addon protocol fixtures for duplicate, stale, reordered, chunked, reconnect, and mismatch messages in `addons/AIRTSHud/tests/fixtures.lua`

## Phase 3 — User Story 1: Fully conversational, autonomous soul Playerbots (P0)

**Goal:** Every mapped soul can be addressed normally, remembers directed conversations, gossips from its character position, and retains an always-running deterministic Playerbot body.

**Independent test:** Whisper Example Scout twice across a reconnect; the second answer references the first, both rows persist, reflection runs, and Example Scout resumes autonomous activity afterward.

- [x] T012 [US1] Canonicalize generated Playerbot names to one leading capital while preserving deterministic collision suffixes in `sidecar/scripts/materialize-adventurers.ts`
- [x] T013 [US1] Add a guarded offline name-backfill migration for all mapped characters and cache-safe verification queries in `sql/ai_mmo/019_playerbot_name_normalization.sql` and `scripts/normalize-playerbot-names.sh`
- [x] T014 [US1] Make `new rpg` a mandatory engine baseline, constrain LLM policy to preferences, and return applied/ignored strategy details in `sidecar/src/types.ts`, `sidecar/src/playerbot-strategy.ts`, and `sidecar/src/routes/soul-program.ts`
- [x] T015 [US1] Make Lua apply strategy commands individually, verify/query the resulting strategy set, retry failures, and log truthful acknowledgements in `lua/scripts/playerbot_program.lua`
- [x] T016 [US1] Complete directed whisper and near-bot say routing with canonical receiver identity and player GUID propagation in `lua/scripts/playerbot_bridge.lua` and `sidecar/src/routes/playerbot.ts`
- [x] T017 [US1] Complete memory-aware conversation writeback, reflection, and playerbot-position gossip in `sidecar/src/conversation.ts` and `sidecar/src/routes/playerbot.ts`
- [x] T018 [US1] Add mapped-Playerbot observation events for nearby combat, grouping, leveling, death, and quest milestones in `lua/scripts/soul_observe.lua` and `sidecar/src/routes/soul-observe.ts`
- [x] T019 [US1] Add an autonomous-idle recovery policy and diagnostics that preserve intentional rest while recovering stalled bots in `lua/scripts/playerbot_program.lua` and `scripts/setup-playerbots-runtime.sh`
- [ ] T020 [US1] Pass all soul conversation, identity, policy, and idle recovery tests and record live evidence in `docs/demo-release-evidence.md`

## Phase 4 — User Story 2: Playerbot groups and dungeons (P0)

**Goal:** A human can invite a soul bot, share and complete quests, queue for LFG, enter a dungeon with bots, recover from disconnect, and finish or leave cleanly.

**Independent test:** Testplayer forms a party with at least four mapped soul bots, enters a level-appropriate dungeon, completes combat and one objective, reconnects once, and exits with the party and bots still healthy.

- [x] T021 [US2] Define bounded group intents and conversational action responses for invite, accept, follow, role, queue, leave, and status in `sidecar/src/types.ts` and `sidecar/src/routes/playerbot.ts`
- [x] T022 [US2] Translate validated group intents into the pinned mod-playerbots command surface with acknowledgements and timeouts in `lua/scripts/playerbot_bridge.lua` and `lua/scripts/playerbot_group.lua`
- [x] T023 [US2] Configure role-balanced nearby invites, LFG queues, dungeon suggestion, and reconnect-safe bot ownership in `scripts/setup-playerbots-runtime.sh`
- [x] T024 [US2] Add group lifecycle, role composition, LFG entry, dungeon entry, objective, disconnect, and cleanup assertions to `scripts/verify-playerbot-group-dungeon.sh`
- [ ] T025 [US2] Run the live demo-host group/dungeon acceptance scenario and capture logs, party state, LFG state, and cleanup evidence in `docs/demo-release-evidence.md`

## Phase 5 — User Story 3: Deterministic playable RTS core (P0)

**Goal:** Human and deterministic commanders play the same transactional, idempotent economy/combat game through one bounded command contract.

**Independent test:** Headless seeded solo and PvP matches exercise every unit/building, resource, timer, upgrade, attack, victory, defeat, timeout, and surrender invariant reproducibly.

- [x] T026 [P] [US3] Add the v2 aggregate, blueprint catalog, command ledger, event log, snapshot, participant, lease, and AI-plan schema in `sql/ai_mmo/020_rts_v2.sql`
- [x] T027 [P] [US3] Implement versioned blueprint definitions for workers, grunts, archers, catapults, town halls, barracks, lumber mills, towers, shrines, upgrades, and resource nodes in `sidecar/src/rts/blueprints.ts`
- [x] T028 [US3] Implement deterministic simulation state, clock, seeded RNG, economy, queues, food reservations, depletion, combat, victory, and timeout in `sidecar/src/rts/simulation.ts`
- [x] T029 [US3] Implement the transactional idempotent command domain with ownership, epoch, version, capacity, range, cooldown, and target validation in `sidecar/src/rts/domain.ts` and `sidecar/src/rts/store.ts`
- [x] T030 [US3] Replace direct mutation routes with authenticated, rate-limited `/rts/v2` lifecycle, command, and snapshot handlers in `sidecar/src/routes/rts-v2.ts`
- [x] T031 [US3] Implement the shared `CommanderPolicy` contract and deterministic rule-bot commander in `sidecar/src/rts/commander.ts` and `sidecar/src/rts/rule-bot.ts`
- [x] T032 [US3] Add invariant, concurrency, idempotency, deterministic replay, headless solo, and PvP suites in `sidecar/src/rts/*.test.ts`

## Phase 6 — User Story 4: RTS lifecycle, bridge, isolation, and recovery (P0)

**Goal:** Matches are isolated, nonblocking, restart-safe, observable, and always restore participants and clean only their own entities.

**Independent test:** Ten concurrent matches survive injected sidecar/worldserver failures or converge to audited cleanup with zero orphaned objects and restored origins.

- [x] T033 [US4] Implement persisted lifecycle transitions, arena leases, participant origins, reconnect grace, scoped cleanup, snapshots, heartbeats, and startup reconciliation in `sidecar/src/rts/lifecycle.ts` and `sidecar/src/rts/reconcile.ts`
- [x] T034 [US4] Implement authenticated runtime lease, command-batch, event-batch, and reconciliation endpoints in `sidecar/src/routes/rts-runtime.ts`
- [x] T035 [US4] Replace synchronous RTS `curl` calls and volatile global cleanup with a bounded asynchronous, per-match Lua bridge in `lua/scripts/rts_bridge.lua`, `lua/scripts/rts_match.lua`, `lua/scripts/rts_units.lua`, and `lua/scripts/rts_buildings.lua`
- [x] T036 [US4] Add match/epoch tagging, server-authoritative damage and target resolution, origin restoration, and idempotent scoped native cleanup in `lua/scripts/rts_runtime.lua`
- [x] T037 [US4] Add operator list, inspect, abort, reconcile, drain, and orphan-report commands plus structured metrics in `sidecar/src/routes/rts-ops.ts` and `docs/rts-operations.md`
- [x] T038 [US4] Add restart-at-every-state, ten-match isolation, bridge outage, stale epoch, cleanup, and latency-budget tests in `sidecar/src/rts/recovery.test.ts` and `sidecar/src/rts/isolation.test.ts`

## Phase 7 — User Story 5: Production AIRTSHud and complete chat fallback (P1)

**Goal:** A new tester can install the tracked addon and complete a match through clear, reconnect-safe controls at every supported resolution.

**Independent test:** Protocol replay and a live match succeed at 1024x768 and ultrawide, including selection, groups, economy, combat, queues, errors, reconnect, and end state.

- [x] T039 [P] [US5] Create the versioned addon manifest, saved-variable model, install script, and changelog in `addons/AIRTSHud/`
- [x] T040 [US5] Implement the `AIMMO_RTS` versioned envelope, chunking, checksum, sequencing, acknowledgements, snapshot/delta replay, and reconnect state machine in `addons/AIRTSHud/Protocol.lua`
- [x] T041 [P] [US5] Implement movable/scalable resource, timer, objective, connection, selection, group, queue, alert, and end-state UI in `addons/AIRTSHud/UI.lua`
- [x] T042 [US5] Implement mouse/keyboard commands and complete non-spamming chat fallbacks in `addons/AIRTSHud/Commands.lua` and `lua/scripts/rts_match.lua`
- [x] T043 [US5] Add deterministic Lua protocol/UI tests across supported resolutions and transport failure cases in `addons/AIRTSHud/tests/`

## Phase 8 — User Story 6: Soul-agent RTS commanders (P1)

**Goal:** GPT-5.6 Luna compiles rare bounded strategies while deterministic logic owns every tactical action and immediately falls back on any model failure.

**Independent test:** AI-vs-AI matches show legal persona-consistent strategic variation; timeout, refusal, invalid JSON, and rate limiting all finish through the rule bot without delaying simulation.

- [x] T044 [P] [US6] Implement strict `RTSStrategyPlanV1` parsing and fixtures in `sidecar/src/rts/strategy-plan.ts`
- [x] T045 [US6] Implement persisted Luna-medium plan compilation with sanitized snapshots, prompt/schema versions, latency, tokens, and validation status in `sidecar/src/rts/soul-commander.ts`
- [x] T046 [US6] Convert valid plans into bounded commander preferences with deterministic tactical execution and immediate rule-bot fallback in `sidecar/src/rts/commander.ts`
- [x] T047 [US6] Add legality, persona diversity, timeout, refusal, malformed output, rate-limit, cost, and AI-vs-AI balance evals in `sidecar/src/rts/soul-commander.test.ts`

## Phase 9 — Release hardening and demo-host demo deployment

- [x] T048 [P] Prove fresh and upgrade migrations, checksums, rollback behavior, and schema readiness in `sidecar/src/rts/migrations.test.ts`
- [x] T049 [P] Add authenticated rate limits, safe errors, command abuse/fuzz cases, and secret-safe logs in `sidecar/src/routes/rts-v2.ts` and `sidecar/src/rts/security.test.ts`
- [x] T050 Add demo-host deployment, addon packaging, feature flags, drain, rollback, and incident-response steps in `docs/rts-production-runbook.md`
- [x] T051 Deploy the canonical branch and migrations to demo-host with database/config rollback artifacts and healthy service recreation recorded in `docs/demo-release-evidence.md`
- [ ] T052 Run the live soul two-turn-memory and group/dungeon release gates on demo-host and record evidence in `docs/demo-release-evidence.md`
- [ ] T053 Run a real in-game solo match on all three arenas plus PvP, reconnect, restart, and origin-restoration gates on demo-host and record evidence in `docs/demo-release-evidence.md`
- [ ] T054 Run ten isolated AI-vs-AI matches and the bounded one-hour load gate; schedule the separate 24-hour soak without blocking release reporting in `docs/demo-release-evidence.md`
- [x] T055 Run the Git safety guard over every staged path and publication range, review the complete diff, and commit only the integrated demo scope

## Dependencies

- Phase 1 blocks all mutation and deployment work.
- Phase 2 tests precede their corresponding implementations.
- US1 and US2 may proceed in parallel after Phase 2; US2 depends on US1 canonical naming for conversational group commands.
- US3 may proceed in parallel with US1/US2 after Phase 2.
- US4 depends on the US3 command/domain contract.
- US5 depends on the US3 snapshot/command contract and US4 bridge.
- US6 depends on US3 `CommanderPolicy`; it may proceed in parallel with US4/US5 afterward.
- Release deployment requires US1–US6 test gates and migration validation.

## Parallel execution examples

- T006–T011 touch separate test surfaces and can run concurrently.
- T012–T020 (souls), T021–T025 (groups), and T026–T032 (RTS core) can be split across agents after foundational fixtures land.
- T039 and T041 can proceed independently once the addon state contract is fixed.
- T044 can proceed while runtime recovery work continues.

## Implementation strategy

1. Restore the working conversational/autonomous Playerbot demo first (US1).
2. Prove group/dungeon behavior on the same stable body (US2).
3. Land the deterministic RTS core and rule bot before any model commander (US3).
4. Make lifecycle/recovery nonblocking and isolated (US4).
5. Add the tracked HUD (US5), then the soul commander (US6).
6. Deploy only tested migrations and source, then run bounded live gates and report the separate 24-hour soak as scheduled evidence.
