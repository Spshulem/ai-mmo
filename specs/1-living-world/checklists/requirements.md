# Specification quality checklist: living world

Purpose: validate the scope package, not certify implementation or live operation.

Created: 2026-09-04 · Feature: [spec.md](../spec.md).

## Content quality

- [x] Umbrella requirements focus on player outcomes; implementation details are separated into the plan/design documents.
- [x] All seven approved experiences have a bounded, individually linked scope.
- [x] User evidence, source evidence, proposed numeric targets, and live proof are distinguished.
- [x] Mandatory scenarios, requirements, success criteria, entities, edge cases, dependencies, and assumptions are present.

## Requirement completeness

- [x] No unresolved product clarification markers remain; reasonable defaults and native capability gates are explicit.
- [x] Requirements are testable and unambiguous, with FR/SC identifiers and task coverage.
- [x] Player-facing success criteria are measurable; implementation performance targets are in the plan.
- [x] Each story has positive, failure/recovery, and independent acceptance scenarios.
- [x] Privacy, authority, race/retry, downtime, schedule, budget, and stale-world edge cases are covered.
- [x] NPC shopkeepers, offline reward invention, all-content certification, and optional RTS are clearly bounded.
- [x] Existing code is reused without calling unfinished adapters or live gates complete.

## Planning readiness

- [x] Research decisions record rationale, alternatives, source/evidence linkage, and safe unsupported outcomes.
- [x] Shared authority, durable state, native receipts, interfaces, and migration order are defined.
- [x] Story dependencies, early vertical slices, parallel opportunities, and the first evening MVP are identified.
- [x] Tasks have unique sequential IDs, required story labels, explicit paths, and appropriate tests.
- [x] Installation/feature flags, progressive operator test host verification, overnight evidence, and safe rollback are included.
- [x] Local document link/task-format checks and source-publication checks pass for the scoped files.

## Validation notes

Scope accounts for: same project/integration branch; incomplete native goal and bot-led group adapters; private-message leakage risk; remaining synchronous program requests; identity versus body capacity; existing economic prototype versus native player resources; conservative budget uncertainty; and honest source/live status. These implementation issues have been assigned work, not fixed by writing this scope.

Template files were unavailable at the checked local/project locations; skill-defined document structure was used. BuildBetter customer data does not apply. Runtime capabilities are assigned bounded spikes with disabled fallbacks, not guessed as supported.

Implementation tasks remain unchecked. No gameplay, cost, capacity, soak, or production-readiness gate passes merely because this checklist passes.
