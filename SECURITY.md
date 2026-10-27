# Security policy

AI MMO combines a game server, a database, an internal HTTP service, model
credentials, and generated character memories. Treat every deployment as a
stateful private service, not a public web application.

## Supported versions

Security fixes are applied to the latest commit on the default development
branch. Pinned upstream revisions are listed in `runtime/playerbots.lock`.

## Reporting a vulnerability

Use the repository host's private security-advisory feature. Do not open a
public issue containing credentials, exploit details, player data, server
addresses, database contents, or model prompts recovered from a deployment.

Include affected commit, component, reproduction conditions, and impact. Use
synthetic values in evidence.

## Deployment requirements

- Generate a unique high-entropy value for every password and token in `.env`.
- Keep `.env` mode `0600` and outside Git, images, support bundles, and logs.
- Bind MySQL, SOAP, the sidecar, and operator endpoints to loopback.
- Expose game ports only on the intended private interface or through a
  separately secured gateway.
- Do not expose Docker's socket or daemon API.
- Keep the Soul Inspector on loopback or a private tunnel; never expose it as a
  public dashboard and never enable development error output in production.
- Back up databases encrypted and outside the repository.
- Limit access to memory, insight, observation, and chat-derived tables; they
  may contain player-provided text.
- Rotate a credential immediately if it appears in terminal output, a task,
  issue, screenshot, artifact, or commit.

## Authentication boundaries

Four separate bearer-token trust domains are used:

| Variable | Caller | Scope |
| --- | --- | --- |
| `SIDECAR_INTERNAL_TOKEN` | Eluna/ALE and trusted maintenance scripts | Soul, NPC, world, Playerbot, and economy routes |
| `RTS_INTERNAL_TOKEN` | Validated RTS clients/adapters | Player-facing RTS v2 commands |
| `RTS_RUNTIME_TOKEN` | Worldserver RTS runtime | Runtime events, commands, heartbeat, reconciliation |
| `RTS_OPS_TOKEN` | Operator only | Inspection, drain, abort, and recovery |

Never reuse a token between rows. `/healthz` and the data-free Inspector static
shell are intentionally unauthenticated. Inspector data/evidence APIs are
protected by `SIDECAR_INTERNAL_TOKEN`. The dashboard retains that token in page
memory only. The database password has no default.

The activity ledger contains bounded summaries and allowlisted operational
metadata. It must never contain model prompts, authorization headers, raw
player identifiers, embeddings, environment values, or secrets. It can still
contain generated character dialogue and should be treated as private player
data.

## Model and prompt safety

Player speech, world observations, stored memories, and model output are
untrusted data.

- Requests are validated at route boundaries.
- Model responses use strict schemas where state changes are possible.
- Playerbot strategies and RTS intents use explicit allowlists.
- The model cannot issue arbitrary shell, SQL, Lua, or Playerbot commands.
- Deterministic logic validates ownership, timing, range, capacity, and other
  game rules after model planning.
- Do not place secrets or private operational context in prompts.

## Publication checks

Before every push or release:

```bash
./scripts/check-publication-safety.sh
# For a branch intended for a public remote, scan all reachable history too:
./scripts/check-publication-safety.sh --history-ref HEAD
cd sidecar
bun test
bun run typecheck
```

Also enable the repository host's secret scanning and dependency alerts. Review
every staged path explicitly; never use blanket staging for a publication.

The publication scan must report only paths and detector names, never detected
secret values.

Keep host nicknames, SSH destinations, real network addresses, machine-specific
paths and live audit receipts in private operator notes outside this repository.
Use operator-supplied configuration and generic test-host instructions in public
docs. Loopback bindings and documented protocol constants are portable defaults,
not live deployment addresses. Current-source checks reject operator host labels
and private-network addresses; harmless historical host labels do not require a
history rewrite. Historical credentials still require rotation and remediation.

## Never publish

- game clients, executables, MPQs, or extracted client data;
- maps, vmaps, mmaps, DBCs, textures, models, audio, fonts, or caches;
- `.env`, private keys, bearer tokens, database passwords, or API keys;
- database/runtime volumes, auth tables, memory dumps, chat logs, or backups;
- live server addresses, personal filesystem paths, account names, or passwords;
- container images that embed any of the above.
