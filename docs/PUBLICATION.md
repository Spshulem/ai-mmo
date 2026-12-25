# Publication and licensing boundary

This document describes the repository's conservative publication boundary. It
is not legal advice, and an open-source license for this project's code does not
grant rights in a third party's game, client, service, trademarks, or content.

## Appropriate source-repository content

- original AI MMO sidecar, Lua bridge, SQL schema, tests, and documentation;
- the optional RTS source and `AIRTSHud` Lua/XML source;
- scripts that reconstruct a runtime from public upstream repositories;
- exact upstream URLs and commit hashes;
- small source patches, with the upstream license and modification notices
  preserved;
- synthetic fixtures that contain no player, account, host, or deployment data.

## Content that must stay out of the repository

- game clients, executables, DLLs, launchers, MPQs, or archives;
- extracted maps, vmaps, mmaps, DBC/DB2 files, textures, models, audio, fonts,
  cache files, or other client-derived data;
- prebuilt server packages containing third-party assets or undisclosed source
  changes;
- `.env`, keys, tokens, passwords, private certificates, database exports,
  runtime volumes, memory dumps, chat logs, or account tables;
- real player/account names, personal paths, live addresses, private-network
  hostnames, or screenshots containing them.

Run `scripts/check-publication-safety.sh` before each commit. For a branch
intended for a public remote, also run
`scripts/check-publication-safety.sh --history-ref <branch>`. These checks are
guardrails, not substitutes for reviewing the staged diff.

This development repository has historical deployment commits, so its normal
branch history is intentionally not the public artifact. The reviewed clean
root is `codex/publication-ready`. Publish only that ref, for example:

```bash
git push <public-remote> codex/publication-ready:main
```

Do not use `git push --all`, `git push --mirror`, or push local tags to the
public remote. Do not change the existing private development repository's
visibility: GitHub would expose every remote branch, including legacy history
that is outside this publication boundary. Recreate and rescan the clean root
for each release snapshot, and use a project or GitHub noreply author identity
if personal commit metadata should not be part of the public artifact.

## Upstream source and binaries

The default setup clones the exact revisions in `runtime/playerbots.lock`.
Those upstream projects are not vendored into this repository. Each retains its
own license and copyright notices.

If you distribute a modified upstream source tree or compiled server binary,
the relevant GPL/AGPL obligations may require you to provide complete
corresponding source, preserve notices, identify modifications, and grant the
same downstream freedoms. See `THIRD_PARTY_NOTICES.md` and the license files at
the pinned revisions. Do not describe a binary-only repack as this project's
normal distribution model.

## Separate game-platform terms

Publishing independently written server integration source is a different act
from copying game assets or operating a compatible game service. Blizzard's
published legal FAQ says it does not condone network play outside Battle.net
and does not permit hosting or protocol emulation without prior written
consent. Its EULA also governs installation and use of the Blizzard platform.

Accordingly:

- this repository does not claim that running a compatible realm is authorized
  by Blizzard;
- a private, non-commercial research deployment is not the same thing as
  receiving permission;
- anyone planning a public, hosted, commercial, or broadly distributed service
  should obtain qualified legal advice and any required permission first.

Current official terms should be reviewed directly:

- <https://www.blizzard.com/en-us/legal/c1ae32ac-7ff9-4ac3-a03b-fc04b8697010/blizzard-legal-faq>
- <https://www.blizzard.com/en-us/legal/simple/08b946df-660a-40e4-a072-1fbde65173b1/blizzard-end-user-license-agreement>

## Project license choice

Original AI MMO code is released under AGPL-3.0-or-later. This is a
conservative fit for a network service built around an AGPL-covered Playerbots
module: users who modify and operate the covered service over a network must
receive the corresponding source as required by the license. It does not
relicense any upstream component or any third-party content.
