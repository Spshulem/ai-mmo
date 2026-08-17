# AI MMO integrated demo production runbook

This runbook deploys the conversational soul loop, Playerbots party/dungeon
adapter, and RTS v2 together. The canonical checkout on demo-host is
`<project-root>`; the pinned AzerothCore runtime is
`<project-root>/azerothcore`. Never publish MySQL, SOAP, sidecar, or operator
ports outside loopback. Only the Tailscale-bound realm ports 3725 and 8086 are
public to the tailnet.

## Release inputs and feature flags

The deployment `.env` must retain its existing OpenAI and realm settings and
contain three different high-entropy RTS tokens. Generate missing values on
the host without printing them into logs:

```sh
umask 077
for key in RTS_INTERNAL_TOKEN RTS_RUNTIME_TOKEN RTS_OPS_TOKEN; do
  grep -Eq "^${key}=.+" .env || printf '%s=%s\n' "$key" "$(openssl rand -hex 32)" >> .env
done
tmp_env="$(mktemp .env.release.XXXXXX)"
awk -F= '$1 != "RTS_V2_ENABLED"' .env > "$tmp_env"
printf '%s\n' 'RTS_V2_ENABLED=0' >> "$tmp_env"
chmod 600 "$tmp_env"
mv "$tmp_env" .env
```

`RTS_V2_ENABLED=0` is the immediate RTS kill switch. It leaves soul and
Playerbots behavior running and makes the legacy RTS Lua scripts return
without registering their old synchronous tick handlers. Keep
`AC_WARDEN_ENABLED=0` for the supported WoW 3.3.5a Wine/Rosetta client.
Keep RTS disabled through migration, image build, and the soul/group smoke;
enable it exactly once only after those gates pass.

## Preflight and rollback artifact

From the canonical checkout:

```sh
set -a; . ./.env; set +a
git status --short
./scripts/setup-playerbots-runtime.sh
cd sidecar && bun install --frozen-lockfile && bun run typecheck && bun test && cd ..
```

Verify no active RTS work before the maintenance window. If the old sidecar
does not yet expose operator routes, query the v2 tables read-only instead.
Stop worldserver, authserver, and sidecar, leave MySQL running, then create an explicit
timestamped backup outside the repository:

```sh
release_stamp="$(date -u +%Y%m%dT%H%M%SZ)"
backup_dir="<project-root>-backups/$release_stamp"
install -d -m 700 "$backup_dir"
docker stop -t 120 ac-pb-worldserver ac-pb-authserver ai-mmo-sidecar
test "$(docker exec -e MYSQL_PWD="$MYSQL_PASSWORD" ac-pb-database mysql -uroot -Nse \
  'SELECT COUNT(*) FROM acore_characters.characters WHERE online<>0')" = 0
cp -a .env "$backup_dir/env"
cp -a runtime/docker-compose.override.yml "$backup_dir/tracked-compose.override.yml"
cp -a azerothcore/docker-compose.override.yml "$backup_dir/installed-compose.override.yml"
cp -a azerothcore/env/dist/etc/modules/playerbots.conf "$backup_dir/playerbots.conf"
test ! -d runtime-data || tar -C runtime-data -czf "$backup_dir/runtime-data.tar.gz" .
docker exec ac-pb-database sh -lc \
  'exec mysqldump -uroot -p"$MYSQL_ROOT_PASSWORD" --single-transaction --routines --events --databases ai_mmo acore_auth acore_characters acore_world acore_playerbots' \
  > "$backup_dir/databases.sql"
docker inspect --format '{{.Name}} {{.Image}} {{.Config.Image}}' \
  ac-pb-database ac-pb-authserver ac-pb-worldserver ai-mmo-sidecar \
  > "$backup_dir/container-images.txt"
git rev-parse HEAD > "$backup_dir/source-revision.txt"
sha256sum "$backup_dir"/* > "$backup_dir/checksums.sha256"
```

The backup directory is mode 0700 and its `.env` copy must never be printed or
copied into release evidence. Record only the backup path, checksums, revision,
and image identifiers.

## Database and mapped-name upgrade

The first upgrade of a legacy 001–017 database needs one explicit audited
baseline. The checksummed runner fails closed if that baseline is omitted:

```sh
./scripts/apply-ai-mmo-migrations.sh --baseline-through 017_soul_program.sql
```

That single ordered run applies 018, 019, and 020 after recording the audited
001–017 baseline. Do not rerun migration 019 manually after the ledger records
it.

The worldserver must remain stopped throughout name normalization. The script
verifies every mapped character is offline and canonical before it changes a
name. GUID-backed inventory, homebind, soul mappings, and ownership remain
unchanged. Rerun both scripts in check/idempotent mode before startup:

```sh
./scripts/normalize-playerbot-names.sh --check
./scripts/apply-ai-mmo-migrations.sh
```

