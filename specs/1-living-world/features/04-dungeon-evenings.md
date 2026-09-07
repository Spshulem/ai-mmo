# US4 — Complete dungeon evenings

Priority: P1 · Requirements: FR-40, FR-41 · Evidence: E3, E4.

## Experience

Ask for a run, watch suitable players gather, travel or queue, finish the dungeon together, discuss a real drop, and decide whether to do another. A wipe or brief disconnect is recoverable without operator intervention.

## Included

- A persistent run plan: recruitment, role/time reservation, assembly, preparation, travel/queue, entry, encounters, recovery, final boss, loot, return, and follow-up.
- Native class/spec/level/gear/lockout eligibility. Preference for healing is not proof that a body can heal.
- Human-led and bot-led groups with bounded authority, explicit human consent, leader handoff, and no double booking.
- Missing-member replacement, AFK/disconnect grace, wipe recovery, regrouping, and explicit abandoned/failed outcomes.
- First certified content: level-appropriate Deadmines. Dungeon Finder submission/proposal/entry is a distinct capability and acceptance gate from forming a group.

## Existing foundation and build boundary

Reuse current invite/fill/follow/role/leave checks and native Playerbots encounter behavior. `lfg 5` fills a party; it does not submit a Dungeon Finder queue. Add bot-led orchestration, durable run state, target/queue adapters, and authoritative encounter/loot events. Merely being inside a dungeon is not completion.

## Acceptance

1. Complete three measured Deadmines runs: human-led; bot-led with opted-in human; and planned wipe plus human disconnect/rejoin.
2. For each, record participants, actual roles, entry, final-boss death, and real loot settlement. No manual summoning, generated rewards, or GM party repair during the run.
3. Separately demonstrate actual Dungeon Finder selection, submission, role/proposal handling, and entry on supported content. Record the physical-entrance path separately.
4. Duplicate callbacks, stale party state, unavailable replacement, and changed instance lockout never mark a failed run complete or commandeer a human character.

## Dependencies and limits

Depends on sessions, commitments, behavior policy, protected presence, and pinned native adapters. A supported subset ships first; every additional dungeon requires its own certification. The September 7 [community extension](../community-outcomes.md) adds bot-only dungeon acceptance and one supported level-80 raid after dungeon certification. All-content completion remains deferred.
