# Liveliness improvements: batch 1

Runtime revision `eedcc2f` deployed to the existing realm on September 5, 2026 UTC. This is a bounded delivery repair, not certification of a thriving economy or autonomous dungeons/PvP.

## Changes

- Preflight General channel eligibility using the existing native audience binding, both when selecting an ambient speaker and immediately before generation. Exclude speakers still on cooldown from random candidate selection.
- Revalidate membership after asynchronous generation. Cancel the specific pending reservation on actor/scope/membership changes, stale source context, invalid output, changed group eligibility, or native send rejection.
- Authenticated UUID-scoped cancellation deletes only that reservation, is idempotent, and does not write a delivery acknowledgement, chat history, cooldown or model refund. Duplicate/late cancellation cannot release a newer speaker's slot. Two bounded cancellation attempts handle transient transport failure; expiration remains the fallback when no delivery ID is received or cancellation cannot reach the service.

## Verification and rollout

operator test host passed TypeScript checking, 162 sidecar tests (1,001 assertions), and four executable Lua suites. Added regression coverage for cancellation authentication, invalid identifiers, duplicate/late cancellation, lost membership and rejected native sends. The sidecar image built successfully; the native binary did not change. Previous sidecar image retained as `pre-batch1`; no migrations, character resets, population changes or budget changes.

Live route checks: unauthenticated cancellation returned 401; two authenticated requests for a new, nonexistent UUID returned 200. These tests generated no chat and spent no game-model budget. At 05:04:13 UTC, health was ready, 300 mapped souls were online, no humans were connected, and the daily ledger showed $0.145111 spent, zero reserved and a $10 ceiling.

Sustained post-deployment public conversation remains an observational acceptance check. Passing cancellation tests or excluding ineligible speakers does not prove that sufficient bots actually join General. The next hourly audit must check native delivery frequency and failure counters from the new server start, not mixed pre/post-restart logs. Human whisper receipt and actual group-offer acceptance are still separate client checks.

## PvP readiness: not enabled in this batch

The pinned Playerbots configuration supports autonomous battlegrounds and arenas, but live autonomous queueing remains off. A read-only census excluding map 609 found only two online Horde souls eligible by level, both in the 50s bracket, with two Alliance souls in that bracket. Other populated eligible brackets were Alliance-only. This does not support the pinned default Warsong target of 20 bots (10 per faction). Level eligibility alone also does not certify quests/gear/role readiness.

Do not turn on multiple brackets or invent population by resetting/leveling characters. Next planning step is organic faction/bracket progression and a controlled match design within the fixed cohort; changing native minimum match sizes or cohort progression policy needs an explicit design decision. No PvP match or queue success is claimed here.
