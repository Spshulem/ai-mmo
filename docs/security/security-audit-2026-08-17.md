# Security and publication audit — 2026-08-17

## Executive summary

The reviewed clean-root branch contains no detected credential material,
private-network address, personal absolute path, game client, extracted asset,
database dump, or private key. The sidecar dependency lock reports no known
vulnerabilities. The new Soul Inspector uses a data-free public shell, a
bearer-protected API, strict query bounds, parameterized SQL, an allowlisted
response projection, no browser storage, no third-party scripts, and a strict
Content Security Policy.

**Do not make the repository public yet.** One deployment API credential was
previously printed in local tool output. It was not found in Git, but it must be
rotated in the protected local and demo-host environments before publication or
redeployment.

## Findings

### SEC-001 — Exposed deployment API key requires rotation (Critical, open)

A prior local Compose inspection rendered the active model-provider key. The
source and reachable clean-root history scans do not contain it, but terminal
or task output is still credential exposure. Revoke it, issue a new key, update
only protected `.env` files, recreate the sidecar, and verify the old key no
longer works. Never place either value in a commit, issue, screenshot, or audit
artifact.

### SEC-002 — Inspector reuses the broad internal sidecar token (Low, accepted)

The Inspector API is correctly protected by the constant-time bearer check in
`sidecar/src/security.ts`, but the token also authorizes trusted Lua mutation
routes. This is acceptable only while the service remains bound to loopback and
the operator is trusted. A future Internet-facing dashboard would require a
separate read-only identity; public exposure is explicitly unsupported.

### SEC-003 — Playerbot program compatibility calls may block the world tick (Medium, open)

`lua/scripts/playerbot_program.lua` still uses the bounded synchronous
compatibility helper while loading and verifying programs. A slow local sidecar
can pause the world thread for the helper timeout. The main conversation,
observation, group, and RTS v2 paths use ALE's asynchronous HTTP surface. The
legacy economy prototype is now disabled by default, and legacy RTS remains
disabled. Converting program load/verification to the asynchronous bridge is a
remaining availability hardening item; keep the sidecar private, healthy, and
co-located for the demo.

### SEC-004 — Activity contains private generated dialogue (Informational)

The activity ledger intentionally omits prompts, credentials, headers,
embeddings, raw player GUIDs, and environment values. It can contain bounded
soul dialogue and operational evidence. Treat the database, Inspector, backups,
and screenshots as private player data and apply retention appropriate to the
deployment.

## Controls verified

- Source scan and reachable clean-root history scan: pass.
- Forbidden tracked artifact scan: pass.
- Sidecar `bun audit`: no known vulnerabilities.
- Sidecar tests: 110 passed; TypeScript check passed.
- Inspector uses DOM `textContent`/node construction, not HTML injection sinks.
- Inspector token is cleared from the input and retained only in page memory.
- CSP denies inline/third-party script, frames, forms, and unrelated network
  destinations.
- Snapshot limits are bounded to 1–168 hours and 10–500 events.
- Inspector response details are allowlisted and never return player GUIDs.
- Database, SOAP, sidecar, and operator endpoints bind to loopback in the
  tracked Compose overlay.
- General, RTS client, RTS runtime, and RTS operator tokens remain separate.
- Optional economy, legacy RTS, and RTS v2 are disabled by default.

## Publication gate

1. Rotate the exposed model-provider key and recreate the demo sidecar.
2. Rerun `scripts/check-publication-safety.sh` for the exact publication ref.
3. Review the exact staged file list and clean-root commit author.
4. Keep game assets, runtime databases, logs, screenshots with player data, and
   `.env` outside the repository.
5. Keep the repository private until the client-driven evidence is clearly
   labeled pending or recorded; do not turn an HTTP check into a gameplay claim.
