# US6 — Believable population distribution

Priority: P1 · Requirements: FR-60, FR-61 · Evidence: E1, E4, E5.

## Experience

Roads, quest hubs, cities, and instances have people with visible reasons to be there. Familiar players return at believable times, and a human's party is not abruptly removed to free capacity elsewhere.

## Included

- Stable identity → stable native body → requested session → desired presence → acknowledged actual presence.
- Bounded login/logout control reconciled with native population management; protect combat, groups, instances, active trades, queues, and human conversations.
- Goal-, level-, faction-, schedule-, and social-demand-driven placement. Initial demo concentrates a declared cohort around Westfall; it does not claim realm-wide density from that fixture.
- Incremental capacity gates: 50 → 100 → 250 → 500 → 1,000 actual concurrent bodies. Online count is not inferred from an Inspector page or from stored identities.
- Bounded work per tick/second, backpressure, hysteresis, fair admission, starvation diagnostics, and explicit planned-idle versus stuck classifications.

## Existing foundation and build boundary

Current seeding makes identities and current admission reports observed tiers. Add materialization/promotion, stable mapping, actual schedule evaluation, native admission actuation, and recovery. Preserve deterministic play when the model budget is exhausted; model-active souls are a separate, smaller subset.

## Acceptance

1. Repeated seeding/materialization makes no duplicate identities or bodies; soul mappings and earned progress survive reconnection and restart.
2. At each load tier, use native aggregate counts and progress evidence, stable resource/tick measurements, and a human client; report the highest tier actually passed.
3. Fewer than 5% of eligible active souls are unintentionally stuck for over five minutes. Queue waits, resting, and committed assembly are separately counted.
4. Admission pressure never evicts protected activity. A sustained overload blocks promotion and drains eligible idle bodies without falsifying online status.
5. Complete a 24-hour soak at the highest certified tier, including UTC midnight, a sidecar restart, and a no-model period, before calling that tier production-ready.

## Dependencies and limits

US1 and admission ship together as an early vertical slice; US6's high-load certification comes later. One thousand registered identities with normal schedules usually means fewer than 1,000 online. A declared load-test schedule can exercise 1,000 concurrent bodies; sustained normal concurrency may require more registered identities and must be measured. No claim that current hardware already supports the target.
