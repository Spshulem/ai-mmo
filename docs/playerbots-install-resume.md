# AI MMO Playerbots — resume state

**Verified 2026-08-08.** `<project-root>` is the authoritative
project. The old `<legacy-project-root>` directory was a migration
wrapper with no parent-repository commits; do not move the product into it.
The configured Playerbots AzerothCore fork now lives under `ai-mmo/azerothcore`.

## What is finished in source

- Pinned Playerbots core, mod-playerbots, mod-ale, and mod-ahbot revisions,
  plus reproducible patches and Compose/config overlay under `runtime/`.
- Correct numbered bot-account pool: `aimsouls0` through `aimsouls4`, ten
  character slots each. This fork has no `RandomBotAccountList` setting.
- Safe soul materialization with AzerothCore SRP6 credentials, transactions,
  existing-character backfill, homebind creation, and dry-run support.
- Memory-aware `/say`, whisper, group, and proactive soul chat using the
  pinned ALE event IDs and mapping-based bot identity.
- Persisted LLM behavior programs translated to the fork's real `nc`/`co`
  command surface. Programs are applied on login and recompiled daily, every
  five levels, or after three PvE/PvP deaths.
- Precompile helper so initial LLM work happens before bot login rather than
  blocking the world thread.
- Legacy LFG spam and teleport-based zone assist disabled by default; native
  Playerbots owns ambient movement and positioning.
- Safe database bootstrap/status helper and canonical stack scripts.

Static checks pass: Bun tests, TypeScript, sidecar bundle, all Lua parse checks,
shell syntax, Compose resolution, and `git diff --check`.

## Runtime state and lost data

There is currently no AI MMO image, container, or database volume. A read-only
recovery sweep checked Docker Desktop, live and archived OrbStack images,
Time Machine, Xtra backups, Trash, project files, and temporary directories.
The former database and generated 99-soul payload are not directly
recoverable. The schemas and generation scripts remain, so a new cohort can be
generated, but it will not be byte-for-byte identical to the former personas.

The internal disk has only a few GiB free and Docker Desktop's current sparse
disk occupies about 31 GiB. Do not start the C++ image build until Docker has
at least 12 GiB RAM and adequate disk space. Moving Docker Desktop's disk image
to `<external-storage>` must be done through Docker Desktop Settings, not by moving
`Docker.raw` manually.

## Canonical runtime

- Compose project: `aimmopb`
- Services: `ac-database`, `ac-db-import`, `ac-authserver`, `ac-worldserver`
- Containers: `ac-pb-database`, `ac-pb-db-import`, `ac-pb-authserver`,
  `ac-pb-worldserver`
- Ports: MySQL `3307`, auth `3725`, world `8086`, SOAP `7879`, sidecar `8787`
- Client data: `<project-root>/client-data` is a symlink to
  `<runtime-data-root>/client-data`
- Vanilla-core backup:
  `<backup-root>/azerothcore-vanilla-20260808`

## Exact continuation order

Follow `docs/playerbots-consolidation-runbook.md`. The short form is:

```bash
cd <project-root>
./scripts/setup-playerbots-runtime.sh
./scripts/initialize-playerbots-db.sh --apply

# Recreate/review/persist a replacement soul cohort if ai_mmo.soul is empty.
# Then:
cd sidecar
MYSQL_PORT=3307 MYSQL_DATABASE=ai_mmo \
  bun run scripts/materialize-adventurers.ts --dry-run
MYSQL_PORT=3307 MYSQL_DATABASE=ai_mmo \
  bun run scripts/materialize-adventurers.ts

# Start sidecar in one terminal, precompile in another, then boot the game.
bun run dev
bun run compile:playerbots
cd ..
./scripts/up.sh
```

The final acceptance gate is in-game: bot login, memory over two whispers,
opposite-persona strategy divergence, stationary `/npc/talk`, `.rts`, and
`.shop`/`.econ`.
