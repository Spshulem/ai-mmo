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
