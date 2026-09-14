# Decision authority implementation status

## Delivered code, not full authority certification

The first adapter adds a typed model choice, a durable decision ledger,
per-soul concurrent-request exclusion, one-shot claims bound to actors and a
native snapshot, expiry, dispatch receipts, and native chat-delivery receipts.
Only transport-accepted private replies enter pair memory. Inspector returns
bounded decision metadata, never private message/reply/reason text.

The directed-chat cohort defaults empty. No population promotion is certified.
The five offered capabilities are individual invite, join, follow, leave and
duel attempts, not a promise of dungeon completion. This is not yet a foreground
plan lease and does not replace native RPG, travel or economic autonomy.

## Confirmed independent authority paths

| Entry point | Current decision owner | Remaining enforcement |
| --- | --- | --- |
| `playerbot_bridge.lua` directed whisper/selected say | Legacy rules normally; experimental model choice when enrolled | Fence native command dispatch before enabling the cohort |
| Upstream `src/Script/Playerbots.cpp::OnPlayerCanUseChat` | Independently invokes native `HandleCommand` for whispers, groups, guilds and channels | A Lua return is not a universal veto; ordinary chat must not authorize a command |
| Upstream `src/Bot/PlayerbotAI.cpp::HandleCommand` (both overloads) | Native command parser and security checks | Explicit trusted adapter permit, single use and actor/target scoped; no chat-carried secret |
| `06_playerbot_coordination.lua` | Keyword coordination/delegation | Unified soul event/decision path, accepted tactical policy and observed result |
| `05_soul_duel.lua` and native duel handlers | Experimental choice gates the chat adapter only | Native incoming consent, scheduling/cancellation and end-to-memory verification |
| `playerbot_program.lua` and native RPG/travel/factory/reset | Legacy strategy/target selection | Versioned foreground plans, bounded target/maintenance leases and blocked replanning |
| Existing quest/trade/purchase/meeting adapters | Adapter-specific authorization/receipts | Unify under the same soul owner without replaying uncertain effects |

This table is a partial audit. Login, reset, queue, native automatic duel and
maintenance entry points still require exhaustive classification and shadow
instrumentation. T01–T03 are not complete.

## Setup and verification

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
