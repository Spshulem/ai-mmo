# US1 — Actual play sessions

Priority: P1 · Requirements: FR-10, FR-11 · Evidence: E1, E2, E6.

## Experience

A player logs in after their fictional workday, checks unfinished quests, chooses a goal suited to their time, and follows through. Tomorrow they return as the same character with the same inventory and remembered plans.

## Included

- Stable schedules with timezone, weekday/weekend variation, bounded seeded jitter, time budget, and explicit opt-in availability overrides.
- One active session per soul. Goals include supported quest progress, preparing for an instance, gathering a needed material, and social help; unsupported goals are visibly unavailable.
- Progress-based replanning, realistic breaks, graceful sign-off, and a short next-session plan. Travel is real and consumes session time.
- An accepted group, trade, or human conversation delays routine logout; hard operator drain follows a visible recovery policy.
- Deterministic scheduling and goal selection remain available when the model is absent.

## Existing foundation and build boundary

Reuse profile schedules, `soul_goal`, character mappings, and compiled strategy programs. Build the scheduler, session persistence, target-specific native goal adapters, admission requests, and completion evidence. Today's objective text and strategy toggles do not execute every named quest or destination.

## Acceptance

1. Start a session, accept a supported quest goal, make real progress, restart the sidecar, and resume the same remaining work without changing character or duplicating rewards.
2. Cover ten schedule fixtures including DST, crossing midnight, logout while idle, and a dungeon extending past availability.
3. A stalled goal yields a bounded retry, an alternative, or a truthful failure with evidence; it does not repeatedly reset the body or claim completion.
4. With models disabled, sessions still begin, pursue deterministic goals, and end safely.

## Dependencies and limits

Requires the shared action/receipt foundation, early US7 policy, and US6 admission controller. Ship a single supported quest/travel loop before adding more goal kinds. Existing random-bot maintenance must not silently replace a persistent soul's earned progression.
