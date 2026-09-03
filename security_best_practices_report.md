# Security and public-release review

Review date: 2026-09-02

Reviewed target: pull request #4, `codex/live-channel-delivery`, based on
`codex/inspector-mysql-interval`. The reviewed feature head was `2d973f1`; the
final audit fixes were pushed as `c6929e1` and passed GitHub verification.

Scope: the complete PR diff; sidecar authentication, input validation, model
budgeting, database access, Inspector output, Lua bridges, native runtime
patches, dependency lock, setup scripts, tracked content, reachable Git
history, licensing notices, and every remote branch currently present in the
private GitHub repository. This is a source review, not a penetration test or
legal opinion.

## Executive verdict

The reviewed source snapshot is suitable for a new public source repository
after the two operational blockers below are handled. It contains no tracked
Blizzard client, MPQ, extracted game data, database dump, runtime volume,
credential, private key, personal filesystem path, or live tailnet address.
PR #4's Inspector data remains authenticated, its browser code uses safe DOM
construction under a restrictive CSP, and model-directed state changes remain
bounded by deterministic allowlists.

**Do not change the existing `Spshulem/ai-mmo` repository from private to
public.** GitHub would expose every branch, not only PR #4. The remote `main`,
`codex/finish-playerbot-souls`, and `codex/rts-production-ready` histories fail
the publication guard for retired personal paths and, in the RTS branch,
tailnet addresses. `main` also has unrelated history from the clean publication
line. Publish a freshly scanned clean-root snapshot to a separate public
repository instead of exposing or rewriting the private development remote.

Two operator decisions remain before publication/deployment:

1. A model-provider key was exposed in prior private tool output. Its rotation
   status could not be verified from source. Rotate it and disable the old key
   before the next deployment if that has not already happened.
2. Reachable PR history contains a personal commit-author email address. This
   is not a credential, but a new clean-root snapshot should use a GitHub
   noreply/project identity if that address should not become public.

## Findings

### SEC-001 - High - Fixed - General sidecar routes lacked authentication

The soul, NPC, world, Playerbot, economy, population, reflection, and Inspector
data routes use a central fail-closed bearer-token middleware. Only `/healthz`
and the data-free Inspector shell/assets are anonymous; RTS routes retain three
separate scoped token domains. Token comparison is timing-safe and the server
fails closed when a required token is absent.

### SEC-002 - High - Fixed - Database credentials had committed defaults

Compose and maintenance paths require deployment-supplied credentials. MySQL,
SOAP, the sidecar, and operator endpoints are loopback-bound in the tracked
overlay. The public examples contain placeholders only.

### SEC-003 - High - Fixed - Locked dependencies had known advisories

Hono is locked at 4.13.2, `@hono/zod-validator` at 0.4.3, and mysql2 at 3.24.3.
The GitHub verification job for `2d973f1` passed the frozen install, 147-test
suite, typecheck, dependency audit, shell syntax, and publication scans.

### SEC-004 - Medium - Fixed - Unbounded bodies and weak response defaults

All sidecar requests have a 256 KiB body limit. Responses use no-store,
nosniff, frame-deny, no-referrer, and restrictive permissions headers. The
Inspector additionally uses a self-only CSP without inline script/eval.
State-changing inputs are schema-validated and errors return bounded generic
JSON.

### SEC-005 - Medium - Accepted limitation - Optional economy transport blocks the world thread

Active soul, social, group, population, and RTS paths use ALE's bounded async
HTTP queue. The disabled-by-default legacy economy compatibility path still
uses synchronous curl and can stall the world thread for its eight-second
timeout. Do not represent that optional economy prototype as production-ready;
migrate it to the async bridge before enabling it on a latency-sensitive realm.

### SEC-006 - High - Operator action - Verify rotation of the exposed model key

No model key is tracked or detected in current/reachable publication history.
A prior private Compose/tooling output rendered the deployment key, however.
Source changes cannot revoke it. Rotate at the provider, update only protected
`.env` values, and verify the old key is disabled.

### SEC-007 - High - Publication blocker - Existing remote contains unsafe legacy refs

Current-tree and PR-reachable-history scans pass. Per-ref history scans fail on
`origin/main`, `origin/codex/finish-playerbot-souls`, and
`origin/codex/rts-production-ready`. The RTS ref contains both retired personal
paths and tailnet addresses. Other clean-root descendants pass. There are no
remote tags. The safe release is a separate public repository created from a
new clean-root snapshot; do not use visibility toggle, `--all`, or `--mirror`.

