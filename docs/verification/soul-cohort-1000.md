# 1,000-soul staged rollout

Status: **1,000 mapped native characters verified online on September 6, 2026 UTC.** This is a successful staged bring-up, not sustained production-load certification.

This expands the existing realm, preserving characters, progression, soul memory and the shared **$10 per UTC-day model cap**. Population is measured by native online characters joined to soul bindings and independently checked through the world console. Configuration values and profile counts alone are not acceptance evidence.

## Provisioning

The pinned native Playerbots factory created 700 additional characters across 70 additional accounts. Existing 301 characters remained in place. Account deletion stayed disabled, random account passwords stayed enabled, and character-progress preservation stayed enabled. No bulk leveling, gearing or currency injection was used.

There were 672 eligible unused synthetic identities. Another 28 were generated deterministically, preserving 27 existing identities that already had memories or other established state. Offline binding then linked 10, 300, 300 and 90 native bodies. Every binding batch reported zero model calls and zero native character writes. The final pool contains 1,001 mapped native characters, with one spare; the durable store contains 1,028 souls, including the preserved non-pool identities. This is not a claim of 1,028 concurrent players.

Before provisioning, the soul, character, authentication and Playerbot databases were backed up together. Configuration and the consumed PvP-trial marker were also preserved privately. The native binary and sidecar application were not rebuilt for this population ramp.

## Short load gates

Candidate gates require healthy sidecar/database, unchanged budget, zero unmapped online bots, matching native and database population counts, no connected humans during maintenance, p95 below 100 ms and p99 below 200 ms.

| Online souls | UTC sample | p95 | p99 | Maximum | Result |
| --- | --- | --- | --- | --- | --- |
| 300 | September 6, 15:56 | 37 ms | 40 ms | 40 ms | Passed baseline |
| 500 | September 6, 16:03 | 40 ms | 45 ms | 49 ms | Passed |
| 750 | September 6, 16:04 | 87 ms | 99 ms | 114 ms | Passed |
| 1,000 | September 6, 16:06 | 86 ms | 95 ms | 107 ms | Passed |

The native samples each cover the most recent 500 world ticks, not a sustained load test. An initial 500-stage console collection failed to capture timing; it was correctly rejected and repeated using a terminal-backed console connection. No successful gate was inferred from absent telemetry.

At the final gate, all 1,000 online characters were soul-linked, with zero unmapped online bots or other sessions. The sidecar was healthy on schema `026_soul_duel_commitments.sql`. Recorded UTC-day model spend was $0.520375, with zero reserved, against the unchanged $10 cap; this is not a projected daily cost at 1,000 souls. The native server used approximately one CPU core and 3.83 GiB RAM; sidecar memory was about 88 MiB. These early post-start figures can rise as gameplay and caches warm.

## Gameplay and monitoring boundaries

Before this ramp, the measured-goal loop observed progress for 159 distinct bots, four native level milestones and quest-completion callbacks from six bots in a bounded 12-minute window. Movement did not count as progress. This establishes some real solo progression, not purposeful activity for every soul.

Newly admitted souls need time for mapping caches, strategy acknowledgements and native gameplay initialization. Account creation and online counts do not certify every class spell, group interaction, client whisper, task outcome or dungeon run. Long-soak performance, post-ramp completion/failure receipts, client-observed targeted `/say`, max-level objectives, sustained cooperation and an earned auction economy remain separate acceptance gates.

Private hourly snapshots now cover up to 1,200 mapped records. The native sample summarizer accepts an explicit expected population and reports partial cache coverage as incomplete, not success. Reports must distinguish completed-hour, partial-hour and pre/post-restart coverage.

The prior guarded Warsong trial remains closed. Its consumed marker is unchanged; population expansion does **not** rearm it or establish that battlegrounds are running. A new separately bounded trial still requires explicit authorization.
