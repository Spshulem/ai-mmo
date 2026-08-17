# Security review report

Review date: 2026-08-16

Scope: original AI MMO source, runtime overlay, setup/migration scripts,
dependency lock, publication contents, and the sidecar/Lua trust boundary. The
ignored upstream checkout and a live production penetration test were outside
this source review.

## Executive summary

No unresolved critical or high-severity source-publication vulnerability was
found in the reviewed snapshot. The review fixed unauthenticated internal
mutation routes, hard-coded database credentials, an advisory-bearing HTTP
dependency, secret-bearing command examples, missing request limits, and
tracked deployment identifiers.

The source snapshot is appropriate to publish only through a clean-history
publication branch. Existing development history contains retired private
paths and host metadata even though the current tree does not. Never push all
local branches or tags to a public remote.

One operational credential action remains: a prior local tooling run exposed
the deployment's OpenAI key in tool output. The value is not tracked and the
publication scanner finds no credential-shaped content, but the key must be
rotated before the next deployment if that has not already happened.

## Findings

### SEC-001 - High - Fixed - General sidecar routes lacked authentication

The soul, NPC, world, Playerbot, economy, and reflection routes were reachable
without a caller credential. A central fail-closed bearer-token middleware now
protects them while leaving only `/healthz` public and delegating RTS paths to
their separate token domains (`sidecar/src/security.ts:4-40`,
`sidecar/src/index.ts:27-65`). Token comparison is timing safe. Tests cover
missing, malformed, incorrect, correct, and unconfigured credentials.

The Lua bridge and trusted maintenance scripts now send the internal token and
fail closed when it is absent (`lua/scripts/00_bootstrap.lua:100-150`,
`sidecar/scripts/compile-playerbot-programs.ts`).

### SEC-002 - High - Fixed - Database credentials had committed defaults

The Compose overlay, sidecar database pool, and maintenance scripts previously
fell back to a literal development password. The database, importer,
worldserver, and authserver now share one required deployment value; MySQL and
SOAP remain loopback-bound (`runtime/docker-compose.override.yml:6-86`). Shell
scripts load the ignored `.env`, reject missing credentials, and no longer put
the password in documented MySQL command arguments.

### SEC-003 - High - Fixed - Locked Hono release had known advisories

The locked Hono version produced 16 advisories, including one high severity.
Hono was updated to 4.13.2 and `@hono/zod-validator` to 0.4.3. `bun audit` now
reports no vulnerabilities, and the complete sidecar suite still passes.

### SEC-004 - Medium - Fixed - Unbounded bodies and weak response defaults

All sidecar requests now have a 256 KiB body limit. Responses use no-store,
nosniff, frame-deny, and no-referrer headers, while unknown routes and internal
errors return bounded generic JSON (`sidecar/src/index.ts:27-38`,
`sidecar/src/index.ts:105-116`). Route-level Zod schemas continue to validate
state-changing bodies.

### SEC-005 - Medium - Accepted limitation - Legacy economy transport blocks the world thread

The main soul, social, group, and RTS v2 paths use ALE's bounded asynchronous
HTTP queue. The older economy compatibility path still uses authenticated
synchronous curl (`lua/scripts/00_bootstrap.lua:167-220`,
`lua/scripts/economy.lua:110-128`). A slow sidecar can therefore stall the
world thread for the configured timeout when that optional feature is used.

Do not market the economy prototype as production-ready. Its remaining calls
should be moved to the asynchronous bridge before enabling it on a public or
latency-sensitive deployment. Legacy RTS is explicitly disabled by the
tracked Compose overlay.

### SEC-006 - High - Operator action - Rotate the previously exposed model key

A prior local Compose inspection rendered the active OpenAI key in private tool
output. No key is present in Git, tests, docs, or the publication scan. Because
exposure occurred outside Git, code changes cannot revoke it. Rotate it at the
provider, replace only the protected local/remote `.env` value, and verify the
old key is disabled before operating the next deployment (`SECURITY.md:21-34`).

### SEC-007 - Medium - Mitigated by release process - Development history contains private metadata

The current tree is sanitized, but older commits contain retired personal
paths, a private hostname, and a tailnet address. A normal push of the existing
development branch would publish those objects. The release process therefore
uses a new root commit from the reviewed tree and pushes only that publication
branch. `codex/publication-ready` has been created and its complete reachable
history passed the publication scan. The exact boundary and prohibited
artifacts are documented in `docs/PUBLICATION.md`.

## Verification performed

- source-only publication scan: passed;
- current-tree personal path, hostname, tailnet, key-shape, and private-key
  scans: no finding;
- complete sidecar tests: 104 passed, 0 failed;
- TypeScript `tsc --noEmit`: passed;
- `bun audit`: no vulnerabilities;
- Bash syntax for tracked shell scripts: passed;
- tracked Compose overlay parse plus credential/loopback assertions: passed;
- `git diff --check`: passed.

## Deployment notes

- Warden is disabled for the supported Wine/Rosetta client because its Windows
  module crashes that compatibility path. This is an explicit anti-cheat
  tradeoff and is suitable only for a controlled research realm.
- Game ports may be exposed only on a chosen private interface. Database,
  sidecar, SOAP, and operator ports stay on loopback.
- Model input and output remain untrusted. Strategy schemas and deterministic
  execution limits are security boundaries, not just gameplay preferences.
