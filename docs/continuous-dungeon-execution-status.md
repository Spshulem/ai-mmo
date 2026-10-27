# Continuous dungeon execution: evidence and remaining gates

PR #5 remains open and unmerged. This ledger does not certify gameplay from
schema names, HTTP responses, candidates, plans, groups, listings or chat.

## Verified runtime baseline

Baseline `9fe50007c0f0af389a6a74ad53118148c25da058` matched the published PR,
deployed checkout and affected running source bytes. Exact-head hosted
[verification passed](https://github.com/Spshulem/ai-mmo/actions/runs/37271390584).
Sidecar was healthy; both affected services had zero restarts. Worldserver has
no configured container healthcheck; running status is not native health proof.

At separate bounded query instants, all 100 cohort souls had native Deadmines
readiness observations, with zero outside-cohort observations and zero execution
permission. None simultaneously met level, lock, spent-talent and idle preflight
conditions. This is current content-specific readiness, not permanent inability,
gear suitability or permission to replace the content/cohort.

Population was 3,000 online bodies, including all 100 cohort members. There were
3,001 mappings, which is not 3,001 online bodies. The shared UTC-day cap remained
$10, with $8.926807 spent and $0.072701 reserved. The protected ten-percent
interactive reserve left $0.000492 autonomous admission headroom. Do not release
uncertain reservations or increase spending to bypass the wait.

Since the latest deployment cutoff there were 100 fresh snapshots, zero fresh
appraisals, zero fresh execution leases and zero native terminal receipts. Fresh
JEV selection, Luna fallback and reassessment cannot be claimed from those
snapshots. Prior explicit budget deferrals are distinct from prior uncertain
Luna fallbacks; no new native execution failure follows from absent dispatch.

## Goals mapped to evidence

| Goal | Observed foundation | Required native acceptance still missing |
| --- | --- | --- |
| Questing | Earlier reward receipt and reassessment; fresh self observations | Correlated acceptance-to-objectives-to-reward lifecycle; repeat/recovery |
| Whisper and /say | Dialogue machinery | Exact recipient/channel delivery and attributable native action where requested |
| Dueling | Paired consent/lease machinery | Reciprocal native duel start and terminal outcome, reassessment |
| Gathering | One-body bounded pilot; earlier no eligible node | Earned acquisition through exact lease, inventory receipt and reassessment |
| Dungeon | Complete 100-member read-only preflight coverage | Five independent consents, atomic claim, exact queue/proposal/entry, final boss and real loot, recovery/repeats |
| Battleground | Separate bounded Warsong choice pilot | Complete match, attributable callout-to-objective action, terminal statistics |
| Auction | Bounded listing machinery | Earned inventory, exact listing-to-sale and money/item settlement |
| Action hours | One population recovery snapshot | Time-weighted attributable native activity and complete living soak |

No percentage completion is assigned: the acceptance denominators and native
outcome witnesses have not all been established. Green CI is not these outcomes.

## Exact-five preparation contract

`validateDungeonConsentSet` is a dormant preparation validator, not an execution
endpoint or authority token. It requires five distinct persisted Luna decisions,
five distinct bodies, matching exact four-peer rosters and a shared one-run UUID,
Deadmines catalog ID 6, same faction, native one-tank/one-healer/three-damage roles,
finite approvals, current boot, separate actor/native generations and fresh
matching self observations. Readiness, missing consent, cancellation, uncertainty
and unsupported native execution must never be converted into approval.

Its result always says `executionAvailable: false`. It deliberately does not
alter hydration, the model prompt, rollout flags, native queueing or the fixed
cohort. The focused tests cover identity, restart, expiry, scope, role and consent
rejection. These synthetic fixtures are not five real consents or a dungeon run.

`claimDungeonRun` now loads five persisted approvals and immutable native event IDs,
locks all five life rows in stable order, rechecks active plans, online body mappings,
scope and competing unexpired execution leases, and atomically inserts five leases
and five matching run records. A retry returns the original leases and expiry;
partial prior claims, cancellation, expiry, restart and acknowledged attempts deny
the whole claim. Neither callers nor JEV can supply approval bodies or freshness
timestamps. No public route invokes this internal transaction, and its result still
says `execution_available: false`. Issued database leases are not native permission.

`commitDungeonDispatch` adds an internal all-five one-shot database commit. It
revalidates the same approvals, original run, five issued leases and current native
facts under the same ordered locks, and rejects even a recent sample when a newer
persisted observation contradicts its generation/readiness. Five acknowledgments
and five matching dispatch records commit together; concurrent retry has one winner,
and lost response cannot authorize replay. Its output still explicitly says native
execution is unobserved; no route, queue packet or native permission is installed.

The next executable slice must connect independent native offerings and persisted
choices to these transactions and establish native per-body finite one-shot authority. Revalidate
at native dispatch, not just at preparation. Only one exact content packet may be
queued on the owner thread; generic `JoinLFG` chooses multiple dungeons and is not
an exact-content adapter. Proposal acceptance must require those same five live
leases. Preserve normal role/proposal/teleport and human-consent boundaries.

Native `Player` now owns a dormant `soulDungeon` authority ledger. Its owner-thread
API binds the exact native body/generation, current boot, canonical five-body
roster, five distinct leases, one tank/one healer/three damage roles, one dispatch,
one run, exact Deadmines content and at most five minutes of preparation authority.
Consumption requires the identical binding, fresh native readiness and a successful
durable one-shot reservation callback; failure burns authority rather than retrying.
Cancellation, expiry, boot/generation replacement and bounded replay saturation
fail closed. The ledger does not read or mutate peer Player objects, queue packets,
approve proposals or grant instance/encounter authority. It has no Lua entrypoint
and does not change the existing read-only `execution_available=false` boundary.

The native replay helper now durably reserves per-body run/dispatch identities
and globally unique lease identities using exclusive files in an owned,
non-shared-writable directory. File and directory synchronization must succeed
before admission may lead to queueing. Symlinks and uncertain partial reservations
deny; created markers are never removed to enable a retry. Real filesystem tests
cover reopen/restart, concurrent processes and every marker durability step.

The internal `QueuePreparation` helper compiles against the native implementation
and queues exactly one `CMSG_LFG_JOIN` entry for Deadmines through the normal
session packet queue. It verifies actual body, generation, boot, native role,
level/catalog/locks and idle/protected state, requires a trusted all-five native
authorization callback, consumes durable one-shot authority, then rechecks expiry,
readiness and that same gate after filesystem synchronization. It never seeds
talents, changes strategies or mutates peer Players. Packet-fixture tests prove
the single-entry bytes and denial/replay behavior, not native matchmaking success.
No Lua method is registered and no all-five authorization implementation or live
dispatcher invokes it. The dungeon rollout flag remains off; observation-only
execution availability remains false. Queue, proposal, entry, encounters and loot
remain separate required gates.

The all-five native gate now stores only synchronized immutable owner-published
authority records, not peer Player pointers. Each local ledger can attach to the
process-lifetime gate before admission; native cancellation, expired/replaced
authority, reservation failure and Player-ledger teardown withdraw its shared
run. A known contradictory publication retires that run, and a late old-session
withdrawal cannot cancel a replacement. Current records must agree on exact
run/dispatch/boot/content/roster/roles/leases and be at most five seconds old.
Proposal admission additionally requires all five packets to have been queued.

Native core checks the selected dungeon and queue roster at proposal creation,
then checks actual participant identities again in the common acceptance handler
used by both packet and cached acceptances. Denial follows normal core proposal
decline behavior. Generic multi-content JoinLFG is blocked for selected pilot
bodies only when the dungeon flag is enabled. Default-off and outside-cohort
behavior remain unchanged. No native admission/refresh Lua entrypoint or live
dispatcher is registered yet, so these checks do not establish live consent,
matchmaking, entry or dungeon completion. Native owner-thread refresh and actual
persisted independent-consent dispatch wiring remain required before activation.

Then add native instance/encounter/final-boss/loot receipts, durable settlement and
reassessment. Cancellation, expiry, restart and model failure must never replay a
dispatch or mark a run complete. No execution rollout is justified by this module.

## Earned state at native proposal acceptance

Both upstream proposal-acceptance branches invoke the random-bot refresh when
the actor is not yet grouped. The inspected refresh repairs durability without
charging, refills health/power and adds generated copper. Accepting a proposal
therefore cannot establish earned economy/progression provenance on its own.

The tracked earned-cohort patch skips that synthetic refresh and its associated
strategy reset for the existing fixed hundred-body soul selector. It does not
change queue/proposal packets, core matching, role checks, normal AI reset or
outside-cohort random-bot behavior. Both branches have distinct installer markers
so partial installation is rejected. Focused compiled tests cover both branches
and cohort/random-bot/group combinations. This is a prerequisite repair, not proof
of a completed dungeon or an earned sale.
