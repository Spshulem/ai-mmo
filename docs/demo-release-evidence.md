# AI MMO Integrated Demo — Release Evidence

This is the append-only operator record for the conversational souls,
Playerbot group/dungeon flow, and production RTS demo.

## Baseline — 2026-08-14T21:34:03Z

- Canonical checkout: `<project-root>` on demo-host.
- Branch/revision: `codex/rts-production-ready` at
  `377f29ceb58e6cf74a62d6466a33237d5a784847`.
- Deployed worktree difference: `runtime/docker-compose.override.yml` contains
  the required `AC_WARDEN_ENABLED=0` Wine/Rosetta compatibility override.
- Database: `ac-pb-database` healthy, zero restarts, image
  `sha256:b3b90af2a6552ae30c266fdb7d5dd55f3afb72404bb78d37fe8a23eb857fd3fb`.
- Authserver: running, zero restarts, image
  `sha256:208b1843facaa284f1528fe798579b05607cfe04f23085fcb818472e57687383`.
- Worldserver: running, restart count 3, image
  `sha256:7b1bad167b670d55fb09a909d99450d91b4ba6037f4711b83d8326ad2844c685`.
  The restart cause is not yet established, so long-duration stability is not
  accepted at this baseline.
- Sidecar: healthy, zero restarts, image
  `sha256:a8297329456965992192bcfac32fc14337265049cab9a14a90a9e0cc3232e75b`.
- AI MMO schema contains migrations 001–017 but had no migration ledger.
  Production migration work must first create the ledger and explicitly
  baseline through `017_soul_program.sql` after backup/audit.

## Rollback contract

Before applying any live migration:

1. Drain/abort active RTS matches and verify no provisioning match remains.
2. Stop worldserver, authserver, and sidecar while leaving MySQL running;
   require every `acore_characters.characters.online` row to be zero.
3. Create a timestamped `mysqldump --single-transaction` backup of `ai_mmo`,
   `acore_characters`, `acore_auth`, `acore_world`, and `acore_playerbots`
   outside the repo, together with protected copies of `.env`, runtime data,
   both Compose overlays, and `playerbots.conf`.
4. Record checksums plus all four service image IDs here without recording
   credentials or environment values.
5. Apply migrations through `scripts/apply-ai-mmo-migrations.sh`; never apply
   untracked SQL manually.

To roll back a failed release, stop the changed services, restore the recorded
database dump, restore the recorded source revision and immutable image IDs,
then start database, sidecar, authserver, and worldserver in that order. Verify
realm login, mapped-bot count, orphan count, and zero active RTS rows before
reopening the demo.

## Acceptance evidence

### Local integrated release gate — 2026-08-15T00:59:31Z

- Sidecar TypeScript check: pass (`tsc --noEmit`).
- Complete Bun suite: 94 passed, 0 failed, 655 assertions across soul identity,
  two-turn memory, Playerbot policy/group contracts, RTS migrations/security,
  deterministic simulation, recovery, ten-match isolation/load, addon
  transport, and Luna-medium commander evaluation.
- Lua 5.1 gate in an isolated Alpine container: every production/test Lua file
  compiled; AIRTSHud protocol/layout/real 1,356-byte transport, Playerbot group,
  RTS cleanup recovery, and RTS reconciliation fixtures all passed.
- Every active soul/social timer and registered event uses the bounded ALE
  asynchronous transport; per-actor in-flight limits and callback target
  validation prevent model/sidecar latency from stalling the world thread.
- Strict pinned Playerbots group/dungeon verifier: pass, including bounded
  four-bot role-balanced fanout, native LFG/dungeon state, ownership-gated
  follow, asynchronous conversation ordering, pinned revisions, and runtime
  configuration.
- All shell scripts pass `bash -n`; the pinned Playerbots runtime reconstructed
  idempotently; merged Compose validation passed with `--quiet`; `git diff
  --check` passed.
- The exact tested AIRTSHud package was installed into the demo client's
  `Interface/AddOns/AIRTSHud` directory and every installed file compared
  byte-for-byte with the tracked package.
