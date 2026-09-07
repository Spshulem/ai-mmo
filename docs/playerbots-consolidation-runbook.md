# Playerbots consolidation and bring-up runbook

> **Mac client compatibility:** the supported 3.3.5a Wine/Rosetta client must
> run with `AC_WARDEN_ENABLED=0`. AzerothCore's Windows Warden module triggers
> an illegal-instruction crash immediately after character enumeration under
> this compatibility layer. The setting is scoped to this private demo realm;
> do not silently carry it to a public realm with different anti-cheat needs.

## Decision

`ai-mmo` owns the product, sidecar, Lua, SQL, RTS/economy systems, and the
ignored AzerothCore runtime. `ai-mmo-pb` was the source of the configured
Playerbots fork and is now reference-only. The correct migration is therefore:

```text
ai-mmo-pb Playerbots runtime  ──>  ai-mmo/azerothcore
AI MMO product code           stays in ai-mmo
```

Do not run a second stack from `ai-mmo-pb`; both use the same AzerothCore
schema names and the old parent has no commit history.

## 1. Preconditions

- Docker has at least 12 GiB RAM and enough disk for an amd64 AzerothCore C++
  build. The 2026-08-08 checkpoint did not meet the disk requirement.
- `<external-storage>` is mounted so the `client-data` symlink resolves.
- The root `.env` contains valid database, model, and internal-token configuration.
- Choose one Docker context and keep it for every command in this run.

Never manually relocate Docker Desktop's `Docker.raw`. Use Docker Desktop
Settings → Resources → Advanced → Disk image location if relocation is needed.

## 2. Reconstruct or validate the pinned runtime

```bash
cd <project-root>
set -a; source .env; set +a
./scripts/setup-playerbots-runtime.sh
```

This validates exact refs from `runtime/playerbots.lock`, applies the two
tracked build patches idempotently, installs the canonical Compose overlay,
and writes the supported bot settings:

- `RandomBotAccountPrefix = "aimsouls"`
- `RandomBotAccountCount = 5`
- `MinRandomBots = 30`, `MaxRandomBots = 50`
- `RandomBotAutologin = 1`, `RandomBotLoginAtStartup = 1`
- `RandomBotGroupNearby = 1`, `EnableNewRpgStrategy = 1`
- Playerbots' internal DB updater disabled because bootstrap imports its SQL.

## 3. Initialize databases without starting the game

```bash
./scripts/initialize-playerbots-db.sh --dry-run
./scripts/initialize-playerbots-db.sh --apply
./scripts/initialize-playerbots-db.sh --status
```

The apply mode starts only `ac-database`, imports missing AzerothCore schemas,
imports the pinned Playerbots world/characters/`acore_playerbots` SQL in deterministic
order, records hashes/revision markers, and applies `sql/ai_mmo`. It stops on a
partial or mismatched recovered schema rather than replaying upstream base SQL
that may contain `DROP TABLE`.

## 4. Recreate souls only when the database is empty

Check first:

```bash
docker exec -e MYSQL_PWD="$MYSQL_PASSWORD" ac-pb-database mysql -uroot ai_mmo \
  -e 'SELECT COUNT(*) AS souls FROM soul;'
```

The historical 99-persona data is gone; recovery found no live volume, dump,
or generated JSON. If the count is zero, generate a replacement batch to an
external path, review its `meta.actual_count` and personas, then persist it:

```bash
cd <project-root>/sidecar
bun run scripts/generate-souls.ts \
  --zone Goldshire --count 99 \
  --out <runtime-data-root>/souls-goldshire.json
bun run scripts/persist-souls.ts \
  <runtime-data-root>/souls-goldshire.json
```

Generation uses paid model calls and is intentionally not hidden inside the
database bootstrap. The requested count is a target; inspect `actual_count`
before persisting.

## 5. Materialize the adventurer cohort

Do this before the first worldserver boot, otherwise Playerbots may fill the
same account slots with anonymous characters:

```bash
cd <project-root>/sidecar
MYSQL_PORT=3307 MYSQL_DATABASE=ai_mmo \
  bun run scripts/materialize-adventurers.ts --dry-run
MYSQL_PORT=3307 MYSQL_DATABASE=ai_mmo \
  bun run scripts/materialize-adventurers.ts
```

The script creates `AIMSOULS0`…`AIMSOULS4`, distributes at most ten
characters per account, uses race/class start locations, inserts homebinds,
maps each character transactionally, and safely backfills prior unmapped
characters with matching names.

Verify:

```bash
docker exec -e MYSQL_PWD="$MYSQL_PASSWORD" ac-pb-database mysql -uroot ai_mmo -e '
  SELECT COUNT(*) AS adventurers FROM soul WHERE is_adventurer = TRUE;
  SELECT COUNT(*) AS mappings FROM soul_playerbot;'
```

## 6. Start the sidecar and precompile programs

In terminal A:

```bash
cd <project-root>/sidecar
MYSQL_PORT=3307 MYSQL_DATABASE=ai_mmo bun run dev
```

In terminal B:

```bash
cd <project-root>/sidecar
MYSQL_PORT=3307 MYSQL_DATABASE=ai_mmo bun run compile:playerbots --dry-run
MYSQL_PORT=3307 MYSQL_DATABASE=ai_mmo bun run compile:playerbots
```

Precompilation persists one bounded program per soul. At runtime Lua performs
fast `/soul/program/current` lookups and feeds validated `nc`/`co` commands to
PlayerbotAI; it does not call an LLM every tick.

## 7. Build and boot

```bash
cd <project-root>
./scripts/up.sh
docker compose -p aimmopb -f azerothcore/docker-compose.yml \
  -f azerothcore/docker-compose.override.yml ps
docker logs ac-pb-worldserver 2>&1 | \
  rg -i 'playerbot|eluna|ale|ai-mmo|error|fatal'
```

Replace `<reachable-server-address>` below with your server address reachable
from the game client (native, compatibility layer or virtual machine):

```bash
docker exec -e MYSQL_PWD="$MYSQL_PASSWORD" ac-pb-database mysql -uroot -e \
  "UPDATE acore_auth.realmlist
   SET address='<reachable-server-address>', localAddress='127.0.0.1', port=8086
   WHERE id=1;"
```

Client `realmlist.wtf`:

```text
set realmlist <reachable-server-address>:3725
```

## 8. Acceptance gate

- [ ] 30–50 bots log in from the `aimsoulsN` pool.
- [ ] A mapped soul remembers a real player across two whispers.
- [ ] A timid program applies `co +flee`; a brave program applies `co -flee`.
- [ ] Proactive soul chat is persona- and memory-aware.
- [ ] Native Playerbots movement works with legacy zone teleport assist off.
- [ ] A stationary soul still answers `/npc/talk`.
- [ ] `.rts` starts and RTS state advances.
- [ ] `.shop` and `.econ` respond.
- [ ] World logs contain no Lua syntax/runtime errors or Playerbots DB errors.

Only after this checklist passes should `ai-mmo-pb` be archived or removed.

## Rollback

The old vanilla core is preserved at
`<backup-root>/azerothcore-vanilla-20260808`. Moving runtimes is
separate from database recovery; never delete the active `aimmopb` volume as
part of a source rollback.