### SEC-008 - High - Fixed in final audit - Missing usage metadata weakened the hard cost cap

The new budget settlement treated omitted provider usage metadata as zero,
released the full reservation, and recorded no spend for a billable response.
Settlement now charges the complete conservative reservation whenever either
token count is unavailable, preserving the UTC-day cap under provider or SDK
metadata regressions. Contract coverage locks this fail-closed behavior.

### SEC-009 - Medium - Fixed in final audit - Legacy curl exposed a bearer token in process arguments

The optional synchronous bridge placed the internal bearer token directly in
curl's command line, where another process in the same namespace could inspect
it. Both GET and POST now place headers in mode-0600 temporary files and pass
only the file path to curl. POST bodies receive the same permissions. Temporary
files are removed on normal and handled error paths.

### SEC-010 - Medium - Fixed in final audit - Whisper logs retained player text and identity

The Playerbot bridge logged the sender name, bot name, and complete private
whisper. It now logs only that a mapped whisper arrived and its byte count;
delivery diagnostics no longer include the human recipient's character name.

### SEC-011 - Low - Privacy decision - Commit metadata includes a personal email

The source tree contains no personal paths or private deployment identifiers,
but Git author metadata is public repository data. Create the release snapshot
with a project/noreply author identity if the current personal address should
not be disclosed.

## PR #4 code-review result

The review found no remaining critical correctness defect after SEC-008 was
fixed. Specific checks included:

- public-channel delivery acknowledges only joined, unmuted, speaking-eligible,
  and moderation-eligible Playerbots;
- direct whispers require a live sender/recipient and honor recipient whisper
  opt-out and ignore state;
- bot body GUIDs determine Soul identity, preventing callers from pairing a
  mapped body with an arbitrary Soul;
- public chat uses atomic delivery reservations, cooldowns, normalized-message
  deduplication, and acknowledgement before durable delivery state;
- population scaling uses a connection-scoped advisory lock and parameterized
  SQL;
- model calls reserve budget atomically, bind settlement to the reserved UTC
  day, validate priced model IDs, and retain/charge reservations after a
  billable provider response;
- Inspector queries bound caller-controlled ranges and expose only allowlisted
  event details/persona summaries behind authentication; and
- all GitHub review threads were resolved at review time.

## Publication and legal/content boundary

The repository distributes original integration source, addon source, SQL,
tests, documentation, pinned upstream references, and source patches. It does
not distribute Blizzard binaries or assets. Upstream AzerothCore, Playerbots,
ALE, and AhBot are fetched separately at pinned revisions and retain their own
GPL/AGPL notices. Original AI MMO code is declared AGPL-3.0-or-later.

An open-source license does not grant permission to use or distribute World of
Warcraft software/assets or to operate a public compatible realm. The
limitations and official platform terms are documented in
`docs/PUBLICATION.md`; a public, hosted, commercial, or broadly distributed
service needs qualified legal review and any required rights.

## Verification evidence

- PR #4 remained open and mergeable; both `2d973f1` and audit fix `c6929e1`
  passed the GitHub `verify` workflow.
- All 12 GitHub review threads were resolved; none remained actionable.
- Current-tree publication scan: passed after the final audit fixes.
- Reachable-history publication scan for `HEAD`: passed.
- Clean-root descendants scanned individually: passed.
- Legacy `main`, finish-playerbot-souls, and RTS histories: failed as described
  in SEC-007.
- Forbidden tracked artifact audit: no client binary, MPQ, extracted map/data,
  private key, environment file, database dump, or archive found.
- Sensitive-pattern line review: examples, placeholders, docs, and detector
  implementation only; no tracked credential value found.
- Browser sink audit: no `innerHTML`, `insertAdjacentHTML`, `document.write`,
  `eval`, `new Function`, browser storage, or permissive CSP use in Inspector.
- Shell syntax and `git diff --check`: passed locally after final audit fixes.
- Bun is not installed on this laptop; the post-fix GitHub job supplied the
  frozen install, full tests, typecheck, dependency audit, and publication
  verification.

## Safe release procedure

1. Rotate/verify the previously exposed provider key.
2. Let the post-fix PR head pass the GitHub `verify` workflow.
3. Export the reviewed current tree into a new root commit using a noreply or
   project author identity.
4. Run both current-tree and reachable-history publication scans on that root.
5. Push only that one ref to a new public repository's `main`.
6. Enable GitHub secret scanning, push protection, Dependabot/security alerts,
   branch protection, and private vulnerability reporting.
7. Never push private development branches/tags or change this development
   repository's visibility.
