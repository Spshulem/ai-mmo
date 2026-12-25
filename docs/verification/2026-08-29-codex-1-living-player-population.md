# Verification Report: Living player population

**Date:** 2026-08-29

**Plan:** [`specs/1-living-player-population/plan.md`](../../specs/1-living-player-population/plan.md)

**PR:** [#3](https://github.com/Spshulem/ai-mmo/pull/3)
**Deployed SHA:** `18e69e3fa24e4e15f3380907391d3086dc40e197`

## Summary

- 15 live/code verification items passed.
- 2 concerns remain: worldserver CPU headroom and an authenticated favicon request.
- 0 confirmed implementation failures remain; one live-found empty-response defect was fixed and redeployed.
- 3 client/time gates remain pending: one-hour human observation, full dungeon scenario, and completed 24-hour soak.

## Working as expected

| Feature | Proof | Result |
|---|---|---|
| Exact deployment | Remote checkout equals the PR SHA above | Pass |
| Ordered schema | Migration runner applied `022_living_player_population.sql`; prior 21 checksums verified | Pass |
| Stable profile generation | Dry run and apply both produced 69 profiles: 49 player-like, 15 mixed, 5 character-RP | Pass |
| Profile disclosure | Inspector states profiles are synthetic and fictional | Pass |
| Sidecar health | Healthy after migration and recreate; zero restarts | Pass |
| Worldserver health | Running after two intentional recreates; zero unexpected restarts | Pass |
| Live admission bridge | Reconciled from 69 simulated to a live mix including embodied/hot bots; bridge is bounded to four changed bots per tick | Pass |
| Lua loading | Both `bot_alive_chat.lua` and `living_population.lua` emitted ready markers | Pass |
| Inspector shell | `GET /inspector` returned 200 without exposing data | Pass |
| Inspector authorization | Unauthenticated snapshot returned 401; authenticated snapshot returned 200 | Pass |
| No-human chat guard | Humans-only General request returned 429 `no_humans` before model composition | Pass |
| Live Luna/medium composition | After the live-found budget fix, General composition returned 200 with a non-empty 132-character line | Pass |
| Overnight public activity | Enabling overnight mode caused the Lua timer to add a new `public_chat.posted` activity event with zero humans online | Pass |
| Inspector rendering | Live UI showed bodies, tiers, public posts, profile mix, RP intensity, goals, programs, and activity | Pass |
| Responsive layout | No document-level overflow at 1440x900, 768x1024, or 375x812 | Pass |

## Live-found defect and resolution

The first permitted public-chat smoke returned HTTP 200 with an empty line. Luna at medium reasoning was consuming the original 120-token completion budget before emitting text. The route now allocates 300 bounded completion tokens while still requesting one brief line, and returns 503 `model_empty_response` before recording or delivery if output is blank. The fix was regression-tested, pushed, redeployed, and passed the same live request surface.

## Screenshots

- [Desktop](screenshots/codex-1-living-player-population/inspector-live-desktop.png)
- [Tablet](screenshots/codex-1-living-player-population/inspector-live-tablet.png)
- [Mobile](screenshots/codex-1-living-player-population/inspector-live-mobile.png)

## Concerns

| Concern | Evidence | Handling |
|---|---|---|
| Worldserver CPU headroom | Pre-deploy baseline remained around 97% of one core at the existing population | Keep embodied ceiling unchanged; use simulated/embodied/hot tiers rather than increasing to 1,000 active bodies |
| Favicon request | Browser console recorded one 401 for `/favicon.ico` | Cosmetic only; the protected API and data-free shell behaved correctly |

## Pending gates

- Observe humans-only public chat for one hour with a real client online.
- Verify cross-session memory and opposite persona answers from the client.
- Complete natural-language group formation and a full LFG dungeon run.
- Allow the background 24-hour soak started at `2026-08-30T05:39:57Z` to finish, then inspect its final JSON plus container restarts, fatal logs, tick latency, activity growth, and chat spacing.

## Soak status

The dedicated `ai-mmo-population-soak-18e69e3` container is running on the private host. This report intentionally does not mark the soak passed before the process finishes.

## Follow-up fixes from the running soak

The running soak exposed nonfatal control churn and observability gaps. A follow-up change narrows the model-visible strategy schema so the engine-owned `new rpg` baseline cannot be proposed, filters already-applied strategy changes, exponentially backs off repeated idle recovery, records token and estimated-cost provenance, and gives future soaks a dedicated Compose service without the sidecar health check. These changes require a new deployment and are not evidence from the still-running `18e69e3` soak.
