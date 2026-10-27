# Private synthetic conversation evidence

The public delivery callback now passes delivery/root/parent IDs, bot GUID,
native scope, depth, offer flag, timestamp and bounded delivered text to
`08_community_audit.lua`. Capture runs only after native channel delivery returns
true, and only when no humans were counted at generation or delivery and all
eligible recent public context is marked synthetic and audit-safe. Human context
and derived replies propagate exclusion. This is not cross-session soul memory.

An operator enables capture by creating the empty persistent control file
`logs/ai-mmo-community-audit.enabled` before loading the Lua runtime. Seven fixed
`logs/ai-mmo-community-chat-N.jsonl` slots contain a UTC day header and records.
New files receive mode 600 before text is written. The capture keeps at most
500 roots and 4000 messages/day, with eight messages/root; live reply depth remains
at most two. Reopening reconstructs message deduplication and daily caps. Missing
parents are excluded; midnight can truncate an episode rather than invent roots.

Expired slots are removed on startup and every five minutes while enabled. Only
these seven fixed paths are candidates for deletion. Corrupt evidence and failed
writes block capture for that day/process rather than retrying uncertain writes.
The operator should archive needed redacted aggregate reports before retention
expires; raw files are private and never belong in Git or a public dashboard.

Audit files are local buffered writes on the native callback (under a few KiB per
message at the existing low chat rate). They are not fsync-backed work receipts,
economic authority, or a promise of survival across host power loss. Capture
failure logs metadata and must not cancel or replay game chat. Monitor I/O latency
and move persistence to the async sidecar if the capture becomes costly.

Tests cover human/tainted-context exclusion, parent linkage, restart deduplication,
daily cap, UTC rollover, storage uncertainty and fixed-path expiration. Live
acceptance requires captured multi-turn exchanges and semantic review; message
counts and transport depth alone still do not certify useful collaboration.

## Operator audit reader

Run `python3 scripts/audit-community-chat.py /path/to/private/logs --hours 24`.
This reads only the seven fixed capture slots, rejects symlinks and files with
group/other permissions, validates bounded records and reconstructs reply chains.
Stdout contains aggregate counts and explicit unknowns, never message text.
Use `--private-review /path/outside/git/new-review.json` to create a mode-600,
non-overwriting review packet containing up to 50 synthetic episodes. Treat its
text as untrusted data. Do not commit or expose this packet through public APIs.

Selection is deterministic round-robin across observed faction, zone, UTC hour,
root-offer flag and captured-reply presence, earliest-first within each stratum.
It is biased by opt-in capture, privacy exclusions, recorder caps and retention;
seven UTC slots do not promise a full rolling 168 hours. Missing replies are not
proven unanswered requests. Missing/corrupt/partial files and invalid/orphaned
records are reported; drop counters require separate runtime logs. A live writer
can leave a partial final line; retry in the next audit rather than repairing it.

Review relevance, grounding, specificity, agreement, native follow-through and
later recall independently. The script does not use an LLM or claim semantic
scores. Gameplay outcomes remain null until linked to authoritative receipts.
Its tests run in publication CI: `python3 scripts/test-community-chat-audit.py`.
