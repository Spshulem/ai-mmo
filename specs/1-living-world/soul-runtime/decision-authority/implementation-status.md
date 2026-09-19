# Decision authority implementation status

## Delivered code, not full authority certification

### Continuous-life foundation

Migration 040 and the internal `/soul/life` route add a durable per-soul event
inbox, server-owned priority/deadlines, versioned motivation and directional
relationship revisions, bounded activity lifecycle records, refusal-context
suppression and stale appraisal rejection. The authenticated Inspector exposes
redacted event/decision/activity provenance while excluding event payloads,
private speech and model rationale. Existing `soul_goal` text is only legacy
input; version zero requires an attributable model self-assessment rather than a
fabricated migration default.

This foundation does not yet grant a native activity lease. Playerbots remain
the deterministic executor only after each adapter is wired to the new plan
version and cancellation fence. A recorded activity is not proof that a quest,
dungeon, battleground or sale occurred. Full gates remain in `tasks.md`.

The first adapter adds a typed model choice, a durable decision ledger,
per-soul concurrent-request exclusion, one-shot claims bound to actors and a
native snapshot, expiry, dispatch receipts, and native chat-delivery receipts.
Only transport-accepted private replies enter pair memory. Inspector returns
bounded decision metadata, never private message/reply/reason text.

The directed-chat cohort defaults empty. Operators may enable a bounded
experimental chat canary after native build and refusal/replay tests, explicitly
separate from full gameplay-plan promotion. No population promotion is certified.
The five offered capabilities are individual invite, join, follow, leave and
duel attempts, not a promise of dungeon completion. This is not yet a foreground
plan lease and does not replace native RPG, travel or economic autonomy.

## Confirmed independent authority paths

Native chat fencing is now implemented in the tracked core, ALE and Playerbot
patches. The ALE adapter creates a five-second single-use permit; both native
command overloads and the deferred command queue check it. The queue carries
the exact decision ID and resolves the sender anew. A different native sender
session, changed command, expired permit, duplicate callback or missing native
binding cannot reuse it. Native security checks remain in force. The per-Player
ledger retains up to 1,024 decision IDs, then blocks rather than evicting replay
protection. This is **chat-only enforcement**, not a foreground gameplay plan.
Native automatic invitations/duels, RPG target selection and other schedulers
remain separate, uncertified boundaries.

Interrupted chat-adapter cleanup now releases expired offered and queued permit
slots on the next request, while retaining the original decision IDs. Focused
native regression cases cover interruption before/after enqueue, exact expiry,
late cleanup, replacement execution and denied replay. This is recovery of a
bounded chat permit, not cancellation or resumption of a foreground plan; it
does not complete T05/T11 or authorize cohort promotion.

| Entry point | Current decision owner | Remaining enforcement |
| --- | --- | --- |
| `playerbot_bridge.lua` directed whisper/selected say | Legacy rules normally; experimental model choice when enrolled | Fence native command dispatch before enabling the cohort |
| Upstream `src/Script/Playerbots.cpp::OnPlayerCanUseChat` | Independently invokes native `HandleCommand` for whispers, groups, guilds and channels | A Lua return is not a universal veto; ordinary chat must not authorize a command |
| Upstream `src/Bot/PlayerbotAI.cpp::HandleCommand` (both overloads) | Native single-use chat permit for enrolled actors | Full-binary build and live denial/acceptance checks; broader plan authority remains separate |
| `06_playerbot_coordination.lua` | Keyword coordination/delegation | Unified soul event/decision path, accepted tactical policy and observed result |
| `05_soul_duel.lua` and native duel handlers | Experimental choice gates the chat adapter only | Native incoming consent, scheduling/cancellation and end-to-memory verification |
| `playerbot_program.lua` and native RPG/travel/factory/reset | Legacy strategy/target selection | Versioned foreground plans, bounded target/maintenance leases and blocked replanning |
| Existing quest/trade/purchase/meeting adapters | Adapter-specific authorization/receipts | Unify under the same soul owner without replaying uncertain effects |

