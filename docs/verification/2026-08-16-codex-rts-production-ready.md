# AI MMO integrated release verification

Date: 2026-08-16

Branch: `codex/rts-production-ready`

Release record: `docs/demo-release-evidence.md`

## Verdict

The integrated conversational-soul, Playerbot, and RTS v2 release is deployed
and healthy on demo-host. Automated code, migration, security, lifecycle,
reconciliation, and service-health gates pass. The stack is ready for a
human-operated demo validation, but it is not yet production-certified because
the required native-client gameplay and duration gates have not been run.

## Verified

- Full Bun suite: 94 tests passed with 655 assertions.
- Production and test Lua compiled under Lua 5.1; focused Playerbot and RTS
  runtime fixtures passed.
- Migrations 001-020 are ledgered and idempotent; the live RTS v2 schema is
  enabled and healthy.
- All 42 mapped bot names satisfy AzerothCore canonical-name rules, repairing
  the client reply lookup failure.
- Soul-program application is serialized, acknowledgement-driven, and bounded;
  every mapped soul selected in the live boot converged without terminal
  failure.
- Playerbot group/LFG orchestration uses the pinned native command surface,
  bounded role-balanced fanout, native state observation, and ownership-gated
  follow behavior.
- RTS v2 authentication, strict-MySQL reconciliation, stable-GUID async player
  resolution, idempotent create, operator abort, cleanup, lease release, and
  orphan checks passed on demo-host.
- Database and sidecar are healthy; authserver and worldserver are running;
  every service has zero restarts in the final deployment. Sidecar is
  loopback-only, while auth and world are exposed only on the Tailscale address.
- A checksum-verified rollback set exists at
  `<project-root>-backups/20260816T162915Z-rts-v2`.

## Remaining release gates

1. Log into Testplayer and complete a two-turn soul conversation, confirming
   inbound memory, reflection, bot reply, and no player-not-found error.
2. Form and complete a native 1/1/3 Playerbot Dungeon Finder run, including
   reconnect and cleanup verification.
3. Complete a real AIRTSHud solo match on all three arenas, a PvP match, and
   reconnect, restart, cleanup, and origin-restoration checks.
4. Run ten isolated AI-vs-AI matches, the one-hour bounded load gate, and the
   separately scheduled 24-hour soak.

The native Heroic/Wine WoW client is currently launchable, but its anonymous
Wine window cannot be safely targeted by macOS UI automation. These remaining
checks therefore require the user to drive the game client while server-side
logs and persisted state are captured.

## Recommendation

Proceed with the supervised demo validation. Do not describe the release as
fully production-ready until tasks T020, T025, and T052-T054 are supported by
the recorded in-game and soak evidence.
