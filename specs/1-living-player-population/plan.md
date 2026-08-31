# Implementation plan

## Architecture

```text
durable Soul + synthetic profile + memory + schedule
                         |
                  high-level compiler
                         |
     deterministic admission and public-chat policy
                         |
     Playerbots body: quest, group, LFG, dungeon, combat
                         |
         activity ledger and Soul Inspector
```

## Phases

1. Add migration 022 for player profiles, population state, and chat state.
2. Add deterministic seeded generation, schema validation, admission priority, chat eligibility, and normalized deduplication.
3. Route ambient mapped-Playerbot chat through the sidecar and replace the static fantasy/RP line pool.
4. Add population status/admission APIs, Inspector profile/tier views, and durable activity types.
5. Add dry-run-first seeding, a bounded soak probe, docs, tests, and publication safety checks.

## Rollout

Migrate and seed with public chatter disabled. Inspect distribution. Deploy sidecar/Lua. Verify one directed conversation and one admission transition. Enable public chat with humans-only mode. Observe for one hour. Then explicitly opt into overnight simulation and run the 24-hour probe. Roll back immediately by setting `AI_MMO_PLAYERBOT_PUBLIC_CHAT=0`; stored profiles are inert data and do not need deletion.
