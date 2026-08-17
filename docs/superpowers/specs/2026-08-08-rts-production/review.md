# Integrated AI MMO publication review

Review date: 2026-08-16

## Verdict

The reviewed tree is ready and has been exported as a clean-history **source
publication** branch. It is
not a claim that every live gameplay acceptance gate or production-duration
gate has passed. The README correctly makes Playerbot souls the primary
project and treats RTS as an optional experiment that is disabled by default.

No P0 code or publication blocker remains after the fixes in this review.

## Requirements coverage

| Area | Evidence | Verdict |
| --- | --- | --- |
| Playerbot body plus LLM mind | Bounded strategy compiler, always-on `new rpg` baseline, async conversation/observation bridge | Implemented and automatically tested |
| Persistent conversation | Directed memory writeback, recall, gossip, reflection contracts | Implemented; native two-turn reconnect gate still pending |
| Groups and dungeons | Bounded group intents, native group/LFG state, role-balanced fanout, verification harness | Implemented; full client-driven dungeon completion still pending |
| Optional RTS | Feature flag defaults off; deterministic domain, recovery, addon protocol, tests | Implemented as optional experiment; native match and soak gates still pending |
| Installation | Pinned upstream reconstruction, local client extraction, migrations, realm setup, optional addon steps | Documented without redistributing a client or assets |
| Publication | AGPL license, upstream notices, security policy, artifact exclusions, clean-history process | Ready; clean-root ref produced and history-scanned |

## Open product findings

### P1 - Native Playerbot conversation and dungeon acceptance is incomplete

The source and automated contracts pass, but the task ledger still leaves the
real two-turn conversation/reconnect test and full group/dungeon run unchecked
(`tasks.md:36`, `tasks.md:48`, `tasks.md:106`). HTTP, SQL, or log-only evidence
must not be presented as completion. This is not a source-publication blocker;
it is a demo and production-readiness gate.

### P1 - Native RTS and duration gates are incomplete

The deterministic tests pass, but all-arena solo, PvP, reconnect/restart,
one-hour load, and 24-hour soak evidence remain open (`tasks.md:107-108`). RTS
therefore remains disabled by default and is described as experimental.

### P2 - Legacy economy HTTP remains synchronous

The optional economy path uses an authenticated compatibility helper that can
block the world thread for up to its timeout. The core soul/group paths and RTS
v2 are asynchronous. See `security_best_practices_report.md` SEC-005.

### P2 - Warden compatibility tradeoff is deployment-specific

The tracked overlay disables Warden to support the Wine/Rosetta 3.3.5a client
(`runtime/docker-compose.override.yml:52-55`). That is appropriate for the
controlled research/demo configuration, but operators should not infer that it
is a hardened public-realm anti-cheat posture.

## Review checks

- README thesis is consistent with implemented boundaries: LLM plans and
  converses; Playerbots owns legal deterministic execution.
- RTS can be omitted by leaving `RTS_V2_ENABLED=0` and not installing the addon.
- Setup reconstructs pinned upstream repositories rather than vendoring them.
- Client binaries and extracted data are excluded and explicitly prohibited.
- All general sidecar mutations require a distinct internal token; RTS keeps
  three additional caller-specific credentials.
- Dependency audit, full sidecar suite, TypeScript check, shell syntax, Compose
  validation, publication scan, and whitespace validation pass.

## Publication recommendation

Publish only the clean-root branch created from the reviewed snapshot. Do not
push the development branch, all refs, tags, database artifacts, container
images, generated client data, or any local environment file. The public README
and `docs/PUBLICATION.md` are the operator-facing source of truth.