## Build and service recreation

Reconstruct the pinned Playerbots runtime and validate the merged Compose
model, then build only the changed application services:

```sh
./scripts/setup-playerbots-runtime.sh
docker compose --project-directory azerothcore --env-file .env \
  -f azerothcore/docker-compose.yml -f azerothcore/docker-compose.override.yml \
  config --quiet
docker compose --project-directory azerothcore --env-file .env \
  -f azerothcore/docker-compose.yml -f azerothcore/docker-compose.override.yml \
  build ai-mmo-sidecar ac-worldserver
docker compose --project-directory azerothcore --env-file .env \
  -f azerothcore/docker-compose.yml -f azerothcore/docker-compose.override.yml \
  up -d --no-deps ai-mmo-sidecar
```

Wait for sidecar health and confirm it reports `rts_v2_enabled:false`. Start
authserver and worldserver, then run the soul conversation and group/dungeon
smoke. Only after those pass, stop worldserver and sidecar, replace the single
`RTS_V2_ENABLED` line with `RTS_V2_ENABLED=1`, and recreate those two services.
Use the same explicit Compose files for both phases:

```bash
compose=(docker compose --project-directory azerothcore --env-file .env \
  -f azerothcore/docker-compose.yml -f azerothcore/docker-compose.override.yml)
"${compose[@]}" up -d --no-deps ac-authserver
"${compose[@]}" up -d --no-deps ac-worldserver
# Run soul/group smoke here while RTS remains disabled.
docker stop -t 120 ac-pb-worldserver ai-mmo-sidecar
tmp_env="$(mktemp .env.release.XXXXXX)"
awk -F= '$1 != "RTS_V2_ENABLED"' .env > "$tmp_env"
printf '%s\n' 'RTS_V2_ENABLED=1' >> "$tmp_env"
chmod 600 "$tmp_env" && mv "$tmp_env" .env
"${compose[@]}" up -d --no-deps ai-mmo-sidecar
"${compose[@]}" up -d --no-deps ac-worldserver
```

Then verify one stable worldserver identity, no
restart growth, the Warden-off line, all v2 Lua load lines, 50 Playerbots,
and listeners on the configured Tailscale address. Do not treat a successful
container start as an in-game release gate.

## Add-on packaging and client install

The tracked package is `addons/AIRTSHud`. Validate it with Lua 5.1, then install
it into the exact client used for the demo:

```sh
luac -p addons/AIRTSHud/*.lua addons/AIRTSHud/tests/*.lua
lua addons/AIRTSHud/tests/run.lua
./addons/AIRTSHud/install.sh "<client-path>"
```

At the character screen, enable AIRTSHud (including out-of-date add-ons if the
client asks). In game, `/airts reset` restores a safe default position and
`.rts status` remains the non-spamming fallback when the add-on transport is
unavailable.

## Release gates

Capture timestamps and bounded excerpts in `docs/demo-release-evidence.md`:

1. Whisper a canonical mapped soul twice. Confirm both player turns, both soul
   replies, recalled context on turn two, reflection enqueueing, and continued
   autonomous quest/RPG movement.
2. Ask a nearby mapped soul to join. Confirm invite, balanced 1/1/3 party fill,
   human-led `lfg 5`, proposal/teleport, dungeon entry, objective progress,
   disconnect recovery, and clean group/instance exit.
3. Complete one solo RTS match on arenas 1, 2, and 3. Confirm HUD resources,
   selection/commands, deterministic soul commander, victory, scoped cleanup,
   and exact origin/scale restoration.
4. Complete PvP challenge/accept/surrender; disconnect/reconnect once; restart
   worldserver during one persisted state; verify epoch-safe recovery and zero
   orphans.
5. Run ten isolated headless AI matches, then the bounded one-hour load gate.
   Start the separate 24-hour soak as post-release monitoring; do not hold the
   release report open solely waiting for it.

## Drain, rollback, and incident response

Use the authenticated operator endpoints in `docs/rts-operations.md` to drain
before a deploy, inspect matches, abort a single match/epoch, reconcile, and
report orphans. Never issue a global native-object cleanup.

For an application fault, set `RTS_V2_ENABLED=0`, recreate worldserver and
sidecar, and leave the additive v2 tables intact. For a data fault, stop the
changed services, verify the recorded checksum, restore the pre-release dump,
restore the recorded source revision/images, then start database, sidecar,
authserver, and worldserver in that order. Validate realm login, canonical
mapped names, bot count, zero active RTS rows, and zero orphan bindings before
reopening the demo.

If the Lua bridge or sidecar is unavailable, its asynchronous bounded queue
must shed work rather than block a world tick. Drain and reconcile after
recovery. If a participant cannot be restored immediately, retain the
persisted `restore_pending` row and let login recovery restore its origin; do
not delete the row manually.
