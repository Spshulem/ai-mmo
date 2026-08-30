# Feature specification: Living player population

## Thesis

An AI MMO is most convincing when deterministic game systems remain reliable while persistent synthetic people give those systems intent, memory, social texture, and surprise. Playerbots is the body; Souls are the mind. The model proposes high-level behavior and language, while AzerothCore and Playerbots remain authoritative for legal actions, movement, combat, questing, groups, LFG, dungeons, inventory, and currency.

## User stories

1. A player returns after hours away and sees a world that has progressed: people quested, grouped, died, leveled, chatted, and attempted dungeons.
2. A player can ask a Soul about its fictional life and receive stable answers across sessions without every Soul sounding like a tavern roleplayer.
3. An operator can inspect which actions were deterministic, which text was model-composed, population tier, profile mix, and a “since you left” activity summary.
4. An operator can run 1,000+ persistent Souls without pretending all 1,000 are fully embodied and ticking at once.

## Functional requirements

- FR-001: Persist a stable fictional player profile per Soul with bounded, non-sensitive fields and generation provenance.
- FR-002: Default the population to player-like speech, with smaller mixed and character-RP cohorts.
- FR-003: Disclose profiles as AI-controlled synthetic players in product/operator surfaces.
- FR-004: Never generate precise addresses, actual employers, private identities, contact information, or undisclosed claims of humanity.
- FR-005: Persist simulated, embodied, and hot population tiers plus admission reason and priority.
- FR-006: Combat, instances, groups, LFG, nearby humans, and scheduled play must outrank background rotation in deterministic admission.
- FR-007: Public chat must enforce no-human, global, zone, per-Soul, and duplicate-message controls.
- FR-008: Public chat must include practical game talk, group requests, achievements, questions, mild off-topic chat, and only profile-appropriate RP.
- FR-009: Inspector must display online/embodied/hot/simulated status, profile mix, RP intensity, public chat, group attempts, and durable activity.
- FR-010: Provide a bounded 24-hour API soak probe and distinguish probe success from client-visible acceptance.
- FR-011: Playerbots remains authoritative for moment-to-moment play; no LLM call may run in the game tick.

## Scale target

- Persistent identity: 1,000+ Souls.
- Simulated/offline: roughly 700–900.
- Embodied per realm: roughly 100–250, adaptive to world-tick latency.
- Hot: roughly 50–150, prioritized by humans, combat, group/LFG, and instances.

These are targets, not claims. The verified single-realm baseline was 49 online characters at roughly one saturated worldserver CPU core, so a 1,000-body rollout is explicitly out of scope.

## Acceptance scenarios

- Two opposite profiles answer the same question with visibly different, stable styles.
- A Soul recalls a human across reconnect and accurately answers a fictional-background question without changing its stored profile.
- General chat runs for a controlled window without duplicate bursts or synchronized spam.
- Natural-language grouping and one complete LFG dungeon run produce correlated Inspector evidence.
- A 24-hour probe has no sidecar/API continuity failures, fatal server signatures, unexpected restarts, or unbounded activity growth.

## Out of scope for this PR

- 1,000 simultaneously ticking Playerbots.
- A production-proven 24-hour run; this PR supplies the harness and gates.
- Autonomous shopkeeper/NPC economics, soul-owned Auction House lifecycle, haggling, inflation control, or real-money systems.
- Deceptive undisclosed human impersonation.