This table is a partial audit. Login, reset, queue, native automatic duel and
maintenance entry points still require exhaustive classification and shadow
instrumentation. T01–T03 are not complete.

The [first verified native entry inventory](native-entry-inventory.md) records
exact source paths for incoming duel acceptance, LFG join, RPG target selection,
factory setup and random-bot scheduling. It distinguishes feasibility checks
from soul consent and lists the uninspected boundaries; it is not live proof.

## Setup and verification

### Native content execution repairs

Bot-only LFG formation now uses the unique native tank as its movement anchor
after all five native members are present in the same dungeon map and phase.
The formal group leader does not change. Human-led parties retain their existing
delegation path. No anchor is selected for ambiguous tank roles, split parties,
raids or battlegrounds. This fixes formation execution; native boss/route/loot
receipts remain the dungeon acceptance criteria.

The Warsong activity adapter requests an independent structured soul choice for
each solo queue. Enrollment uses `AI_MMO_SOUL_PVP_ALLIANCE_GUIDS` and
`AI_MMO_SOUL_PVP_HORDE_GUIDS`, each a comma-separated list of at most ten native
character GUIDs, restricted to level 50–59. Both default empty. Native automatic
BG commands cannot queue enrolled actors; trusted Lua dispatches the exact
claimed decision through `QueueSoulWarsong`. The old one-shot trial evidence is
never removed or reopened. This is a separate explicit activity adapter.

Refusal, model failure, changed session/eligibility and failed claims cannot
queue. At most two decisions are in flight, with a fifteen-minute local cooldown
and persisted shared admission/budget checks. Match entry and native
`STATUS_WAIT_LEAVE` observations persist against the original decision and exact
instance. An unresolved issued/unknown attempt blocks another queue across
process restarts. A completed cycle permits another fresh LLM decision, never
reuse of its prior acceptance. Reloading during a cycle cannot replay the queue;
if completion was not recorded, its evidence requires reconciliation before that
actor can be admitted again. No automatic status fabrication clears this gate.

Build the native runtime with `scripts/setup-playerbots-runtime.sh` before
enrolling a bounded cohort. Run `lua5.2 lua/tests/soul_pvp_test.lua`, the native
`scripts/test-soul-pvp.cpp` and `scripts/test-dungeon-formation.cpp` regressions,
and the opt-in authority MySQL lifecycle suite. Verify the actual installed
binary and observe queue → entry → match end before increasing enrollment.
Queued packets and unit-test fixtures do not certify live match completion or
strategic coordination. No full foreground-plan promotion is implied.

1. Apply numbered migrations using `scripts/apply-ai-mmo-migrations.sh` against
   a backed-up install with its existing migration ledger. Migration 039 is
   additive; never baseline an unaudited database to skip checks.
2. Build/recreate only the sidecar for the ledger and Inspector changes. Keep
   `AI_MMO_SOUL_AUTHORITY_CHAT_GUIDS` empty. The existing world can remain online.
3. On a disposable remote test runner with Bun, the source tree, MySQL access
   and existing `ai_mmo` table definitions, run:

   ```sh
   cd sidecar
   AUTHORITY_DB_TEST=1 bun test src/soul-runtime/authority-db.test.ts
   bun test src/soul-runtime/authority.test.ts
   bun run typecheck
   ```

   The database test copies table structures only into its own random test
   database, injects model responses, tests real concurrent transactions and
   removes its owned database. It requires create/drop database permission.
   It does not call a model or modify realm characters. Set
   `AUTHORITY_MIGRATION_PATH` if the SQL file is mounted elsewhere. Default CI
   skips this integration suite explicitly; a skip is not a pass.
4. From the repository root, run `lua5.2 lua/tests/soul_authority_test.lua`.
   Also run `lua5.2 lua/tests/soul_native_group_test.lua` and compile/run
   `scripts/test-soul-authority.cpp` with C++17 and pthread support on the native
   build host. `scripts/setup-playerbots-runtime.sh` installs the common core
   header and the three native patches. These changes require a worldserver
   rebuild; a Lua reload alone cannot install native enforcement. Keep the
   cohort empty until the full build and live gates pass.
