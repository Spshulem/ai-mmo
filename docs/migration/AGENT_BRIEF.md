# Family port brief (3.3.5 → WoW Forever)

Read first: `docs/FOREVER_MIGRATION_PLAN.md` (families F1–F22, decisions),
`docs/ADAPTER_PROTOCOL_V2.md` (contract + registration APIs), `docs/UNIFIED_SOUL_ADAPTER.md`.

## The bar

One-to-one: a player on Forever gets the same soul behavior as on 3.3.5. No stubs, no
"technically works", no hard-coded GUIDs/ids that 3.3.5 derives at runtime, no skipped
edge cases. Where Classic content differs, use the Classic equivalent named in the plan
and say so in your report. If something truly cannot be matched, stop and report it
instead of approximating.

## Where things live

- The 3.3.5 implementation is in this repo: `lua/scripts/*.lua` (orchestration + engine
  glue), `runtime/native/AiMmo*.h` (native C++), `runtime/patches/*.patch` (AzerothCore,
  mod-ale, mod-playerbots), `sidecar/src/soul-runtime/**`, `sidecar/src/living-world/**`,
  `sidecar/src/routes/**`, `lua/tests/*_test.lua`, `runtime/native/*.test.cpp`.
- Forever engine source (read-only reference, pinned): `/home/dev/forever-dev/base`
  (TrinityCore master for Classic 1.60 + `src/modules/PlayerbotV2`). Our module:
  `runtime/forever/modules/AiSoulBridge/**`. Patches applied at build time:
  `runtime/forever/patches/NNNN-*.patch` via `scripts/setup-forever-runtime.sh`.

## How a family is ported

1. **Sidecar (shared decisions).** 3.3.5's Lua orchestration for the family becomes a
   sidecar adapter controller under `sidecar/src/adapter/controllers/` (feature-gated by
   the family's feature name), calling the same `soul-runtime/` and `living-world/` code
   the 3.3.5 routes use (call functions in-process; don't duplicate decision logic). It
   reaches the engine only through protocol v2 (`observe`, `lease`, v1 actions).
2. **Forever engine.** Native readers and lease adapters in `AiSoulBridge` (one
   `AiSoul<Family>.{h,cpp}` per family, registered through `Adapter::Protocol()`), ported
   from the 3.3.5 headers/patches. Prefer ScriptMgr hooks and `Playerbot::API`; where
   PlayerbotV2 or TrinityCore must change, add a patch file with the number you were given.
3. **3.3.5 parity.** Do not change 3.3.5's running behavior. 3.3.5 keeps its Lua
   orchestration; the sidecar controller must stay idle there (the realm does not hand
   the feature to the adapter). Register equivalent Lua readers/lease adapters in
   `01_soul_adapter_v2.lua` only if needed for shared tests.
4. **Tests.** Port the family's Lua tests' decision assertions to `bun test`; port native
   fence/receipt tests to standalone C++ tests (`runtime/forever/modules/AiSoulBridge/tests/`,
   built with g++ in the `forever-dev` container, like `soul-leases.test.cpp`).

## Commands

- Worktree: `git -C /home/dev/ai-mmo worktree add /home/dev/wt-<name> -b mig/<name> feat/unified-soul-adapter-live`.
  Never touch `/home/dev/ai-mmo`'s working tree, running containers, or databases
  (read-only SELECT/SHOW/EXPLAIN on `ai-mmo-forever-mysql` / `ac-pb-database` is fine).
- Sidecar: `docker run --rm -u $(id -u):$(id -g) -e HOME=/tmp -v "$PWD":/repo -w /repo/sidecar oven/bun:1 sh -c "bun install --frozen-lockfile >/dev/null 2>&1; bunx tsc --noEmit -p . && bun test"`.
- Forever build (serialized, incremental): `/home/dev/ai-mmo-adapter-port/scripts/forever-dev-build.sh /home/dev/wt-<name> worldserver`.
- Lua: `lua lua/tests/<name>_test.lua` from the worktree root. Seven live Lua tests fail
  before any change (demand_refresh, purchase_trial, quest_abandonment,
  quest_cancellation, quest_opportunities, quest_recovery, training_trial); no others may.
- Commit logically: `git -c user.name="Spencer Shulem" -c user.email="spshulem@gmail.com" commit`,
  messages ending with a blank line and `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
  Don't push or merge.

## Report

What was ported (3.3.5 source → Forever implementation), Classic substitutions, engine
patches added, test counts, build result, and anything not matched one-to-one.