- RTS operational telemetry now persists world-tick, HTTP in-flight,
  adapter-tick, and command-ack samples and reports the 10 ms p99 / 250 ms p95
  budget alerts without making telemetry authoritative for gameplay.
- Migration 019 now fails closed while the worldserver container is running.

Live deployment and in-game gates remained pending at this checkpoint. The
operator explicitly chose to retain the existing OpenAI key for this demo
release; no key value belongs in this record.

### Live demo-host deployment — 2026-08-16T17:20:00Z

- Deployed immutable, publication-guarded revision
  `dfa1f2cbb394f699cc831f1dff1bdf7ca35d568f`; local and demo-host worktrees
  were clean after deployment.
- Created and checksum-verified the mode-0700 rollback set at
  `<project-root>-backups/20260816T162915Z-rts-v2` before changing source or
  schema. It contains all five database dumps, protected environment/runtime
  configuration, both Compose overlays, Playerbots configuration, runtime
  data, the old source revision, and the old four image identities.
- Audited-baselined migrations 001–017, then applied 018–020. The second run
  skipped all 20 migrations with matching checksums. The live schema contains
  14 `rts_v2_*` tables, and all 42 mapped Playerbot character names pass the
  AzerothCore canonical-name invariant.
- Fixed two deployment-discovered, regression-tested runtime defects before
  reopening: pending migrations now explicitly select `ai_mmo`, and the
  reconnect query is valid under MySQL 8 strict `DISTINCT` ordering.
- Disabled-first security gate passed: both authenticated and unauthenticated
  RTS mutation requests were 404, legacy RTS was 404, ops returned 401 for
  missing/cross-used credentials and 200 for its own credential, and all three
  RTS credentials were distinct with a minimum 64-character length.
- Listener gate passed: sidecar `8787` is loopback-only; realm auth/world are
  Tailscale-only on `<server-address>:3725` and `<server-address>:8086`. Database,
  SOAP, and Playerbots command ports are not tailnet-published.
- Soul baseline converged for all 40 mapped souls selected in the 49-bot boot,
  with 40 unique persisted-program acknowledgements, zero terminal program
  failures, active Playerbots movement/RPG logs, and zero world restarts.
- RTS enabled health reports database ready at `020_rts_v2.sql`. The runtime
  credential now reaches its dedicated route, world startup reconciliation
  persists a fresh heartbeat/reconcile timestamp, and the async bridge retains
  stable GUIDs rather than invalidatable Eluna `Player` userdata.
- Controlled authenticated lifecycle smoke passed: unauthenticated and
  cross-used credentials returned 401, wrong media returned 415, create and
  idempotent duplicate returned 201, operator abort returned 200, cleanup was
  complete, the lease count returned to zero, and orphan count returned to
  zero. Provisioning was drained during repairs and explicitly undrained after
  final reconciliation.
- Final services: database image
  `sha256:b3b90af2a6552ae30c266fdb7d5dd55f3afb72404bb78d37fe8a23eb857fd3fb`,
  auth image
  `sha256:208b1843facaa284f1528fe798579b05607cfe04f23085fcb818472e57687383`,
  world image
  `sha256:e8f8dc612d97bc8aaced693b8efd3782b2e4ffb42d01401cd96c04a45f78b655`,
  and sidecar image
  `sha256:37242115fcfd1163f2c6b094c6e57616ee8ccfe6006fc0cfe533b8800340e718`.
  All are running with zero restart count; sidecar is healthy.

The native WoW client was relaunched through Heroic and AIRTSHud remains
byte-matched to the tracked package. Its Wine window is anonymous to macOS UI
automation, so the human-controlled two-turn whisper, full 1/1/3 Dungeon
Finder run, three-arena/PvP gameplay matrix, reconnect/origin-restoration
checks, and one-hour/24-hour soaks remain explicit pending gates. T052–T054
must not be represented as passed until those in-game and duration checks are
captured.
