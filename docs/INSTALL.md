# Installation

This guide installs the AI MMO soul and Playerbot stack. The RTS experiment is
optional and disabled by default.

## 1. Prerequisites

- Git
- Docker Engine with Compose v2, or Docker Desktop
- At least 8 GB RAM available to the stack; more is recommended for many bots
- Approximately 30 GB free for builds, databases, and extracted server data
- An OpenAI API key
- A compatible client installation that you obtained and are permitted to use

The project does not provide, download, mirror, or link to a game client. Do
not place a client or extracted assets inside Git.

## 2. Clone and configure

```bash
git clone <repository-url> ai-mmo
cd ai-mmo
cp .env.example .env
chmod 600 .env
```

Edit `.env` and set:

```dotenv
WOW_CLIENT_PATH=/absolute/path/to/your/client
OPENAI_API_KEY=
MYSQL_PASSWORD=
SIDECAR_INTERNAL_TOKEN=
RTS_INTERNAL_TOKEN=
RTS_RUNTIME_TOKEN=
RTS_OPS_TOKEN=
```

Generate a unique value for every password/token. Do not reuse them:

```bash
openssl rand -hex 32
```

Keep `AIMMO_BIND_IP=127.0.0.1` for a local-only server. For a private LAN or
tailnet deployment, set it to the specific interface address. Never bind the
database, SOAP interface, sidecar, or RTS operator endpoint publicly.

Keep RTS disabled for the initial install:

```dotenv
RTS_V2_ENABLED=0
```

## 3. Reconstruct the pinned upstream runtime

```bash
./scripts/setup-playerbots-runtime.sh
```

This clones the exact AzerothCore, mod-playerbots, Eluna/ALE, and auction-house
bot commits listed in `runtime/playerbots.lock`, applies the tracked build
patches, and validates the Compose configuration. The ignored `azerothcore/`
directory is generated locally and must not be committed.

## 4. Extract server data from your local client

Confirm that `WOW_CLIENT_PATH` points to the directory containing the client
executable and `Data/`, then run:

```bash
./scripts/extract-client.sh all
```

The output is written to the ignored `client-data/` directory. Extraction can
take one to two hours. See [`CLIENT_SETUP.md`](CLIENT_SETUP.md) for stages and
validation.

Never publish `client-data/`, MPQs, or any extracted client file.

## 5. Initialize and start

```bash
./scripts/bring-up.sh
```

The same guarded sequence is available as a single entry point. It validates
required tools, client location, nonempty secrets, token length, and token
separation before doing any build work:

```bash
./scripts/install.sh --check
./scripts/install.sh --run
```

The guarded bring-up script initializes the database and migrations. If no
synthetic souls exist, it stops and prints the explicit generation and review
commands rather than silently making paid model calls.

Inspect service health:

```bash
./scripts/compose.sh ps
curl --fail http://127.0.0.1:8787/healthz
```

`/healthz` and the data-free Soul Inspector HTML/JS/CSS shell are intentionally
unauthenticated. Every inspector data or evidence route and every other general
sidecar route requires its configured bearer token.

## 6. Open the private Soul Inspector

Open `http://127.0.0.1:8787/inspector`, enter `SIDECAR_INTERNAL_TOKEN`, and
select **Connect**. The dashboard does not persist the token in cookies,
localStorage, or sessionStorage.
Activity rows older than `SOUL_ACTIVITY_RETENTION_DAYS` (30 days by default)
are drained in bounded indexed batches on startup and daily.

For a remote host, keep the sidecar on loopback and use a tunnel:

```bash
ssh -N -L 8787:127.0.0.1:8787 your-private-host
```

Then open the same local URL. Do not reverse-proxy the inspector to the public
Internet.

## 7. Configure a realm address

For clients on another machine, publish the address that those clients can
reach:

```bash
./scripts/configure-realm.sh <server-address> 8086
```

The client's realm configuration points to the authentication endpoint:

```text
set realmlist <server-address>:3725
```

The authentication server returns the configured world address and port.

Create accounts using the standard AzerothCore worldserver console or the
official AzerothCore account-management workflow. Never add example passwords
to scripts, screenshots, issues, or documentation.

## 8. Validate the soul loop

After entering the world:

1. Confirm Playerbots move, quest, fight, and recover without an LLM response.
2. Whisper a mapped soul bot and confirm it replies.
3. Send a second message that refers to the first and verify memory continuity.
4. Confirm the bot resumes deterministic autonomous activity after speaking.
5. Form a party and run the observational group probe described in
   [`playerbots-group-dungeon-surface.md`](playerbots-group-dungeon-surface.md).

Print the full client-driven evidence protocol, including observation callback,
opposite-persona comparison, reconnect, and dungeon completion:

```bash
./scripts/verify-soul-demo.sh
```

Use `./scripts/soul-demo-check.sh` for a read-only 24-hour activity/evidence
summary. It is supporting evidence, not a replacement for observing the client.

Do not treat HTTP-only or database-only checks as proof of the complete loop.

## 9. Optional RTS

The soul/Playerbot system does not require RTS. To enable the experiment:

1. Complete migrations and the soul/group smoke tests first.
2. Set `RTS_V2_ENABLED=1` in `.env`.
3. Recreate the sidecar and worldserver:

   ```bash
   ./scripts/compose.sh up -d --build --force-recreate ai-mmo-sidecar ac-worldserver
   ```

4. Optionally install the tracked addon into your local client:

   ```bash
   ./addons/AIRTSHud/install.sh "$WOW_CLIENT_PATH"
   ```

5. Follow [`rts-production-runbook.md`](rts-production-runbook.md) and record a
   real in-game match before claiming the feature works.

To remove RTS from an installation, set `RTS_V2_ENABLED=0`, recreate the two
services, and remove the optional addon from the local client.

## 10. Updates

Before pulling a new revision:

- back up databases and `.env` outside the repository;
- read migration and lockfile changes;
- never overwrite an existing upstream checkout at an unexpected commit;
- run the security and test commands documented in `SECURITY.md`;
- retain the prior container image identifiers for rollback.
