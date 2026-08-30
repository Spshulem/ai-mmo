# Research and decisions

## Existing Playerbots surface

Playerbots already provides rotating active rosters, force-active behavior near humans, combat/group/LFG/instance priority, SmartScale based on world latency, questing, travel, roles, proposal handling, dungeon teleport, guild, mail, trade, vendors, PvP, and dungeon-specific strategies. Reimplementing these in the model would reduce reliability and scale.

## Decision: player profiles, not human impersonation

Profiles use broad fictional background fields that produce consistent conversation without copying a person. Operator surfaces always carry the synthetic disclosure. In-world speech can be natural, but product documentation and server rules must clearly disclose that AI players are present.

## Decision: tiered population

One thousand durable identities is affordable; one thousand fully ticking bots is not established on the current single-realm baseline. Simulated Souls advance bounded background state. Embodied Souls have Playerbot bodies. Hot Souls receive full priority because a human, group, combat, LFG, or instance makes latency matter.

## Decision: bounded public chat

Public text is useful only if it increases social texture. Static repeated lines and synchronized bursts destroy the illusion. Eligibility and rate limits are deterministic; the model composes only after admission. Hash-based deduplication is retained for 24 hours.

## Future economy

`mod-ah-bot` should provide baseline liquidity once its required account/GUID configuration is valid. A later Soul Market Director may express bounded preferences, but deterministic code must validate inventory ownership, gold, price bands, exposure, auction eligibility, transaction authority, wash-trading rules, and audit trails. Autonomous shopkeepers additionally require income, costs, restocking, negotiation bounds, bankruptcy/recovery policy, and inflation telemetry.