5. In authenticated Inspector, select a soul and use **Inspect soul decisions**.
   Empty history means no sampled decisions, not full authority coverage.

The action receipt `issued` means dispatch was attempted; `observed` is the
decision-ledger state, not a claim of completed gameplay. Native acceptance of
chat does not prove the client displayed/read it. Unknown outcomes never replay.
The current admission rejects overlapping messages visibly; a fair serialized
inbox with corrections/cancellation and foreground-plan fencing remains open.

## Next mandatory gate

Implement the native permit/plan boundary and its refusal/outage/restart tests
before enabling five characters. Then prove one soul-approved solo objective
and directed conversation in-game. Do not replace that gate with a model-only
probe or a larger population. The complete remaining scope is in `tasks.md`.

Rollback keeps the cohort empty and preserves the additive ledger. Do not
delete decisions or uncertain receipts, or restore automatic execution for an
enrolled character as an invisible error fallback.

## Earned-auction decision trial

### Economic decision awareness and token admission

Earned-loot observation is now independent of transaction eligibility. The loot
callback records complete newly earned linen stacks for native bot sessions even
in combat or while a profession/quest protects those supplies. At a safe decision
checkpoint, the existing resource protections are checked again before inference
and after both asynchronous callbacks. Regression tests cover combat loot,
post-combat refusal, and combat starting during inference. This repairs lost
provenance; it does not grant permission to sell protected inventory.

The trial now supplies measured carried-bag occupancy, retained linen, funds,
unknown buyer demand and the current native activity description when available.
Inventory evidence is not an instruction to sell: refusal/continue/clarify have
no action, including when every bag slot is occupied. All-bag free slots do not
certify compatibility with a particular item or specialty bag. Native safeguards
remain necessary; the soul may choose to retain more than their minimum reserve.

Before inference, the authority route serializes per-soul activity admission
using the existing mapping lock and persisted ledger. It imposes a 60-second
background cooldown and suppresses the same unchanged opportunity for 15 minutes,
including after refusal, provider failure or process restart. Material changes
can invite a fresh decision after the cooldown; they do not choose an action.
Human messages bypass this background coalescing. Old acceptances are never
returned as new execution permits. The shared model budget remains in force.
Inspector exposes the trigger and observed bag counts, not private reasoning.

This is partial T06/T07/T20/T29 work, not a persistent maintenance plan. It still
starts from earned loot near an auctioneer. Detecting bag pressure while roaming,
choosing a destination, bounded selling travel, a reusable plan lease, and
replanning after a dungeon or battleground remain open. No new gameplay authority
or population promotion is implied by these changes.

The single-listing trial now asks the owning soul through the durable authority
ledger before claiming or dispatching a listing. Its `activity` event is not
human dialogue and does not enter private chat memory. Approval binds the exact
freshly looted linen stack, auctioneer, quote, actor scope and funds; the intent
retains the decision ID. Decline, stale inventory/session/funds, failed inference
and duplicate claims cannot dispatch. At most eight decisions run per trial
runtime, with one pending at a time and the existing durable one-shot marker.

Gathering professions no longer exclude sellers. Crafting and linen-stage First
Aid remain protected, as do quest items, 40 retained linen and the native deposit
reserve. This is still opportunistic at an existing nearby auctioneer: deliberate
selling trips, sustained supply, demand-driven buyers and settlement verification
remain unfinished. A fixed bounded trial quote is not a market-price model.

The enabled trial emits fixed aggregate diagnostic counters at most once every
five minutes, without extra native reads or model calls. Counts describe checks,
not unique actors or completed sales; counters reset after each report and
saturate at one million. Reserve, inventory, proximity and candidate errors are
visible without actor identifiers, item identifiers or private dialogue. These
diagnostics do not loosen eligibility, retry a consumed trial or complete T31.
