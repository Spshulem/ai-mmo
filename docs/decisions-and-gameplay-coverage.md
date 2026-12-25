# Typed judgment provider and gameplay evidence

`SOUL_JUDGMENT_PROVIDER=openai_decisions` (the default) selects OpenAI Decisions;
`jev` retains the previous adapter for an explicit rollback. The existing
`SOUL_JEV_MODE`, cohort, confidence and sampling settings are intentionally retained
as rollout settings so a provider change cannot silently enroll different souls.
Keep the fixed 100-soul hybrid cohort, zero outside sampling and 3,000-soul ceiling.

The adapter uses the existing `OPENAI_API_KEY`, `POST /v1/decisions`, model
`gpt-6-luna`, one choice and two independent predicates. It preserves the exact
offered-action criteria, confidence/distribution thresholds, reflection fallback,
and Luna's generative motivation, dialogue and independent social consent.
Responses are matched by question name. Refusals, malformed distributions and
unknown choices fail closed to the existing Luna path, never to another provider.

Accounting uses the endpoint-qualified identity `gpt-6-luna:decisions` at $0.10
per million input tokens; output is free. This does not reprice generative Luna.
The shared UTC-day ledger reserves serialized bytes plus overhead before requests,
retains conservative charges for ambiguous failures and preserves the $10 total
cap and protected interactive reserve. Payment/authentication/access failures back
off for 15 minutes; rate limits back off for one minute before another reservation.
The provider swap is not a budget reset or a guarantee of more gameplay.

Contract and pricing: [OpenAI Decisions guide](https://developers.openai.com/api/docs/guides/decisions)
and [API reference](https://developers.openai.com/api/reference/resources/decisions/methods/create).

## Read-only coverage

`bun run scripts/audit-gameplay-coverage.ts` extracts a bounded 24-hour fixed-cohort
window. `audit-continuous-gameplay.ts` includes the same projection. Neither makes
model calls, dispatches native commands, rearms leases, or grants rollout approval.

| Family | Measured | Still required for full acceptance |
| --- | --- | --- |
| Duel | Original independent Luna decisions, body/boot/lease/pair bindings, reciprocal native damage-end receipts, both reassessments | Exact deployed-revision window and sustained live evidence |
| BG | Accepted choice, dispatch, entry, native-end projection, persisted-result projection, reassessment | Native boot/body-bound match receipt, combat/objective contribution and grounded callout-to-action link |
| Auction | Accepted earned-item intent, listing, verified buyer delivery/available seller mail, reassessment | Funded need-driven purchase, collected seller wallet/net fees and native boot/body attribution |
| Action-hours | Explicit fixed-cohort wall-clock capacity denominator; validated duel elapsed time reported separately | Productive intervals excluding idle time, online/eligible coverage, complete same-revision 24-hour window |

Missing duration coverage returns `null`, not zero. Queue attempts, listings,
available seller mail, uptime and lease durations never produce a gameplay pass.
Authority BG/auction events are system projections; a native-only histogram misses
them. Truncated queries are labeled; no public output includes private chat text.
The audit remains explicitly non-certifying even when a partial stage is observed.
