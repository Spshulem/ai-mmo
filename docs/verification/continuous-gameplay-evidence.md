# Continuous gameplay acceptance

This is an acceptance ledger, not a claim of completed gameplay. Keep the
3,000-soul ceiling, fixed 100-soul hybrid cohort, zero outside-cohort JEV
sampling and shared $10 UTC-day model budget. Luna owns motivation, new plans,
dialogue, reflection and uncertain decisions; JEV may select approved plans.

## Required native chains

| Goal | Evidence required before certification |
| --- | --- |
| Questing | Soul decision → exact current-boot lease → native acceptance → objective execution → reward → reassessment |
| Directed social play | Targeted whisper and /say → native delivery → attributable response; speech alone is not an action |
| Dungeon | Five independent participation decisions → agreed roles/assembly → native entry → route/boss/loot completion → reassessment |
| Battleground | Individual consent → queue → native entry → attributable tactical callout and resulting action → match end → reassessment |
| Dueling | Both participants independently agree → exact native duel → terminal result → reassessment |
| Gathering | Chosen resource objective → exact lease → native harvest/loot → inventory custody → reassessment |
| Auction house | Earned inventory → owner decision → listing → independently motivated buyer → delivery and seller proceeds → reassessment |
| Continuous living | Causally linked successive activities, justified continuation/change, restart/outage recovery and completed 24-hour soaks |

No HTTP response, candidate, plan, command, queue attempt, group row, listing or
chat message substitutes for a terminal native result. Refusal and waiting are
valid choices; “100%” means complete capability and evidence coverage, never
forced acceptance or guaranteed wins/sales. The full multi-session criteria in
the continuous-lives specification remain required.

## Repeatable current-boot quest audit

Run `bun run scripts/audit-continuous-gameplay.ts` in the deployed sidecar
environment. It is read-only and makes no model calls. It emits safe aggregate
counts, observation age, JEV uncertainty/fallback counts, model-attributable
leases, strictly correlated native quest receipts and subsequent decisions.
It requires the distinct 100-soul cohort rather than guessing scope.

A full quest chain requires acceptance and reward for the same lease, target,
owner, actor generation, activity version and boot, within its original time
window, followed by a committed reassessment. A reward for an old held quest is
reported separately and cannot certify an acceptance-to-reward lifecycle.

Exit 2 means full gameplay certification remains incomplete. Other activity
audits are explicitly absent from this runner; it never silently treats missing
coverage as zero, passing, or disabled by user choice. Pair results with the
PR head, deployed checkout and installed service source/binary verification.

## October 4 recovery baseline

The worldserver restart restored observations and decisions. Subsequent native
leases produced admitted-but-expired and retired failure receipts with
reassessment. Sampled actors had allowed general activity, and one captured
native objective showed movement. Many objective snapshots were stale, so they
cannot establish current movement or identify a universal scheduler failure.
At this baseline no full current-boot gameplay chain is certified. Investigate
quest travel/objective/turn-in execution first; do not increase lease duration,
weaken load/consent gates, manufacture goods, replay old actions, or expand the
rollout to obtain a passing demonstration.
